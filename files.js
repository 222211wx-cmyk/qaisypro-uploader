// Every object published to R2 is recorded in titan.files, so it can be listed
// and deleted. Deleting gives the subscriber the space back.
import { DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { hasSession } from './auth.js';
import { SaasError, KEY_PREFIX, NOW, query, transaction, findByKey } from './saas.js';

const LIMIT = 200;
// A visit is one browser tab on /account. Its files live while it reports in (every 30 s), for
// IDLE after it goes silent (a phone may freeze a background tab), and LEAVING after it says
// goodbye, which is long enough for a reload to claim them back.
const IDLE = '30 minutes', LEAVING = '60 seconds';
export const cleanVisit = (value) => (/^[A-Za-z0-9-]{8,64}$/.test(value) ? String(value) : null);

export async function subscriberOf(req) {
  const key = /^Bearer (.+)$/.exec(req.get('authorization') || '')?.[1] || req.get('x-api-key') || '';
  const subscriber = key.startsWith(KEY_PREFIX) && await findByKey(key);
  if (!subscriber) throw new SaasError(401, 'Unknown API key');
  return subscriber;
}

/** files: [{ key, url, size }]. One statement, so a ZIP is recorded completely or not at all. */
export async function recordFiles(subscriberId, files, visit = null) {
  await query(`INSERT INTO titan.files (subscriber_id, r2_key, public_url, size_bytes, visit, expires_at)
    SELECT $1::int, u.*, $5::text, CASE WHEN $5::text IS NULL THEN NULL ELSE ${NOW} + interval '${IDLE}' END
    FROM unnest($2::text[], $3::text[], $4::bigint[]) AS u`,
  [subscriberId, files.map((f) => f.key), files.map((f) => f.url), files.map((f) => f.size), visit]);
}

const COLUMNS = `f.id, f.public_url AS url, f.size_bytes::float AS size_bytes,
  to_char(f.created_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS created_at`;

export function fileRoutes(app, { api, s3, Bucket, cdnUrl }) {
  // the row goes first, so two requests cannot refund the same file twice; R2 failing rolls it back
  const remove = (where, values) => transaction(async (q) => {
    const [file] = await q(`DELETE FROM titan.files WHERE ${where} RETURNING r2_key, size_bytes, subscriber_id`, values);
    if (!file) return false;
    if (file.subscriber_id) {
      await q('UPDATE titan.titan_subscribers SET used_bytes = GREATEST(0, used_bytes - $2) WHERE id = $1', [file.subscriber_id, file.size_bytes]);
    }
    await deleteObject(file.r2_key);
    return true;
  });
  const deleteObject = async (Key) => {
    try { await s3.send(new DeleteObjectCommand({ Bucket, Key })); } catch (e) {
      console.error('delete', Key, e.message);
      throw new SaasError(502, 'Could not delete from storage, try again');
    }
  };
  const fileId = (value) => {
    const id = Number(value);
    if (!Number.isInteger(id) || id < 1 || id > 2 ** 31 - 1) throw new SaasError(400, 'Bad id');
    return id;
  };

  app.get('/api/saas/files', api(async (req, res) => {
    const subscriber = await subscriberOf(req);
    res.json({ success: true, files: await query(`SELECT ${COLUMNS} FROM titan.files f WHERE f.subscriber_id = $1 ORDER BY f.id DESC LIMIT ${LIMIT}`, [subscriber.id]) });
  }));
  app.post('/api/saas/files/:id/delete', api(async (req, res) => {
    const subscriber = await subscriberOf(req);
    if (!await remove('id = $1 AND subscriber_id = $2', [fileId(req.params.id), subscriber.id])) throw new SaasError(404, 'File not found');
    res.json({ success: true });
  }));

  const visitOf = async (req) => {
    const subscriber = await subscriberOf(req), visit = cleanVisit(req.body?.visit);
    if (!visit) throw new SaasError(400, 'Bad visit');
    return [subscriber.id, visit];
  };
  // "still here" (or "leaving"): answers with the files of this visit
  app.post('/api/saas/visit', api(async (req, res) => {
    const who = await visitOf(req);
    await query(`UPDATE titan.files SET expires_at = ${NOW} + interval '${req.body.leaving ? LEAVING : IDLE}'
      WHERE subscriber_id = $1 AND visit = $2`, who);
    res.json({ success: true, files: await query(`SELECT ${COLUMNS} FROM titan.files f WHERE f.subscriber_id = $1 AND f.visit = $2 ORDER BY f.id DESC`, who) });
  }));
  // logout: gone now
  app.post('/api/saas/visit/end', api(async (req, res) => {
    const files = await query('SELECT id FROM titan.files WHERE subscriber_id = $1 AND visit = $2', await visitOf(req));
    for (const { id } of files) await remove('id = $1', [id]);
    res.json({ success: true });
  }));
  // Expiry is kept in the database, so a restart loses nothing; a failed R2 delete is retried.
  const sweepVisits = async () => {
    const due = await query(`SELECT id FROM titan.files WHERE expires_at <= ${NOW} LIMIT ${LIMIT}`);
    for (const { id } of due) await remove(`id = $1 AND expires_at <= ${NOW}`, [id]).catch((e) => console.error('auto delete', id, e.message));
  };
  if (process.env.DATABASE_URL) setInterval(() => sweepVisits().catch((e) => console.error('auto delete', e.message)), 30_000).unref();

  const admin = (req, res, next) => (hasSession(req) ? next() : res.status(401).json({ success: false, error: 'Unauthorized' }));

  app.get('/api/admin/files', admin, api(async (req, res) => {
    const email = String(req.query.email || '').trim().toLowerCase();
    res.json({ success: true, files: await query(`SELECT ${COLUMNS}, s.email FROM titan.files f
      LEFT JOIN titan.titan_subscribers s ON s.id = f.subscriber_id
      WHERE $1 = '' OR s.email = $1 ORDER BY f.id DESC LIMIT ${LIMIT}`, [email]) });
  }));
  app.post('/api/admin/files/:id/delete', admin, api(async (req, res) => {
    if (!await remove('id = $1', [fileId(req.params.id)])) throw new SaasError(404, 'File not found');
    res.json({ success: true });
  }));
  // by link, which also reaches files published before they were recorded
  app.post('/api/admin/files/delete-url', admin, api(async (req, res) => {
    const prefix = `${cdnUrl}/qaisypro/`;
    const url = String(req.body?.url || '').trim().split(/[?#]/)[0];
    let key;
    try { key = url.startsWith(prefix) && url.length > prefix.length && `qaisypro/${decodeURIComponent(url.slice(prefix.length))}`; } catch {}
    if (!key) throw new SaasError(400, `The link must start with ${prefix}`);
    if (!await remove('r2_key = $1', [key])) {
      try { await s3.send(new HeadObjectCommand({ Bucket, Key: key })); } catch (e) {
        if (e.$metadata?.httpStatusCode === 404) throw new SaasError(404, 'File not found');
        throw new SaasError(502, 'Could not reach storage, try again');
      }
      await deleteObject(key);
    }
    res.json({ success: true });
  }));
}
