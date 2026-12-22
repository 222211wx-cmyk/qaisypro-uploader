// QaisyPro Uploader - TITAN - CROSS TEAM ONE
// Chunk + Resume + Unzip + Decompress + Publish + Team Channel
// English only - Translatable

import express from 'express';
import multer from 'multer';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import unzipper from 'unzipper';
import { S3Client, PutObjectCommand, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand } from '@aws-sdk/client-s3';

const app = express();
app.disable('x-powered-by');
app.use(express.json());

const ALLOWED = ['https://gdnaarena.app', 'https://www.gdnaarena.app'];
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && (ALLOWED.includes(origin) || origin.endsWith('.up.railway.app'))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', 'https://gdnaarena.app');
  }
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

const Bucket = process.env.R2_BUCKET;
const MB = 1024 * 1024;
const CHUNK = 10 * MB;

const s3 = new S3Client({
  region: 'auto',
  forcePathStyle: true,
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
  },
});

const PARTNER_NODES = process.env.PARTNER_NODES ? process.env.PARTNER_NODES.split(',') : [];
const CDN_URL = (process.env.R2_PUBLIC_URL || '').replace(/\/$/, '');

function pickBestNode(signalMap = {}) {
  let best = PARTNER_NODES[0] || 'self';
  let bestSignal = -1;
  for (const [node, signal] of Object.entries(signalMap)) {
    if (signal > bestSignal) { bestSignal = signal; best = node; }
  }
  return best;
}

const configured = () => ['R2_ENDPOINT','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_BUCKET','R2_PUBLIC_URL'].filter((k) => !process.env[k]);

function safeName(p) {
  return path.posix.normalize(p.replace(/\\/g, '/')).split('/').filter((s) => s && s !== '..' && s !== '.').join('/');
}

async function titanUpload(Key, stream) {
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key }));
  try {
    const parts = [];
    let buf = Buffer.alloc(0);
    const sendPart = async (Body) => {
      const PartNumber = parts.length + 1;
      const p = await s3.send(new UploadPartCommand({ Bucket, Key, UploadId, PartNumber, Body }));
      parts.push({ ETag: p.ETag, PartNumber });
    };
    for await (const c of stream) {
      buf = Buffer.concat([buf, c]);
      while (buf.length >= CHUNK) {
        await sendPart(buf.subarray(0, CHUNK));
        buf = buf.subarray(CHUNK);
      }
    }
    if (buf.length > 0 || parts.length === 0) await sendPart(buf);
    await s3.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: parts } }));
  } catch (e) {
    await s3.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId })).catch(() => {});
    throw e;
  }
}

async function put(Key, size, stream, ContentType) {
  return titanUpload(Key, stream);
}

const healthHandler = (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Content-Type', 'application/json');
  res.json({ ok: true, missing: configured(), version: 'QaisyPro-TITAN-CROSS-TEAM-ONE', nodes: PARTNER_NODES });
};
app.get('/health', healthHandler);
app.get('/api/health', healthHandler);
app.get('/healthz', healthHandler);
app.use(express.static('public', { maxAge: 0, etag: false }));

// Resumable upload: 2 MB chunks kept on disk until the file is published.
// Set CHUNKS_DIR (or attach a Railway volume) to keep half-finished uploads across deploys.
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const chunksDir = process.env.CHUNKS_DIR || path.join(volume || os.tmpdir(), 'qaisypro-chunks');
const incomingDir = path.join(chunksDir, '_incoming');
fs.mkdirSync(incomingDir, { recursive: true });
const uploadChunk = multer({ dest: incomingDir, limits: { fileSize: 10 * MB } });
const jobs = new Map(); // uploadId -> running publish
const failures = new Map(); // uploadId -> last publish error

const chunkDir = (id) => (/^[A-Za-z0-9_-]{1,80}$/.test(id || '') && id !== '_incoming' ? path.join(chunksDir, id) : null);
const listChunks = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d+\.part$/.test(f)).map((f) => parseInt(f, 10)).sort((a, b) => a - b) : []);
const readDone = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'done.json'), 'utf8')); } catch { return null; } };

// forget uploads nobody touched for 7 days
const sweep = () => {
  for (const root of [chunksDir, incomingDir]) {
    for (const n of fs.readdirSync(root)) {
      const p = path.join(root, n);
      try { if (p !== incomingDir && Date.now() - fs.statSync(p).mtimeMs > 7 * 24 * 3600e3) fs.rmSync(p, { recursive: true, force: true }); } catch {}
    }
  }
};
sweep();
setInterval(sweep, 3600e3).unref();

