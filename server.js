// QaisyPro Uploader - TITAN - CROSS TEAM ONE
// Chunk + Resume + Unzip + Decompress + Publish + Team Channel
// English only - Translatable

import express from 'express';
import multer from 'multer';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import { spawn } from 'child_process';
import unzipper from 'unzipper';
import { PERMIT_TYPES, requireApiKey, requireUploader, claimUpload, adminRoutes } from './auth.js';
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

// R2 serves a file with the type it was stored with; without it a video link downloads instead of playing.
const TYPES = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', srt: 'text/plain; charset=utf-8', json: 'application/json', zip: 'application/zip',
};
const typeOf = (name) => TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
// names with spaces, #, ? or Arabic letters must still give a link that can be copied and opened
const linkFor = (stamp, name) => `${CDN_URL}/qaisypro/${stamp}-${name.split('/').map(encodeURIComponent).join('/')}`;

// Optional 1080p / 720p / 480p copy. The number is the short side, so portrait video works too; never upscales.
let transcodeQueue = Promise.resolve();
// Studio edits (trim, speed, filter, format, mute). Only known values ever reach ffmpeg.
const FILTERS = {
  bw: 'hue=s=0',
  sepia: 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131',
  vivid: 'eq=saturation=1.35:contrast=1.08',
};
const CROPS = { '9:16': [9, 16], '16:9': [16, 9] };
function cleanEdits(e) {
  if (!e || typeof e !== 'object') return null;
  const time = (v) => (Number.isFinite(v) && v > 0 && v < 86400 ? v : 0);
  const out = {
    start: time(e.trimStart), end: time(e.trimEnd),
    speed: [0.5, 1.5, 2].includes(e.speed) ? e.speed : 1,
    filter: Object.hasOwn(FILTERS, e.filter) ? e.filter : null,
    crop: Object.hasOwn(CROPS, e.aspect) ? CROPS[e.aspect] : null,
    mute: e.mute === true,
  };
  if (out.end && out.end <= out.start) out.end = 0;
  return out.start || out.end || out.speed !== 1 || out.filter || out.crop || out.mute ? out : null;
}

