// Subscriptions for outside users: plans, titan_live_ keys and storage quotas.
// Needs DATABASE_URL (PostgreSQL). Without it only these keys stop working;
// GDNA/Zenith access (TITAN_API_KEY, permits, admin) never touches the database.
import crypto from 'crypto';
import pg from 'pg';

const MB = 1024 * 1024;
// Far past anything the disk or R2 would take, so the owner's account never runs out.
export const UNLIMITED = 1024 ** 5;
// price is in euros per 30 days; usdc is what a crypto payer sends for it
export const PLANS = {
  starter: { name: 'Free', price: 0, usdc: 0, quota: 1024 * MB, maxFile: 500 * MB, paidFeatures: false, priority: 0 },
  basic: { name: 'Basic', price: 5, usdc: 6, quota: 11264 * MB, maxFile: 2048 * MB, paidFeatures: true, priority: 0 },
  pro: { name: 'Creator Pro', price: 10, usdc: 12, quota: 25600 * MB, maxFile: 5120 * MB, paidFeatures: true, priority: 0 },
  business: { name: 'API Business', price: 20, usdc: 23, quota: 51200 * MB, maxFile: 10240 * MB, paidFeatures: true, priority: 1 },
  max: { name: 'Max', price: 30, usdc: 35, quota: 76800 * MB, maxFile: 15360 * MB, paidFeatures: true, priority: 1 },
};
export const PAID = Object.keys(PLANS).filter((id) => PLANS[id].price);
// the subscriber is warned from this share of the space on
export const WARN_AT = 80, CRITICAL_AT = 95;
export function usageOf({ used_bytes, quota_bytes }) {
  const percent = quota_bytes ? Math.min(100, Math.floor(used_bytes / quota_bytes * 100)) : 100;
  return { used_bytes, quota_bytes, percent, warning: percent >= CRITICAL_AT ? 'critical' : percent >= WARN_AT ? 'near' : null };
}
export const KEY_PREFIX = 'titan_live_';
export const UPGRADE_URL = '/pricing';

export class SaasError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const paymentRequired = (message) => new SaasError(402, message);

// The table lives in its own schema, so another app sharing this database leaves it alone.
const TABLE = 'titan.titan_subscribers';
const SCHEMA = `
  CREATE SCHEMA IF NOT EXISTS titan;
  CREATE TABLE IF NOT EXISTS ${TABLE} (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    api_key TEXT UNIQUE NOT NULL,
    plan TEXT NOT NULL DEFAULT 'starter',
    quota_bytes BIGINT NOT NULL,
    used_bytes BIGINT NOT NULL DEFAULT 0,
    max_file_bytes BIGINT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    expires_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS titan.titan_payments (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL,
    plan TEXT NOT NULL,
    amount_usd NUMERIC(10,2) NOT NULL,
    tx_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS titan_payments_sent_once ON titan.titan_payments (email, tx_hash);
  -- one transfer can activate one subscription only
  CREATE UNIQUE INDEX IF NOT EXISTS titan_payments_used_once ON titan.titan_payments (tx_hash) WHERE status = 'approved';
  ALTER TABLE titan.titan_payments ADD COLUMN IF NOT EXISTS sender_wallet TEXT;
  CREATE TABLE IF NOT EXISTS titan.files (
    id SERIAL PRIMARY KEY,
    subscriber_id INTEGER REFERENCES ${TABLE} (id) ON DELETE SET NULL,
    r2_key TEXT UNIQUE NOT NULL,
    public_url TEXT NOT NULL,
    size_bytes BIGINT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS titan_files_owner ON titan.files (subscriber_id, id DESC);
  -- set for uploads made on /account: they are deleted once that visit ends. NULL stays for good.
  ALTER TABLE titan.files ADD COLUMN IF NOT EXISTS visit TEXT;
  ALTER TABLE titan.files ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;
  -- tables made before the current plans: the code validates plan names now
  ALTER TABLE ${TABLE} DROP CONSTRAINT IF EXISTS titan_subscribers_plan_check;
  ALTER TABLE titan.titan_payments DROP CONSTRAINT IF EXISTS titan_payments_plan_check;
  -- existing accounts follow the current sizes of their plan; the owner's unlimited account is left alone
  ${Object.entries(PLANS).map(([id, p]) => `UPDATE ${TABLE} SET quota_bytes = ${p.quota}, max_file_bytes = ${p.maxFile}
    WHERE plan = '${id}' AND quota_bytes < ${UNLIMITED} AND (quota_bytes <> ${p.quota} OR max_file_bytes <> ${p.maxFile});`).join('\n  ')}
  ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS gdna_id INTEGER UNIQUE;
  CREATE TABLE IF NOT EXISTS titan.titan_sessions (
    token_hash TEXT PRIMARY KEY,
    subscriber_id INTEGER NOT NULL REFERENCES ${TABLE} (id) ON DELETE CASCADE,
    expires_at TIMESTAMP NOT NULL
  );
  CREATE TABLE IF NOT EXISTS titan.titan_sso_states (
    state_hash TEXT PRIMARY KEY,
    link_to INTEGER REFERENCES ${TABLE} (id) ON DELETE CASCADE,
    expires_at TIMESTAMP NOT NULL
  );`;

