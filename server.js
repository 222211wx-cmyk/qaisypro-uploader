// QaisyPro Uploader - TITAN - CROSS TEAM ONE
// Chunk + Resume + Unzip + Decompress + Publish + Team Channel
// English only - Translatable

import express from 'express';
import multer from 'multer';
import os from 'os';
import fs from 'fs';
import path from 'path';
import unzipper from 'unzipper';
import { S3Client, PutObjectCommand, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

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

const uploadChunk = multer({ dest: os.tmpdir() });
const chunksDir = path.join(os.tmpdir(), 'qaisypro-chunks');
if (!fs.existsSync(chunksDir)) fs.mkdirSync(chunksDir, { recursive: true });

app.post('/api/upload/chunk', uploadChunk.single('chunk'), (req, res) => {
  try {
    const { uploadId, index } = req.body;
    const dir = path.join(chunksDir, safeName(uploadId));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(req.file.path, path.join(dir, `${index}.part`));
    res.json({ success: true, chunk: index });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/upload/status', (req, res) => {
  const dir = path.join(chunksDir, safeName(req.query.uploadId || ''));
  if (!fs.existsSync(dir)) return res.json({ uploaded: [] });
  const uploaded = fs.readdirSync(dir).map(f => parseInt(f.split('.')[0])).filter(n => !isNaN(n));
  res.json({ uploaded });
});

app.post('/api/upload/finish', async (req, res) => {
  try {
    const { uploadId, teamLink = 'hassania', fileName = 'clip.mp4', icon = 'video', signalMap = {} } = req.body;
    const dir = path.join(chunksDir, safeName(uploadId));
    const parts = fs.readdirSync(dir).sort((a, b) => parseInt(a) - parseInt(b));
    const stamp = Date.now();
    const finalPath = path.join(os.tmpdir(), `${stamp}-${safeName(fileName)}`);
    const ws = fs.createWriteStream(finalPath);
    for (const p of parts) { ws.write(fs.readFileSync(path.join(dir, p))); }
    ws.end();
    await new Promise(r => ws.on('finish', r));
    const uploaded = [];
    const base = CDN_URL;
    const isZip = fileName.toLowerCase().endsWith('.zip');
    const bestNode = pickBestNode(signalMap);
    if (isZip) {
      const zip = await unzipper.Open.file(finalPath);
      for (const e of zip.files.filter(x => x.type === 'File')) {
        const n = safeName(e.path);
        if (!n) continue;
        const Key = `qaisypro/${stamp}-${n}`;
        await put(Key, e.uncompressedSize, e.stream());
        uploaded.push(n);
      }
    } else {
      await put(`qaisypro/${stamp}-${safeName(fileName)}`, fs.statSync(finalPath).size, fs.createReadStream(finalPath));
      uploaded.push(fileName);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.unlink(finalPath, () => {});
    const urls = uploaded.map(n => `${base}/qaisypro/${stamp}-${n}`);
    res.json({ success: true, system: 'Qaisypro', mode: 'TITAN', team: 'CROSS-TEAM-ONE', via: bestNode, uploaded, urls, teamLink, icon, keepOpen: true });
  } catch (e) {
    console.error(e);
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
  const direct = await getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: `qaisypro/${fileName}` }), { expiresIn: 3600 });
  res.json({ ok: true, download: `${CDN_URL}/qaisypro/${fileName}`, direct, team: 'CROSS-TEAM-ONE' });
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