function transcode(input, output, side, edits) {
  const run = () => new Promise((resolve, reject) => {
    const scale = `scale=w='if(gt(iw,ih),-2,trunc(min(iw,${side})/2)*2)':h='if(gt(iw,ih),trunc(min(ih,${side})/2)*2,-2)'`;
    const { start = 0, end = 0, speed = 1, filter, crop, mute } = edits || {};
    const cut = [...(start ? ['-ss', String(start)] : []), ...(end ? ['-t', String(end - start)] : [])];
    const video = [
      crop && `crop=w='trunc(min(iw,ih*${crop[0]}/${crop[1]})/2)*2':h='trunc(min(ih,iw*${crop[1]}/${crop[0]})/2)*2'`,
      filter && FILTERS[filter],
      scale,
      speed !== 1 && `setpts=PTS/${speed}`,
    ].filter(Boolean).join(',');
    const audio = mute ? ['-an'] : ['-map', '0:a:0?', ...(speed !== 1 ? ['-af', `atempo=${speed}`] : []), '-c:a', 'aac', '-b:a', '128k'];
    const ff = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', ...cut, '-i', input,
      '-map', '0:v:0', ...audio, '-vf', video, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-pix_fmt', 'yuv420p', '-threads', '2', '-movflags', '+faststart', output],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    ff.on('error', reject);
    ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err}`))));
  });
  const job = transcodeQueue.then(run); // one at a time, so uploads keep being served
  transcodeQueue = job.catch(() => {});
  return job;
}

async function titanUpload(Key, stream) {
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key, ContentType: typeOf(Key), CacheControl: 'public, max-age=31536000, immutable' }));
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

const healthHandler = (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Content-Type', 'application/json');
  res.json({ ok: true, missing: configured(), version: 'QaisyPro-TITAN-CROSS-TEAM-ONE', nodes: PARTNER_NODES });
};
app.get('/health', healthHandler);
app.get('/api/health', healthHandler);
app.get('/healthz', healthHandler);
app.use(express.static('public', { maxAge: 0, etag: false }));
adminRoutes(app);

// Resumable upload: 2 MB chunks kept on disk until the file is published.
// Set CHUNKS_DIR (or attach a Railway volume) to keep half-finished uploads across deploys.
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const chunksDir = process.env.CHUNKS_DIR || path.join(volume || os.tmpdir(), 'qaisypro-chunks');
const incomingDir = path.join(chunksDir, '_incoming');
fs.mkdirSync(incomingDir, { recursive: true });
const uploadChunk = multer({ dest: incomingDir, limits: { fileSize: 10 * MB } });
const jobs = new Map(); // uploadId -> running publish
const failures = new Map(); // uploadId -> last publish error

const chunkDir = (id) => (/^(?!_)[A-Za-z0-9_-]{1,80}$/.test(id || '') ? path.join(chunksDir, id) : null);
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

app.post('/api/upload/chunk', requireUploader, uploadChunk.single('chunk'), (req, res) => {
  try {
    const dir = chunkDir(req.body.uploadId);
    const index = Number(req.body.index);
    if (!dir || !req.file || !Number.isInteger(index) || index < 0) {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(400).json({ success: false, error: 'Bad chunk' });
    }
    const refuse = (error) => { fs.unlink(req.file.path, () => {}); res.status(403).json({ success: false, error }); };
    if (req.permit) {
      if (!claimUpload(req.permit, dir)) return refuse('Permit does not cover this upload');
      const others = listChunks(dir).filter((i) => i !== index).reduce((sum, i) => sum + fs.statSync(path.join(dir, `${i}.part`)).size, 0);
      if (others + req.file.size > req.permit.max) return refuse('File larger than permitted');
    }
    if (readDone(dir)) { fs.unlink(req.file.path, () => {}); return res.json({ success: true, chunk: index }); }
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(req.file.path, path.join(dir, `${index}.part`));
    res.json({ success: true, chunk: index });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/upload/status', requireUploader, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const dir = chunkDir(req.query.uploadId);
  if (!dir) return res.status(400).json({ success: false, error: 'Bad uploadId' });
  if (req.permit && !claimUpload(req.permit, dir)) return res.status(403).json({ success: false, error: 'Permit does not cover this upload' });
  res.json({ uploaded: listChunks(dir), processing: jobs.has(req.query.uploadId), done: readDone(dir) });
});

async function publish(dir, { teamLink = 'hassania', fileName = 'clip.mp4', icon = 'video', signalMap = {}, quality, edits: rawEdits }) {
  let name = safeName(fileName) || 'file';
  const stamp = Date.now();
  const finalPath = path.join(incomingDir, `${stamp}-${path.basename(dir)}`);
  try {
    await pipeline(async function* () {
      for (const i of listChunks(dir)) yield* fs.createReadStream(path.join(dir, `${i}.part`));
    }, fs.createWriteStream(finalPath));
    const uploaded = [];
    let qualityFailed = false;
    if (name.toLowerCase().endsWith('.zip')) {
      const zip = await unzipper.Open.file(finalPath);
      for (const e of zip.files.filter((x) => x.type === 'File')) {
        const n = safeName(e.path);
        if (!n) continue;
        await titanUpload(`qaisypro/${stamp}-${n}`, e.stream());
        uploaded.push(n);
      }
    } else {
      let source = finalPath;
      const side = { '1080p': 1080, '720p': 720, '480p': 480 }[quality];
      const edits = cleanEdits(rawEdits);
      if ((side || edits) && typeOf(name).startsWith('video/')) {
        try {
          await transcode(finalPath, `${finalPath}.mp4`, side || 4320, edits);
          source = `${finalPath}.mp4`;
          name = `${name.slice(0, name.length - path.extname(name).length)}-${side ? quality : 'edit'}.mp4`;
        } catch (e) {
          // never publish the unedited original: the user may have cut something out
          if (edits) throw e;
          console.error(e); // the upload must not be lost: publish the original and say so
          qualityFailed = true;
        }
      }
      await titanUpload(`qaisypro/${stamp}-${name}`, fs.createReadStream(source));
      uploaded.push(name);
    }
    const urls = uploaded.map((n) => linkFor(stamp, n));
    const result = { success: true, system: 'Qaisypro', mode: 'TITAN', team: 'CROSS-TEAM-ONE', via: pickBestNode(signalMap), uploaded, urls, teamLink, icon, keepOpen: true, qualityFailed };
    fs.writeFileSync(path.join(dir, 'done.json'), JSON.stringify(result));
    for (const i of listChunks(dir)) fs.rmSync(path.join(dir, `${i}.part`), { force: true });
    return result;
  } finally {
    fs.rm(finalPath, { force: true }, () => {});
    fs.rm(`${finalPath}.mp4`, { force: true }, () => {});
  }
}

// Safe to call twice: the page and the service worker may both ask to finish.
// With async:true it answers 202 at once and the client polls until it is done.
app.post('/api/upload/finish', requireUploader, async (req, res) => {
  const { uploadId, total, size, async: later } = req.body;
  const dir = chunkDir(uploadId);
  if (!dir) return res.status(400).json({ success: false, error: 'Bad uploadId' });
  if (req.permit) {
    const type = path.extname(safeName(String(req.body.fileName || 'clip.mp4'))).slice(1).toLowerCase();
    if (!PERMIT_TYPES.includes(type) || !claimUpload(req.permit, dir)) return res.status(403).json({ success: false, error: 'Permit does not cover this upload' });
  }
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
app.post('/api/qaisypro', requireApiKey, upload.single('file'), async (req, res) => {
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
        await titanUpload(`qaisypro/${stamp}-${n}`, e.stream());
        uploaded.push(n);
      }
    } else {
      await titanUpload(`qaisypro/${stamp}-${name}`, fs.createReadStream(file.path));
      uploaded.push(name);
    }
    const urls = uploaded.map((n) => linkFor(stamp, n));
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
