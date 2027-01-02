// Who may upload: a server holding TITAN_API_KEY or a JWT signed with
// TITAN_JWT_SECRET, a browser holding a permit the GDNA server signed for one
// logged-in user and one file, the admin session, or a trusted origin that also
// sends TITAN_INTERNAL_SECRET. All of these are unlimited. Outside users send a
// titan_live_ key instead and are held to their plan (saas.js).
// Every check fails closed when its secret is not set.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { KEY_PREFIX, UPGRADE_URL, findByKey, assertActive } from './saas.js';

const env = (name) => process.env[name] || '';
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest('base64url');
const same = (a, b) => {
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
};
const deny = (res, status, error) => res.status(status).json({ success: false, error });

export const CORS_ORIGINS = (env('CORS_ORIGINS') || 'https://gdnaarena.app,https://www.gdnaarena.app,https://zenith-royal.net,https://www.zenith-royal.net')
  .split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);

// HS256 only, and it must expire
function validJwt(token) {
  const secret = env('TITAN_JWT_SECRET');
  const [head, body, signature, extra] = String(token).split('.');
  if (!secret || !head || !body || !signature || extra !== undefined) return false;
  if (!same(signature, hmac(secret, `${head}.${body}`))) return false;
  try {
    const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString());
    const claims = decode(body), now = Date.now() / 1000;
    return decode(head).alg === 'HS256' && Number.isFinite(claims.exp) && claims.exp > now
      && (claims.nbf === undefined || claims.nbf <= now);
  } catch { return false; }
}

const bearerOf = (req) => /^Bearer (.+)$/.exec(req.get('authorization') || '')?.[1];
const isApiKey = (value) => Boolean(env('TITAN_API_KEY')) && same(value || '', env('TITAN_API_KEY'));

// Origin alone proves nothing outside a browser, so the secret header is required too.
const isInternal = (req) => Boolean(env('TITAN_INTERNAL_SECRET')) && CORS_ORIGINS.includes(req.get('origin'))
  && same(req.get('x-titan-internal') || '', env('TITAN_INTERNAL_SECRET'));

export const PERMIT_TYPES = ['mp4', 'm4v', 'mov', 'webm'];
const SESSION_MS = 7 * 24 * 3600e3; // counted from the login; visits do not extend it
const COOKIE = 'titan_admin';

// "v1.<payload>.<signature>" signed with TITAN_PERMIT_SECRET
function readPermit(token) {
  const secret = env('TITAN_PERMIT_SECRET');
  const [version, body, signature, extra] = String(token).split('.');
  if (!secret || version !== 'v1' || !body || !signature || extra !== undefined) return null;
  if (!same(signature, hmac(secret, `v1.${body}`))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    const ok = p.aud === 'titan' && /^[A-Za-z0-9-]{1,64}$/.test(p.jti) && typeof p.sub === 'string' && p.sub
      && Number.isSafeInteger(p.max) && p.max > 0 && Number.isFinite(p.exp) && p.exp * 1000 > Date.now();
    return ok ? p : null;
  } catch { return null; }
}

const sessionKey = () => (env('TITAN_ADMIN_PASSWORD') && env('TITAN_ADMIN_SESSION_SECRET')
  ? `${env('TITAN_ADMIN_SESSION_SECRET')}\n${env('TITAN_ADMIN_PASSWORD')}` : ''); // a new password signs everyone out

export function hasSession(req) {
  const key = sessionKey();
  if (!key) return false;
  // SameSite alone still lets sister subdomains post with the cookie
  const origin = req.get('origin');
  if (origin && origin.replace(/^https?:\/\//, '') !== req.get('host')) return false;
  const value = (req.get('cookie') || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  const [expires, signature] = (value?.slice(COOKIE.length + 1) || '').split('.');
  // the upper bound ends cookies issued when sessions lasted longer
  return Number(expires) > Date.now() && Number(expires) <= Date.now() + SESSION_MS && same(signature || '', hmac(key, expires));
}

const hasApiKey = (req) => isApiKey(req.get('x-api-key')) || isApiKey(bearerOf(req));

const subscriberKey = (req) => [bearerOf(req), req.get('x-api-key')].find((k) => k?.startsWith(KEY_PREFIX));

// sets req.subscriber; anything that is not a known key is 401, a lapsed plan is 402
async function asSubscriber(req, res, next, key) {
  try {
    req.subscriber = await findByKey(key);
    if (!req.subscriber) return deny(res, 401, 'Unauthorized');
    assertActive(req.subscriber); // quota is checked against the size, on chunk and finish
    next();
  } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ success: false, error: e.status ? e.message : 'Server error', ...(e.status === 402 ? { upgrade: UPGRADE_URL } : {}) });
  }
}