let pool, ready;
async function withDatabase(work) {
  if (!process.env.DATABASE_URL) throw new SaasError(503, 'Subscriptions are not configured');
  if (!pool) {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, connectionTimeoutMillis: 5000 });
    pool.on('error', (e) => console.error('database', e.message));
  }
  try {
    await (ready ||= pool.query(SCHEMA).catch((e) => { ready = null; throw e; }));
    return await work();
  } catch (e) {
    if (e instanceof SaasError || e.code === '23505') throw e; // duplicates: the caller answers them
    console.error('database', e.message);
    throw new SaasError(503, 'Subscriptions are temporarily unavailable');
  }
}
export const query = (text, values) => withDatabase(async () => (await pool.query(text, values)).rows);
export const transaction = (work) => withDatabase(async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(async (text, values) => (await client.query(text, values)).rows);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
});

// Only the hash of a key is stored: a database leak gives nobody a working key.
export const hashKey = (key) => crypto.createHash('sha256').update(key).digest('hex');
export const newKey = () => KEY_PREFIX + crypto.randomBytes(24).toString('base64url');

// timestamps are written and compared in UTC
export const NOW = "(NOW() AT TIME ZONE 'utc')";
const COLUMNS = `id, email, plan, quota_bytes, used_bytes, max_file_bytes, is_active,
  gdna_id, to_char(expires_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at, COALESCE(expires_at <= ${NOW}, false) AS expired`;
const subscriber = (row) => row && {
  ...row, quota_bytes: Number(row.quota_bytes), used_bytes: Number(row.used_bytes), max_file_bytes: Number(row.max_file_bytes),
};

export const findByKey = async (key) => subscriber((await query(`SELECT ${COLUMNS} FROM ${TABLE} WHERE api_key = $1
  OR id = (SELECT subscriber_id FROM titan.titan_sessions WHERE token_hash = $1 AND expires_at > ${NOW})`, [hashKey(key)]))[0]);
export const findById = async (id) => subscriber((await query(`SELECT ${COLUMNS} FROM ${TABLE} WHERE id = $1`, [id]))[0]);

export function assertActive(sub) {
  if (!sub.is_active) throw paymentRequired('Subscription is not active');
  if (sub.expired) throw paymentRequired('Subscription expired');
}
/** Why this subscriber may not upload a file of this size, or nothing. */
export function assertCanUpload(sub, size) {
  assertActive(sub);
  if (size > sub.max_file_bytes) throw paymentRequired('File is larger than your plan allows');
  if (sub.used_bytes >= sub.quota_bytes || sub.used_bytes + size > sub.quota_bytes) throw paymentRequired('Storage quota exceeded');
}

// Bytes are booked before they go to R2, in one statement, so parallel uploads cannot overshoot.
export async function charge(id, bytes) {
  const rows = await query(`UPDATE ${TABLE} SET used_bytes = used_bytes + $2
    WHERE id = $1 AND is_active AND (expires_at IS NULL OR expires_at > ${NOW}) AND used_bytes + $2 <= quota_bytes RETURNING id`, [id, bytes]);
  if (!rows.length) throw paymentRequired('Storage quota exceeded');
}
export const refund = (id, bytes) => query(`UPDATE ${TABLE} SET used_bytes = GREATEST(0, used_bytes - $2) WHERE id = $1`, [id, bytes])
  .catch((e) => console.error('refund failed', id, bytes, e.message));

