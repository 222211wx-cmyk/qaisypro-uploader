// "Sign in with GDNA" and linking a TITAN account to a GDNA account. Uses the
// hand-over GDNA already offers Arena-Clips: GDNA returns a single-use code that
// this server redeems over HTTPS, so there is no shared secret. Accounts are
// matched by GDNA user id, never by e-mail alone: neither side verifies e-mail.
import crypto from 'crypto';
import { SaasError, KEY_PREFIX, NOW, query, insert, cleanEmail, hashKey, newKey, ownerAccount } from './saas.js';
import { ownerLogin, adminSignOut } from './auth.js';
import { subscriberOf } from './files.js';

const origin = (name, fallback) => (process.env[name] || fallback).replace(/\/$/, '');
const GDNA = () => origin('GDNA_URL', 'https://gdnaarena.app');
const SITE = () => origin('TITAN_SITE_URL', 'https://titan.gdnaarena.app'); // GDNA sends codes only here
const COOKIE = 'titan_sso';
const SESSION_DAYS = 7;
const random = () => crypto.randomBytes(24).toString('base64url');
const cookie = (value, seconds) => `${COOKIE}=${value}; Max-Age=${seconds}; Path=/sso; HttpOnly; Secure; SameSite=Lax`;
const bearer = (req) => /^Bearer (.+)$/.exec(req.get('authorization') || '')?.[1];
const isSession = async (req) => (await query(`SELECT 1 FROM titan.titan_sessions WHERE token_hash = $1 AND expires_at > ${NOW}`, [hashKey(bearer(req) || '')])).length > 0;

async function redeem(code) {
  const res = await fetch(`${GDNA()}/api/sso/redeem`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(10_000),
  });
  const who = res.ok ? await res.json() : null;
  return who?.purpose === 'login' && Number.isSafeInteger(who.id) && who.id > 0 ? who : null;
}

async function startSession(subscriberId) {
  const token = `${KEY_PREFIX}s_${random()}`;
  await query(`DELETE FROM titan.titan_sessions WHERE expires_at <= ${NOW}`);
  await query(`INSERT INTO titan.titan_sessions VALUES ($1, $2, ${NOW} + make_interval(days => ${SESSION_DAYS}))`, [hashKey(token), subscriberId]);
  return token;
}

/** Where the browser goes after GDNA answered: a fragment for /account. */
async function finish(req, linkTo, takeSignup) {
  if (req.query.none) return { gdna: 'none' };
  const who = await redeem(String(req.query.code || ''));
  if (!who) return { gdna: 'failed' };
  let [account] = await query('SELECT id FROM titan.titan_subscribers WHERE gdna_id = $1', [who.id]);
  if (linkTo) {
    if (account && account.id !== linkTo) return { gdna: 'taken' };
    const linked = await query('UPDATE titan.titan_subscribers SET gdna_id = $2 WHERE id = $1 AND (gdna_id IS NULL OR gdna_id = $2) RETURNING id', [linkTo, who.id]);
    return { gdna: linked.length ? 'linked' : 'taken' };
  }
  if (!account) {
    let email;
    try { email = cleanEmail(who.email); } catch { email = `gdna-${who.id}@users.gdnaarena.app`; }
    takeSignup(req);
    try {
      account = await insert(email, newKey()); // a key nobody has seen: they can make one on /account
    } catch (e) {
      if (e.code === '23505') return { gdna: 'exists' };
      throw e;
    }
    await query('UPDATE titan.titan_subscribers SET gdna_id = $2 WHERE id = $1', [account.id, who.id]);
  }
  return { session: await startSession(account.id) };
}

export function gdnaRoutes(app, { api, takeSignup }) {
  // with a key or session: link that account; without: sign in
  app.post('/api/saas/gdna/start', api(async (req, res) => {
    const linkTo = bearer(req) ? (await subscriberOf(req)).id : null;
    const state = random();
    await query(`DELETE FROM titan.titan_sso_states WHERE expires_at <= ${NOW}`);
    await query(`INSERT INTO titan.titan_sso_states VALUES ($1, $2, ${NOW} + make_interval(mins => 10))`, [hashKey(state), linkTo]);
    res.setHeader('Set-Cookie', cookie(state, 600));
    res.json({ success: true, url: `${GDNA()}/api/sso/authorize?state=${state}&return=${encodeURIComponent(SITE())}` });
  }));

  app.get('/sso/callback', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Set-Cookie', cookie('', 0));
    let result = { gdna: 'failed' };
    try {
      // the cookie ties the answer to the browser that asked, so nobody can sign another person in
      const state = (req.get('cookie') || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
      if (state && state === req.query.state) {
        const [asked] = await query(`DELETE FROM titan.titan_sso_states WHERE state_hash = $1 AND expires_at > ${NOW} RETURNING link_to`, [hashKey(state)]);
        if (asked) result = await finish(req, asked.link_to, takeSignup);
      }
    } catch (e) {
      console.error('gdna sign-in', e.message);
    }
    res.redirect(303, `/account#${new URLSearchParams(result)}`);
  });

  // an owner key becomes an ordinary session, so the page never stores the password or the server key
  app.post('/api/saas/owner-login', api(async (req, res) => {
    if (!ownerLogin(req, res)) return;
    res.json({ success: true, session: await startSession(await ownerAccount()) });
  }));

  app.post('/api/saas/gdna/logout', api(async (req, res) => {
    adminSignOut(res);
    await query('DELETE FROM titan.titan_sessions WHERE token_hash = $1', [hashKey(bearer(req) || '')]);
    res.json({ success: true });
  }));

  // only a GDNA sign-in may replace the key: a leaked key must not be able to lock its owner out
  app.post('/api/saas/key', api(async (req, res) => {
    const subscriber = await subscriberOf(req);
    if (!await isSession(req)) throw new SaasError(403, 'Sign in with GDNA to create a new key');
    const key = newKey();
    await query('UPDATE titan.titan_subscribers SET api_key = $2 WHERE id = $1', [subscriber.id, hashKey(key)]);
    res.json({ success: true, api_key: key });
  }));
}