export function requireApiKey(req, res, next) {
  if (hasApiKey(req)) return next();
  const key = subscriberKey(req);
  return key ? asSubscriber(req, res, next, key) : deny(res, 401, 'Unauthorized');
}

// Runs before any body is written to disk.
export function requireUploader(req, res, next) {
  const bearer = bearerOf(req);
  if (isApiKey(bearer) || isApiKey(req.get('x-api-key'))) return next();
  const key = subscriberKey(req);
  if (key) return asSubscriber(req, res, next, key);
  if (bearer) {
    if (validJwt(bearer)) return next();
    req.permit = readPermit(bearer);
    return req.permit ? next() : deny(res, 401, 'Upload permit invalid or expired');
  }
  if (hasSession(req) || isInternal(req)) return next();
  return deny(res, 401, 'Unauthorized');
}

/** One permit = one upload, and an upload stays with the user who started it. */
export function claimUpload(permit, uploadDir) {
  const create = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.writeFileSync(file, value, { flag: 'wx' }); return true; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      return fs.readFileSync(file, 'utf8') === value;
    }
  };
  const id = path.basename(uploadDir);
  return create(path.join(path.dirname(uploadDir), '_permits', permit.jti), id)
    && create(path.join(uploadDir, 'owner'), permit.sub);
}

const clientIp = (req) => req.get('x-real-ip') || req.socket.remoteAddress;

const hits = new Map(); // ip -> { count, until }
const RATE = Number(env('RATE_LIMIT_PER_MIN')) || 1200;
setInterval(() => { for (const [ip, h] of hits) if (h.until < Date.now()) hits.delete(ip); }, 60e3).unref();
export function rateLimit(req, res, next) {
  const ip = clientIp(req), now = Date.now();
  let h = hits.get(ip);
  if (!h || h.until < now) hits.set(ip, (h = { count: 0, until: now + 60e3 }));
  if (++h.count <= RATE) return next();
  res.setHeader('Retry-After', Math.ceil((h.until - now) / 1000));
  return deny(res, 429, 'Too many requests');
}

const LOGIN_TRIES = 5, LOGIN_WINDOW = 15 * 60e3;
const attempts = new Map(); // ip -> { count, until }
setInterval(() => { for (const [ip, t] of attempts) if (t.until < Date.now()) attempts.delete(ip); }, 60e3).unref();
const tooMany = (req, res) => {
  const ip = clientIp(req);
  const now = Date.now();
  let tries = attempts.get(ip);
  if (!tries || tries.until < now) attempts.set(ip, (tries = { count: 0, until: now + LOGIN_WINDOW }));
  if (tries.count >= LOGIN_TRIES) {
    res.setHeader('Retry-After', Math.ceil((tries.until - now) / 1000));
    deny(res, 429, 'Too many attempts, try again later');
    return true;
  }
  tries.count++;
  return false;
};
function signIn(res, key) {
  const expires = String(Date.now() + SESSION_MS);
  res.setHeader('Set-Cookie', `${COOKIE}=${expires}.${hmac(key, expires)}; Max-Age=${SESSION_MS / 1000}; Path=/api; HttpOnly; Secure; SameSite=Strict`);
}
export function adminRoutes(app) {
  app.get('/api/admin/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!hasSession(req)) return deny(res, 401, 'Unauthorized');
    res.json({ success: true });
  });
  app.post('/api/admin/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const key = sessionKey();
    if (!key) return deny(res, 503, 'Admin login is not configured');
    if (tooMany(req, res)) return;
    if (!same(req.body?.password ?? '', env('TITAN_ADMIN_PASSWORD'))) return deny(res, 401, 'Wrong password');
    attempts.delete(clientIp(req));
    signIn(res, key);
    res.json({ success: true });
  });
}

// The owner's keys, from the service variables. TITAN_API_KEYS is a list.
const ownerKeys = () => [env('TITAN_ADMIN_PASSWORD'), env('TITAN_API_KEY'), ...env('TITAN_API_KEYS').split(/[\s,;"'[\]]+/)]
  .map((k) => k.trim()).filter(Boolean);

/** The subscriber page's login with an owner key: also signs in as admin. Answers the request itself when it is not one. */
export function ownerLogin(req, res) {
  if (tooMany(req, res)) return false;
  const given = String(req.body?.key ?? '').trim();
  if (!ownerKeys().some((k) => same(given, k))) { deny(res, 401, 'Unknown API key'); return false; }
  attempts.delete(clientIp(req));
  if (sessionKey()) signIn(res, sessionKey());
  return true;
}

export const adminSignOut = (res) => res.setHeader('Set-Cookie', `${COOKIE}=; Max-Age=0; Path=/api; HttpOnly; Secure; SameSite=Strict`);
