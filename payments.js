// Paid plans: USDC / USDT transfers approved by the admin, and Stripe payment
// links activated by a webhook. There is no mail service, so the buyer's account
// is made before paying and its key is shown in the browser that pays.
import crypto from 'crypto';
import { hasSession } from './auth.js';
import { PLANS, PAID, SaasError, query, transaction, cleanEmail, registerFree, activate } from './saas.js';

const env = (name) => (process.env[name] || '').trim();
const paidPlan = (plan) => { if (!PAID.includes(plan)) throw new SaasError(400, `plan must be one of: ${PAID.join(', ')}`); return plan; };
const wallet = () => (env('CRYPTO_WALLET_ADDRESS') ? { address: env('CRYPTO_WALLET_ADDRESS'), network: env('CRYPTO_NETWORK') } : null);
const stripeLink = (plan) => {
  const link = env(`STRIPE_PAYMENT_LINK_${plan.toUpperCase()}`);
  return /^https:\/\//.test(link) && URL.canParse(link) ? link : '';
};

// a transaction id, or the explorer link that ends with it
export function cleanTx(value) {
  let tx = String(value || '').trim();
  if (/^https?:\/\//i.test(tx)) tx = tx.split('?')[0].split('/').filter(Boolean).pop() || '';
  if (/^(0x)?[0-9a-f]{64}$/i.test(tx)) tx = tx.toLowerCase(); // Solana ids are case sensitive, hex ids are not
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(tx)) throw new SaasError(400, 'Invalid transaction id');
  return tx;
}

const findAccount = async (email) => (await query('SELECT id FROM titan.titan_subscribers WHERE email = $1', [email]))[0];
/** The account a payment will upgrade; a new one starts free and its key is returned once. */
async function ensureAccount(email, req, takeSignup) {
  let account = await findAccount(email), api_key;
  if (!account) {
    takeSignup(req);
    try { ({ api_key } = await registerFree(email)); } catch (e) { if (e.status !== 409) throw e; }
    account = await findAccount(email);
  }
  return { id: account.id, api_key };
}

export function cleanSender(value) {
  const address = String(value || '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw new SaasError(400, 'Invalid sender wallet address');
  if (address === env('CRYPTO_WALLET_ADDRESS')) throw new SaasError(400, 'Enter your own wallet address, not ours');
  return address;
}

// --- Stripe ---
export function verifyStripe(body, header, secret, now = Date.now() / 1000) {
  const parts = String(header || '').split(',').map((p) => p.split('='));
  const time = parts.find(([k]) => k === 't')?.[1];
  if (!time || !Buffer.isBuffer(body) || Math.abs(now - Number(time)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${time}.`).update(body).digest();
  return parts.some(([k, v]) => {
    const given = k === 'v1' && Buffer.from(v || '', 'hex');
    return given && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

// Activates only when the buyer and the price both match; anything else waits for the admin.
async function paidSession(session) {
  if (session.payment_status !== 'paid' || session.currency !== 'eur') return 'ignored';
  const ref = /^titan_([a-z]+)_(\d+)$/.exec(session.client_reference_id || '');
  const amount = session.amount_subtotal;
  const plan = PAID.find((p) => p === ref?.[1]) || PAID.find((p) => PLANS[p].price * 100 === amount);
  if (!plan) return 'ignored'; // something else sold on the same Stripe account
  return transaction(async (q) => {
    const [account] = ref && plan === ref[1] ? await q('SELECT email, is_active FROM titan.titan_subscribers WHERE id = $1', [Number(ref[2])]) : [];
    let email = account?.email;
    if (!email) { try { email = cleanEmail(session.customer_details?.email); } catch { return 'ignored'; } }
    const automatic = Boolean(account?.is_active) && amount === PLANS[plan].price * 100;
    // the session id makes a repeated delivery of the same event do nothing
    const added = await q(`INSERT INTO titan.titan_payments (email, plan, amount_usd, tx_hash, status)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
    [email, plan, (session.amount_total ?? amount) / 100, String(session.id), automatic ? 'approved' : 'pending']);
    if (!added.length) return 'duplicate';
    if (!automatic) return 'pending';
    await activate({ email, plan }, q);
    return 'activated';
  });
}