export const cleanEmail = (value) => {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/.test(email)) throw new SaasError(400, 'Invalid email');
  return email;
};
export const describe = (sub) => ({
  email: sub.email, plan: sub.plan, planName: PLANS[sub.plan].name, price: PLANS[sub.plan].price,
  quota_bytes: sub.quota_bytes, used_bytes: sub.used_bytes, remaining_bytes: Math.max(0, sub.quota_bytes - sub.used_bytes),
  max_file_bytes: sub.max_file_bytes, expires_at: sub.expires_at,
  ...usageOf(sub), gdna_linked: sub.gdna_id != null, unlimited: sub.quota_bytes >= UNLIMITED,
  status: !sub.is_active ? 'inactive' : sub.expired ? 'expired' : 'active',
});

export async function insert(email, key, q = query) {
  const { quota, maxFile } = PLANS.starter;
  return subscriber((await q(`INSERT INTO ${TABLE} (email, api_key, quota_bytes, max_file_bytes)
    VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`, [email, hashKey(key), quota, maxFile]))[0]);
}

/**
 * The owner's own account, for a login that already proved an owner key. E-mails are not verified,
 * so the first time an existing account is raised it also gets TITAN_API_KEY as its key and loses
 * its old sessions and GDNA link: whoever registered the address gets nothing.
 */
export async function ownerAccount() {
  const email = cleanEmail(process.env.TITAN_OWNER_EMAIL || '222211wx@gmail.com');
  const key = hashKey(process.env.TITAN_API_KEY || newKey());
  return transaction(async (q) => {
    await q(`INSERT INTO ${TABLE} (email, api_key, quota_bytes, max_file_bytes)
      VALUES ($1, $2, 0, 0) ON CONFLICT (email) DO NOTHING`, [email, key]);
    const [claimed] = await q(`UPDATE ${TABLE} SET quota_bytes = $2, max_file_bytes = $2, api_key = $3, gdna_id = NULL
      WHERE email = $1 AND quota_bytes < $2 RETURNING id`, [email, UNLIMITED, key]);
    if (claimed) await q('DELETE FROM titan.titan_sessions WHERE subscriber_id = $1', [claimed.id]);
    const [row] = await q(`UPDATE ${TABLE} SET plan = 'max', is_active = true, expires_at = NULL WHERE email = $1 RETURNING id`, [email]);
    return row.id;
  });
}

export async function registerFree(value) {
  const email = cleanEmail(value), key = newKey();
  try {
    return { api_key: key, subscriber: describe(await insert(email, key)) };
  } catch (e) {
    // never hand out or replace the key of an existing account: the email is not verified
    if (e.code === '23505') throw new SaasError(409, 'This email already has an account');
    throw e;
  }
}

const DAYS = 30;
/** Admin, after a payment: set the plan and give 30 more days. */
export async function activate({ email: value, plan, newKey: replace, active = true }, q = query) {
  const email = cleanEmail(value);
  if (!Object.hasOwn(PLANS, plan)) throw new SaasError(400, `plan must be one of: ${Object.keys(PLANS).join(', ')}`);
  let key;
  const exists = (await q(`SELECT id FROM ${TABLE} WHERE email = $1`, [email]))[0];
  if (!exists) await insert(email, (key = newKey()), q);
  else if (replace === true) key = newKey();
  const { quota, maxFile, price } = PLANS[plan];
  // renewing the same plan early keeps the days already paid for; the free plan never expires
  const [row] = await q(`UPDATE ${TABLE} SET
      expires_at = CASE WHEN $7 THEN NULL
        WHEN plan = $2 AND expires_at > ${NOW} THEN expires_at + make_interval(days => ${DAYS})
        ELSE ${NOW} + make_interval(days => ${DAYS}) END,
      plan = $2, quota_bytes = $3, max_file_bytes = $4, is_active = $5, api_key = COALESCE($6, api_key)
    WHERE email = $1 RETURNING ${COLUMNS}`,
  [email, plan, quota, maxFile, active !== false, key ? hashKey(key) : null, price === 0]);
  return { ...(key ? { api_key: key } : {}), subscriber: describe(subscriber(row)) };
}