app.post('/api/upload/chunk', uploadChunk.single('chunk'), (req, res) => {
  try {
    const dir = chunkDir(req.body.uploadId);
    const index = Number(req.body.index);
    if (!dir || !req.file || !Number.isInteger(index) || index < 0) {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(400).json({ success: false, error: 'Bad chunk' });
    }
    if (readDone(dir)) { fs.unlink(req.file.path, () => {}); return res.json({ success: true, chunk: index }); }
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(req.file.path, path.join(dir, `${index}.part`));
    res.json({ success: true, chunk: index });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/upload/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const dir = chunkDir(req.query.uploadId);
  if (!dir) return res.status(400).json({ success: false, error: 'Bad uploadId' });
  res.json({ uploaded: listChunks(dir), processing: jobs.has(req.query.uploadId), done: readDone(dir) });
});

async function publish(dir, { teamLink = 'hassania', fileName = 'clip.mp4', icon = 'video', signalMap = {} }) {
  const name = safeName(fileName) || 'file';
  const stamp = Date.now();
  const finalPath = path.join(incomingDir, `${stamp}-${path.basename(dir)}`);
  try {
    await pipeline(async function* () {
      for (const i of listChunks(dir)) yield* fs.createReadStream(path.join(dir, `${i}.part`));
    }, fs.createWriteStream(finalPath));
    const uploaded = [];
    if (name.toLowerCase().endsWith('.zip')) {
      const zip = await unzipper.Open.file(finalPath);
      for (const e of zip.files.filter((x) => x.type === 'File')) {
        const n = safeName(e.path);
        if (!n) continue;
        await put(`qaisypro/${stamp}-${n}`, e.uncompressedSize, e.stream());
        uploaded.push(n);
      }
    } else {
      await put(`qaisypro/${stamp}-${name}`, fs.statSync(finalPath).size, fs.createReadStream(finalPath));
      uploaded.push(name);
    }
    const urls = uploaded.map((n) => `${CDN_URL}/qaisypro/${stamp}-${n}`);
    const result = { success: true, system: 'Qaisypro', mode: 'TITAN', team: 'CROSS-TEAM-ONE', via: pickBestNode(signalMap), uploaded, urls, teamLink, icon, keepOpen: true };
    fs.writeFileSync(path.join(dir, 'done.json'), JSON.stringify(result));
    for (const i of listChunks(dir)) fs.rmSync(path.join(dir, `${i}.part`), { force: true });
    return result;
  } finally {
    fs.rm(finalPath, { force: true }, () => {});
  }
}

// Safe to call twice: the page and the service worker may both ask to finish.
// With async:true it answers 202 at once and the client polls until it is done.
app.post('/api/upload/finish', async (req, res) => {
  const { uploadId, total, size, async: later } = req.body;
  const dir = chunkDir(uploadId);
  if (!dir) return res.status(400).json({ success: false, error: 'Bad uploadId' });
  const done = readDone(dir);
  if (done) return res.json(done);
  const missingEnv = configured();
  if (missingEnv.length) return res.status(503).json({ success: false, error: `Missing env vars: ${missingEnv.join(', ')}` });
  if (!jobs.has(uploadId)) {
    if (later && failures.has(uploadId)) {
      const error = failures.get(uploadId);
      failures.delete(uploadId);
      return res.status(500).json({ success: false, error });
    }
    const have = listChunks(dir);
    const complete = have.length && (total === undefined || (have.length === Number(total) && have.every((v, i) => v === i)))
      && (size === undefined || have.reduce((sum, i) => sum + fs.statSync(path.join(dir, `${i}.part`)).size, 0) === Number(size));
    if (!complete) return res.status(409).json({ success: false, error: 'Missing chunks', uploaded: have });
    failures.delete(uploadId);
    const job = publish(dir, req.body);
    jobs.set(uploadId, job);
    job.catch((e) => { console.error(e); failures.set(uploadId, e.message); }).finally(() => jobs.delete(uploadId));
  }
  if (later) return res.status(202).json({ success: true, processing: true });
  try {
    res.json(await jobs.get(uploadId));
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

const upload = multer({ dest: os.tmpdir() });
app.post('/api/qaisypro', upload.single('file'), async (req, res) => {
  const file = req.file;
  try {
    const missing = configured();
    if (missing.length) return res.status(503).json({ success: false, error: `Missing env vars: ${missing.join(', ')}` });
    if (!file) return res.status(400).json({ success: false, error: 'No file' });
    const name = safeName(file.originalname) || 'file';
    const isZip = name.toLowerCase().endsWith('.zip');
    const stamp = Date.now();
    const uploaded = [];
    if (isZip) {
      const dir = await unzipper.Open.file(file.path);
      const entries = dir.files.filter((e) => e.type === 'File');
      for (const e of entries) {
        const n = safeName(e.path);
        if (!n) continue;
        await put(`qaisypro/${stamp}-${n}`, e.uncompressedSize, e.stream());
        uploaded.push(n);
      }
    } else {
      await put(`qaisypro/${stamp}-${name}`, file.size, fs.createReadStream(file.path), file.mimetype);
      uploaded.push(name);
    }
    const base = CDN_URL;
    const urls = uploaded.map(n => `${base}/qaisypro/${stamp}-${n}`);
    res.json({ success: true, system: 'Qaisypro', mode: 'TITAN', team: 'CROSS-TEAM-ONE', uploaded, urls });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: e.message });
  } finally {
    if (file) fs.unlink(file.path, () => {});
  }
});

app.get('/download/:fileName', async (req, res) => {
  const fileName = safeName(req.params.fileName);
  res.json({ ok: true, download: `${CDN_URL}/qaisypro/${fileName}`, team: 'CROSS-TEAM-ONE' });
});

app.get('/preview/:fileName', async (req, res) => {
  res.json({
    ok: true,
    thumbnail: `${CDN_URL}/thumbs/${safeName(req.params.fileName)}.jpg`,
    preview: `${CDN_URL}/preview/${safeName(req.params.fileName)}`,
  });
});

app.get('/nodes', (req, res) => {
  res.json({ ok: true, nodes: PARTNER_NODES, mode: 'WIN-WIN - CROSS-TEAM-ONE' });
});

app.listen(process.env.PORT || 8080, '0.0.0.0', () => console.log('QaisyPro TITAN Ready'));