export function paymentRoutes(app, { api, takeSignup }) {
  // what the pricing page shows
  app.get('/api/saas/plans', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      plans: Object.entries(PLANS).map(([id, p]) => ({ id, name: p.name, price: p.price, usdc: p.usdc, quota_bytes: p.quota, max_file_bytes: p.maxFile })),
      crypto: wallet(),
      card: Object.fromEntries(PAID.map((p) => [p, Boolean(stripeLink(p))])),
      contact: env('PAY_CONTACT'),
    });
  });

  app.post('/api/saas/submit-crypto-payment', api(async (req, res) => {
    if (!wallet()) throw new SaasError(503, 'Crypto payment is not configured');
    const plan = paidPlan(req.body?.plan), email = cleanEmail(req.body?.email), tx = cleanTx(req.body?.tx_hash), sender = cleanSender(req.body?.sender_wallet);
    const [{ count }] = await query("SELECT count(*)::int AS count FROM titan.titan_payments WHERE email = $1 AND status = 'pending'", [email]);
    if (count >= 3) throw new SaasError(429, 'This email already has payments waiting for review');
    const [used] = await query("SELECT 1 AS used FROM titan.titan_payments WHERE tx_hash = $1 AND status = 'approved'", [tx]);
    if (used) throw new SaasError(409, 'This transaction was already used');
    const { api_key } = await ensureAccount(email, req, takeSignup);
    await query(`INSERT INTO titan.titan_payments (email, plan, amount_usd, tx_hash, sender_wallet)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email, tx_hash) DO NOTHING`, [email, plan, PLANS[plan].usdc, tx, sender]);
    res.status(201).json({ success: true, status: 'pending', ...(api_key ? { api_key } : {}) });
  }));

  app.post('/api/saas/checkout', api(async (req, res) => {
    const plan = paidPlan(req.body?.plan), email = cleanEmail(req.body?.email);
    if (!stripeLink(plan)) throw new SaasError(503, 'Card payment is not configured');
    const { id, api_key } = await ensureAccount(email, req, takeSignup);
    const url = new URL(stripeLink(plan));
    url.searchParams.set('prefilled_email', email);
    url.searchParams.set('client_reference_id', `titan_${plan}_${id}`);
    res.json({ success: true, url: url.href, ...(api_key ? { api_key } : {}) });
  }));

  // without the secret anyone could post a "paid" event, so the route stays closed
  app.post('/api/webhooks/stripe', api(async (req, res) => {
    const secret = env('STRIPE_WEBHOOK_SECRET');
    if (!secret) throw new SaasError(503, 'Stripe webhook is not configured');
    if (!verifyStripe(req.body, req.get('stripe-signature'), secret)) throw new SaasError(400, 'Invalid signature');
    let event;
    try { event = JSON.parse(req.body.toString()); } catch { throw new SaasError(400, 'Invalid event'); }
    const paid = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type);
    const result = paid ? await paidSession(event.data?.object || {}) : 'ignored';
    console.log('stripe', event.type, result);
    res.json({ received: true, result });
  }));

  // --- admin ---
  const admin = (req, res, next) => (hasSession(req) ? next() : res.status(401).json({ success: false, error: 'Unauthorized' }));

  app.get('/api/admin/payments', admin, api(async (_req, res) => {
    const payments = await query(`SELECT p.id, p.email, p.plan, p.amount_usd::float AS amount_usd, p.tx_hash, p.sender_wallet, p.created_at,
        s.plan AS current_plan,
        (SELECT count(*)::int FROM titan.titan_payments o WHERE o.tx_hash = p.tx_hash AND o.id <> p.id) AS same_tx
      FROM titan.titan_payments p LEFT JOIN titan.titan_subscribers s ON s.email = p.email
      WHERE p.status = 'pending' ORDER BY p.id LIMIT 200`);
    res.json({ success: true, payments });
  }));

  app.post('/api/admin/payments/:id/:action(approve|reject)', admin, api(async (req, res) => {
    const id = Number(req.params.id), approve = req.params.action === 'approve';
    if (!Number.isInteger(id) || id < 1 || id > 2 ** 31 - 1) throw new SaasError(400, 'Bad id');
    try {
      // status and account change together, and only while still pending
      res.json(await transaction(async (q) => {
        const [payment] = await q(`UPDATE titan.titan_payments SET status = $2
          WHERE id = $1 AND status = 'pending' RETURNING email, plan`, [id, approve ? 'approved' : 'rejected']);
        if (!payment) throw new SaasError(409, 'This request was already handled');
        return { success: true, ...(approve ? await activate({ ...payment, newKey: req.body?.newKey }, q) : {}) };
      }));
    } catch (e) {
      if (e.code === '23505') throw new SaasError(409, 'This transaction already activated a subscription');
      throw e;
    }
  }));
}
