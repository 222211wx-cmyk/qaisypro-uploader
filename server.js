// QaisyPro Uploader - TITAN - CROSS TEAM ONE
// Chunk + Resume + Unzip + Decompress + Publish + Team Channel
// English only - Translatable

import express from 'express';
import multer from 'multer';
import os from 'os';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { spawn } from 'child_process';
import unzipper from 'unzipper';
import { CORS_ORIGINS, PERMIT_TYPES, rateLimit, requireApiKey, requireUploader, claimUpload, adminRoutes, hasSession } from './auth.js';
import { paymentRoutes } from './payments.js';
import { gdnaRoutes } from './gdna.js';
import { fileRoutes, recordFiles, subscriberOf, cleanVisit } from './files.js';
import { loudness, findPeaks, windowAround } from './highlights.js';
import { PLANS, UPGRADE_URL, SaasError, paymentRequired, assertCanUpload, charge, refund, registerFree, activate, describe, findById, usageOf } from './saas.js';
import { S3Client, PutObjectCommand, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';

const app = express();
app.disable('x-powered-by');
// Stripe signs the exact bytes it sent, so this one route keeps the raw body
app.use('/api/webhooks/stripe', express.raw({ type: () => true, limit: '1mb' }));
app.use(express.json());

app.use((req, res, next) => {
  const origin = req.get('origin');
  res.setHeader('Access-Control-Allow-Origin', CORS_ORIGINS.includes(origin) ? origin : CORS_ORIGINS[0]);
  // "*" would not cover Authorization, so the headers are listed
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Chunk-SHA256, X-Upload-Size, X-Upload-Process, X-Titan-Internal');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});
app.use(['/api/upload', '/api/qaisypro', '/api/saas', '/api/file-download', '/sso'], rateLimit);

const Bucket = process.env.R2_BUCKET;
const MB = 1024 * 1024;
const CHUNK = 10 * MB; // R2 multipart size

// Limits. The browser sends 2 MB chunks, at most 1500 of them: 3000 MB, the largest file a plan allows and one the volume can hold.
const UPLOAD_CHUNK = 2 * MB;
const MAX_CHUNKS = 1500;
const MAX_UPLOAD_BYTES = Math.min(Number(process.env.MAX_UPLOAD_BYTES) || Infinity, MAX_CHUNKS * UPLOAD_CHUNK);
const MAX_EXTRACT_BYTES = Number(process.env.MAX_EXTRACT_BYTES) || 2048 * MB;
const MAX_ZIP_FILES = 50;
const ALLOWED_EXTENSIONS = ['.mp4', '.mov', '.webm', '.m4v', '.mp3', '.m4a', '.wav', '.jpg', '.jpeg', '.png', '.webp', '.pdf', '.zip'];
const allowed = (name) => ALLOWED_EXTENSIONS.includes(path.extname(name).toLowerCase());

// an error whose message is safe to show; everything else stays in the log
const UserError = SaasError;
const sendError = (res, e) => {
  if (!(e instanceof UserError)) console.error(e);
  const status = e instanceof UserError ? e.status : 500;
  res.status(status).json({ success: false, error: e instanceof UserError ? e.message : 'Upload processing failed', ...(status === 402 ? { upgrade: UPGRADE_URL } : {}) });
};
// ZIP extraction and 1080p are part of the paid plans
const assertFeatures = (subscriber, name, quality) => {
  if (!subscriber || PLANS[subscriber.plan].paidFeatures) return;
  if (name.toLowerCase().endsWith('.zip')) throw paymentRequired('ZIP extraction needs a paid plan');
  if (quality === '1080p') throw paymentRequired('1080p needs a paid plan');
};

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
const fileEntry = (stamp, name, size) => ({ key: `qaisypro/${stamp}-${name}`, url: linkFor(stamp, name), size });
const dropObject = (Key) => s3.send(new DeleteObjectCommand({ Bucket, Key })).catch((e) => console.error('delete', Key, e.message));
// GDNA and Zenith never wait for the database, so their record is made on the side
const recordInternal = (files) => { recordFiles(null, files).catch((e) => console.error('file record failed', e.message)); };

// Optional 1080p / 720p / 480p copy. The number is the short side, so portrait video works too; never upscales.
// One transcode at a time, so uploads keep being served. Higher priority goes first.
const transcodeQueue = [];
let transcoding = false;
async function nextTranscode() {
  if (transcoding || !transcodeQueue.length) return;
  transcoding = true;
  const { run, resolve, reject } = transcodeQueue.shift();
  await run().then(resolve, reject);
  transcoding = false;
  nextTranscode();
}
// Studio edits (trim, speed, filter, format, mute, text, music). Only known values ever reach ffmpeg.
const FILTERS = {
  bw: 'hue=s=0',
  sepia: 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131',
  vivid: 'eq=saturation=1.35:contrast=1.08',
  cinema: 'eq=contrast=1.12:saturation=0.85:brightness=-0.02,colorbalance=rs=-.06:bs=.08:rh=.08:bh=-.06',
  contrast: 'eq=contrast=1.35',
};
const CROPS = { '9:16': [9, 16], '16:9': [16, 9], '1:1': [1, 1] };
// the format is forced on ffmpeg, so a renamed playlist cannot make it open other files
const MUSIC_FORMATS = { mp3: 'mp3', m4a: 'mov', wav: 'wav', webm: 'matroska', ogg: 'ogg' };
// a prefix of their own, so an edit can never name (and remove) somebody's video upload
const ASSET_ID = /^asset-[A-Za-z0-9-]{1,60}$/;
const TEXT_ANIMATIONS = ['none', 'fade', 'slide', 'scroll'];
function cleanEdits(e) {
  if (!e || typeof e !== 'object') return null;
  const time = (v) => (Number.isFinite(v) && v > 0 && v < 86400 ? v : 0);
  const asset = (a) => a && typeof a.id === 'string' && ASSET_ID.test(a.id);
  const out = {
    start: time(e.trimStart), end: time(e.trimEnd),
    speed: [0.5, 1.5, 2].includes(e.speed) ? e.speed : 1,
    filter: Object.hasOwn(FILTERS, e.filter) ? e.filter : null,
    crop: Object.hasOwn(CROPS, e.aspect) ? CROPS[e.aspect] : null,
    mute: e.mute === true,
    highlights: e.highlights === true,
    text: asset(e.text) ? { id: e.text.id, anim: TEXT_ANIMATIONS.includes(e.text.anim) ? e.text.anim : 'none' } : null,
    music: asset(e.music) && Object.hasOwn(MUSIC_FORMATS, e.music.ext) ? { id: e.music.id, ext: e.music.ext, loop: e.music.loop === true } : null,
  };
  if (out.end && out.end <= out.start) out.end = 0;
  return out.start || out.end || out.speed !== 1 || out.filter || out.crop || out.mute || out.text || out.music || out.highlights ? out : null;
}

// size as displayed (phones store portrait video rotated), length and whether there is sound
function probe(input, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe,concat', '-show_streams', '-show_format', '-of', 'json', input], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    p.on('close', (code) => {
      try {
        const { streams = [], format = {} } = JSON.parse(out);
        const v = streams.find((x) => x.codec_type === 'video');
        if (code !== 0 || !v) throw new Error('no video stream');
        const turn = Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0);
        const [width, height] = Math.abs(turn) % 180 === 90 ? [v.height, v.width] : [v.width, v.height];
        resolve({ width, height, duration: Number(format.duration) || 0, audio: streams.some((x) => x.codec_type === 'audio') });
      } catch (e) { reject(new Error(`ffprobe: ${e.message}`)); }
    });
  });
}

const even = (n) => Math.max(2, Math.trunc(n / 2) * 2);

async function ffmpegArgs(input, output, side, edits, cwd) {
  const { start = 0, end = 0, speed = 1, filter, crop, mute, text, music } = edits || {};
  const cut = [...(start ? ['-ss', String(start)] : []), ...(end ? ['-t', String(end - start)] : [])];
  const info = await probe(input, cwd);
  let { width, height } = info;
  if (crop) [width, height] = [even(Math.min(width, height * crop[0] / crop[1])), even(Math.min(height, width * crop[1] / crop[0]))];
  // the number is the short side; never upscales
  const ratio = Math.min(1, side / Math.min(width, height));
  const [outW, outH] = [even(width * ratio), even(height * ratio)];
  const video = [
    crop && `crop=${width}:${height}`,
    filter && FILTERS[filter],
    `scale=${outW}:${outH}`,
    speed !== 1 && `setpts=PTS/${speed}`,
  ].filter(Boolean).join(',');
  const length = info.duration ? Math.max(0.1, (end ? Math.min(end, info.duration) : info.duration) - start) / speed : 0;
  if ((text || music) && !length) throw new Error('unknown video length');

  const inputs = [...cut, '-i', input];
  const graph = [];
  let next = 1, picture = '[v]', sound = null;
  graph.push(`[0:v:0]${video}[v]`);
  if (text) {
    inputs.push('-loop', '1', '-framerate', '30', '-f', 'png_pipe', '-i', text.path);
    const fade = text.anim === 'fade' ? ',fade=in:st=0:d=1:alpha=1' : '';
    const x = text.anim === 'slide' ? "'min(0,-W+W*t/0.8)'" : text.anim === 'scroll' ? "'W-mod(t*W/4,2*W)'" : '0';
    graph.push(`[${next++}:v]scale=${outW}:${outH},format=rgba${fade}[t]`, `[v][t]overlay=x=${x}:y=0:eval=frame:shortest=1[vt]`);
    picture = '[vt]';
  }
  const original = !mute && info.audio;
  const tempo = speed !== 1 ? `atempo=${speed}` : 'anull';
  if (music) {
    inputs.push(...(music.loop ? ['-stream_loop', '-1'] : []), '-f', MUSIC_FORMATS[music.ext], '-i', music.path);
    const added = `[${next++}:a:0]aresample=48000,aformat=channel_layouts=stereo,apad`;
    if (original) graph.push(`[0:a:0]${tempo},aresample=48000,aformat=channel_layouts=stereo,apad[a0]`, `${added}[a1]`, '[a0][a1]amix=inputs=2:normalize=0,alimiter=limit=0.95[a]');
    else graph.push(`${added}[a]`);
    sound = '[a]';
  } else if (original) {
    graph.push(`[0:a:0]${tempo}[a]`);
    sound = '[a]';
  }
  return ['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe,concat', ...inputs,
    '-filter_complex', graph.join(';'), '-map', picture, ...(sound ? ['-map', sound, '-c:a', 'aac', '-b:a', '128k'] : ['-an']),
    // padded or looped tracks have no end of their own, so the length is fixed here
    ...(length && (text || music) ? ['-t', length.toFixed(3)] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads', '2', '-movflags', '+faststart', output];
}

// Everything heavy that ffmpeg does waits here for its turn.
function queued(priority, run) {
  return new Promise((resolve, reject) => {
    const behind = transcodeQueue.findIndex((q) => q.priority < priority);
    transcodeQueue.splice(behind < 0 ? transcodeQueue.length : behind, 0, { run, resolve, reject, priority });
    nextTranscode();
  });
}

function transcode(input, output, side, edits, priority, precheck, cwd) {
  return queued(priority, async () => {
    precheck();
    const args = await ffmpegArgs(input, output, side, edits, cwd);
    await new Promise((resolve, reject) => {
      const ff = spawn('ffmpeg', args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      ff.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
      ff.on('error', reject);
      ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err}`))));
    });
  });
}

// The text picture and the music arrive as chunked uploads of their own, next to the video's.
async function assemble(source, target) {
  const parts = source ? listChunks(source) : [];
  if (!parts.length) throw new UserError(410, 'The added text or music expired, upload again');
  await pipeline(async function* () {
    for (const i of parts) yield* fs.createReadStream(path.join(source, `${i}.part`));
  }, fs.createWriteStream(target));
}
function assertPng(file) {
  const head = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, 24, 0); } finally { fs.closeSync(fd); }
  const png = head.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  if (!png || head.readUInt32BE(16) > 4096 || head.readUInt32BE(20) > 4096) throw new UserError(415, 'Invalid text image');
}

// Files are read straight from where they lie; uploaded chunks are never joined into a second copy.
const fromFile = (file) => ({ size: fs.statSync(file).size, open: () => fs.createReadStream(file) });
function fromParts(files) {
  const parts = files.map((file) => ({ file, size: fs.statSync(file).size }));
  const size = parts.reduce((sum, p) => sum + p.size, 0);
  // `length` bytes from `offset`, across the parts
  async function* read(offset, length) {
    let at = 0;
    for (const p of parts) {
      const start = Math.max(0, offset - at), end = Math.min(p.size, offset + length - at);
      if (start < end) yield* fs.createReadStream(p.file, { start, end: end - 1 });
      at += p.size;
    }
  }
  return { size, open: (offset = 0, length = size) => Readable.from(read(offset, length || size), { objectMode: false }) };
}

// a subscriber pays for what actually lands in R2
async function uploadFile(stamp, name, source, subscriber, visit) {
  const bytes = source.size;
  const entry = fileEntry(stamp, name, bytes);
  if (subscriber) await charge(subscriber.id, bytes);
  try {
    await titanUpload(entry.key, source.open(), subscriber, visit);
    if (subscriber) await recordFiles(subscriber.id, [entry], visit);
  } catch (e) {
    if (subscriber) { await dropObject(entry.key); await refund(subscriber.id, bytes); }
    throw e;
  }
  if (!subscriber) recordInternal([entry]);
}

// Auto-Highlights: up to three clips around the loudest jumps in the sound. One clip at a
// time is cut, sent to R2 and removed, so only one is ever on the disk.
async function publishHighlights({ input, output, side, edits, priority, precheck, cwd, stamp, name, subscriber, visit }) {
  const { from, to, peaks } = await queued(priority, async () => {
    precheck();
    const info = await probe(input, cwd);
    if (!info.audio) throw new UserError(422, 'This video has no sound to analyse');
    // a trim set by the user also limits where highlights are looked for
    const from = edits.start, to = Math.min(edits.end || info.duration, info.duration);
    const levels = await loudness(input, [...(from ? ['-ss', String(from)] : []), '-t', String(Math.max(0, to - from))], cwd);
    return { from, to, peaks: findPeaks(levels).map((t) => from + t) };
  });
  if (!peaks.length) throw new UserError(422, 'No sudden crowd or whistle peaks were found in this video');
  const base = name.slice(0, name.length - path.extname(name).length);
  const published = [], names = [];
  let charged = 0;
  try {
    for (const [i, peak] of peaks.entries()) {
      await transcode(input, output, side, { ...edits, ...windowAround(peak, from, to) }, priority, precheck, cwd);
      const clip = `${base}-highlight-${i + 1}.mp4`;
      const source = fromFile(output);
      const entry = fileEntry(stamp, clip, source.size);
      if (subscriber) { await charge(subscriber.id, source.size); charged += source.size; }
      await titanUpload(entry.key, source.open(), subscriber, visit);
      fs.rmSync(output, { force: true });
      published.push(entry);
      names.push(clip);
    }
    if (subscriber) await recordFiles(subscriber.id, published, visit);
  } catch (e) {
    // all or nothing
    await Promise.all(published.map((p) => dropObject(p.key)));
    if (subscriber && charged) await refund(subscriber.id, charged);
    throw e;
  }
  if (!subscriber) recordInternal(published);
  return names;
}

async function titanUpload(Key, stream, subscriber, visit) {
  // a file that will be deleted must not live on in caches
  const CacheControl = visit ? 'public, max-age=60' : subscriber ? 'public, max-age=3600' : 'public, max-age=31536000, immutable';
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key, ContentType: typeOf(Key), CacheControl }));
  try {
    const parts = [];
    const sendPart = async (Body) => {
      const PartNumber = parts.length + 1;
      const p = await s3.send(new UploadPartCommand({ Bucket, Key, UploadId, PartNumber, Body }));
      parts.push({ ETag: p.ETag, PartNumber });
    };
    // collected and joined once per part: joining on every read copies the part over and over
    let list = [], held = 0;
    for await (const c of stream) {
      list.push(c);
      held += c.length;
      if (held < CHUNK) continue;
      const all = Buffer.concat(list);
      let at = 0;
      for (; all.length - at >= CHUNK; at += CHUNK) await sendPart(all.subarray(at, at + CHUNK));
      list = [all.subarray(at)];
      held = all.length - at;
    }
    if (held > 0 || parts.length === 0) await sendPart(Buffer.concat(list));
    await s3.send(new CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: parts } }));
  } catch (e) {
    await s3.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId })).catch(() => {});
    throw e;
  }
}

// Every entry is checked before anything is uploaded; the byte count is then
// enforced on the real data, because a ZIP can lie about its sizes.
async function publishZip(source, stamp, subscriber, visit) {
  const zip = await unzipper.Open.custom({ size: async () => source.size, stream: source.open }).catch(() => { throw new UserError(415, 'Invalid ZIP file'); });
  const entries = [];
  let declared = 0;
  for (const e of zip.files) {
    if (e.type !== 'File') continue;
    const n = safeName(e.path);
    if (!n || /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/i.test(n)) continue; // system junk, not published
    if (!allowed(n)) throw new UserError(415, `File type not allowed in ZIP: ${path.posix.basename(n)}`);
    if (entries.push([n, e]) > MAX_ZIP_FILES) throw new UserError(413, `ZIP has more than ${MAX_ZIP_FILES} files`);
    declared += e.uncompressedSize;
  }
  const tooBig = () => new UserError(413, 'ZIP is too large when extracted');
  if (declared > MAX_EXTRACT_BYTES) throw tooBig();
  if (!entries.length) throw new UserError(415, 'ZIP has no files to publish');
  if (subscriber) await charge(subscriber.id, declared);
  const limit = subscriber ? declared : MAX_EXTRACT_BYTES;
  let extracted = 0;
  const published = [];
  try {
    for (const [n, e] of entries) {
      const Key = `qaisypro/${stamp}-${n}`;
      let size = 0;
      await titanUpload(Key, (async function* () {
        for await (const c of e.stream()) {
          if ((extracted += c.length) > limit) throw tooBig();
          size += c.length;
          yield c;
        }
      })(), subscriber, visit);
      published.push(fileEntry(stamp, n, size));
    }
    if (subscriber) await recordFiles(subscriber.id, published, visit);
  } catch (err) {
    // all or nothing
    await Promise.all(published.map((p) => dropObject(p.key)));
    if (subscriber) await refund(subscriber.id, declared);
    throw err;
  }
  if (subscriber && extracted < declared) await refund(subscriber.id, declared - extracted);
  if (!subscriber) recordInternal(published);
  return entries.map(([n]) => n);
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
const chunksDir = path.resolve(process.env.CHUNKS_DIR || path.join(volume || os.tmpdir(), 'qaisypro-chunks'));
const incomingDir = path.join(chunksDir, '_incoming');
fs.mkdirSync(incomingDir, { recursive: true });
const uploadChunk = multer({ dest: incomingDir, limits: { fileSize: UPLOAD_CHUNK + 1, files: 1, fields: 5 } });
// Disk space guard. A file published as it is only needs its own chunks on the disk; FFmpeg adds
// the converted copy. `held` is what this upload already has there, which it does not need again.
const DIRECT_SPACE = 1.3, PROCESS_SPACE = 2.2;
const MAX_PROCESS_BYTES = 1.8 * 1024 * MB;
const SIDES = { '1080p': 1080, '720p': 720, '480p': 480 };
const processes = (name, quality, edits) => typeOf(name).startsWith('video/') && Boolean(SIDES[quality] || cleanEdits(edits));
const diskBytes = () => { const d = fs.statfsSync(chunksDir); return { free: d.bavail * d.bsize, total: d.blocks * d.bsize }; };
// refuses a size that cannot be taken now; one that never can does not stay on the disk until the sweep
function assertRoom(dir, size, held, processing) {
  const factor = processing ? PROCESS_SPACE : DIRECT_SPACE;
  const drop = () => fs.rmSync(dir, { recursive: true, force: true });
  if (processing && size > MAX_PROCESS_BYTES) { drop(); throw new UserError(413, 'Video processing is limited to files up to 1.8 GB'); }
  const { free, total } = diskBytes();
  if (free + held >= factor * size) return;
  if (factor * size > total) drop();
  throw new UserError(507, 'Server temporary buffer is busy, please try a smaller file or retry shortly');
}
const jobs = new Map(); // uploadId -> running publish

// Space is promised to an upload when it starts, so one that was accepted is not cut off
// half way because others started after it. The promise lapses when the upload goes quiet
// and is written next to the chunks, so that it outlives a restart.
const RESERVE_IDLE = 15 * 60e3; // as long as one chunk request may take
const reservations = new Map(); // upload dir -> { size, processing, seen }
const heldBytes = (dir) => listChunks(dir).reduce((sum, i) => sum + chunkSize(dir, i), 0);
const release = (dir) => { reservations.delete(dir); fs.rmSync(path.join(dir, 'reserve.json'), { force: true }); };
function liveReservations() {
  for (const [dir, r] of reservations) {
    if (!jobs.has(dir) && (Date.now() - r.seen > RESERVE_IDLE || !fs.existsSync(dir))) reservations.delete(dir);
  }
  return reservations;
}
function keepReservation(dir, size, processing) {
  const old = reservations.get(dir);
  const next = { size: Math.max(size, old?.size || 0), processing: processing || Boolean(old?.processing), seen: Date.now() };
  reservations.set(dir, next);
  if (old?.size === next.size && old.processing === next.processing) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'reserve.json'), JSON.stringify({ size: next.size, processing: next.processing }));
}
// `have` is what this upload already has on the disk, the arriving chunk included
function reserve(dir, size, have, processing) {
  const mine = liveReservations().get(dir);
  if (!mine || size > mine.size || (processing && !mine.processing)) {
    const factor = processing ? PROCESS_SPACE : DIRECT_SPACE;
    if (processing && size > MAX_PROCESS_BYTES) assertRoom(dir, size, have, true); // refuses with its reason
    let pending = 0, margin = (factor - 1) * size;
    for (const [other, r] of reservations) {
      if (other === dir) continue;
      pending += Math.max(0, r.size - heldBytes(other));
      // one conversion runs at a time, so the largest margin covers them all
      margin = Math.max(margin, ((r.processing ? PROCESS_SPACE : DIRECT_SPACE) - 1) * r.size);
    }
    const { free, total } = diskBytes();
    if (free < pending + size - have + margin) {
      if (factor * size > total) fs.rmSync(dir, { recursive: true, force: true });
      throw new UserError(507, 'Server temporary buffer is busy, please try a smaller file or retry shortly');
    }
  }
  keepReservation(dir, size, processing);
}
const failures = new Map(); // uploadId -> last publish error

// Each subscriber has a private folder, so an upload id cannot reach anyone else's chunks.
const subscriberDir = (subscriber) => path.join(chunksDir, `_sub-${subscriber.id}`);
const chunkDir = (id, subscriber) => (typeof id === 'string' && /^(?!_)[A-Za-z0-9_-]{1,80}$/.test(id)
  ? path.join(subscriber ? subscriberDir(subscriber) : chunksDir, id) : null);
// bytes a subscriber has waiting on this disk, apart from one upload
const pendingBytes = (subscriber, except) => {
  const root = subscriberDir(subscriber);
  if (!fs.existsSync(root)) return 0;
  return fs.readdirSync(root).map((n) => path.join(root, n)).filter((d) => d !== except)
    .reduce((sum, d) => sum + Math.max(heldBytes(d), liveReservations().get(d)?.size || 0), 0);
};
const listChunks = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d+\.part$/.test(f)).map((f) => parseInt(f, 10)).sort((a, b) => a - b) : []);
const chunkSize = (dir, i) => fs.statSync(path.join(dir, `${i}.part`)).size;
const removeChunks = (dir) => { for (const i of listChunks(dir)) fs.rmSync(path.join(dir, `${i}.part`), { force: true }); };
const readDone = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'done.json'), 'utf8')); } catch { return null; } };

// promises made before a restart still hold
function loadReservations(root) {
  for (const n of fs.readdirSync(root)) {
    const dir = path.join(root, n);
    if (n.startsWith('_sub-')) loadReservations(dir);
    if (n.startsWith('_')) continue;
    try { reservations.set(dir, { ...JSON.parse(fs.readFileSync(path.join(dir, 'reserve.json'), 'utf8')), seen: Date.now() }); } catch {}
  }
}
loadReservations(chunksDir);

// Unfinished uploads are dropped after 3 idle hours, so they do not fill the volume; published results are kept 7 days.
const HOUR = 3600e3;
const olderThan = (p, age) => Date.now() - fs.statSync(p).mtimeMs > age;
const prune = (p, age) => { try { if (olderThan(p, age)) fs.rmSync(p, { recursive: true, force: true }); } catch {} };
const sweepUpload = (p) => { if (!jobs.has(p)) prune(p, fs.existsSync(path.join(p, 'done.json')) ? 7 * 24 * HOUR : 3 * HOUR); };
const sweep = () => {
  try {
    for (const n of fs.readdirSync(chunksDir)) {
      const p = path.join(chunksDir, n);
      // a file here may be waiting its turn to be transcoded: leave those of running jobs
      if (n === '_incoming') {
        const running = [...jobs.keys()].map((dir) => `-${path.basename(dir)}`);
        fs.readdirSync(p).filter((f) => !running.some((id) => f.endsWith(id) || f.includes(`${id}.`)))
          .forEach((f) => prune(path.join(p, f), 3 * HOUR));
      }
      else if (n === '_permits') fs.readdirSync(p).forEach((f) => prune(path.join(p, f), 7 * 24 * HOUR));
      else if (n.startsWith('_sub-')) fs.readdirSync(p).forEach((u) => sweepUpload(path.join(p, u)));
      else sweepUpload(p);
    }
  } catch (e) { console.error(e); }
};
sweep();
setInterval(sweep, HOUR).unref();

app.post('/api/upload/chunk', requireUploader, uploadChunk.single('chunk'), (req, res) => {
  const drop = () => { if (req.file) fs.rmSync(req.file.path, { force: true }); };
  const refuse = (status, error) => { drop(); res.status(status).json({ success: false, error }); };
  try {
    const dir = chunkDir(req.body.uploadId, req.subscriber);
    const index = Number(req.body.index);
    if (!dir || !req.file || !Number.isInteger(index) || index < 0 || index >= MAX_CHUNKS) return refuse(400, 'Bad chunk');
    const expected = req.get('x-chunk-sha256');
    if (expected && crypto.createHash('sha256').update(fs.readFileSync(req.file.path)).digest('hex') !== expected.toLowerCase()) {
      return refuse(422, 'Chunk checksum mismatch');
    }
    if (req.permit && !claimUpload(req.permit, dir)) return refuse(403, 'Permit does not cover this upload');
    if (readDone(dir)) { drop(); return res.json({ success: true, chunk: index }); }
    const total = listChunks(dir).filter((i) => i !== index).reduce((sum, i) => sum + chunkSize(dir, i), 0) + req.file.size;
    if (total > MAX_UPLOAD_BYTES) return refuse(413, 'File too large');
    if (req.permit && total > req.permit.max) return refuse(403, 'File larger than permitted');
    // the page announces the whole size, so a file that cannot fit is refused on its first chunk
    const announced = Math.min(Number(req.get('x-upload-size')) || 0, MAX_UPLOAD_BYTES,
      req.subscriber?.max_file_bytes ?? Infinity, req.permit?.max ?? Infinity);
    const size = Math.max(total, announced);
    if (req.subscriber) {
      assertCanUpload(req.subscriber, total);
      // unfinished uploads may not pile up past the plan either
      const room = Math.min(req.subscriber.quota_bytes - req.subscriber.used_bytes, 2 * req.subscriber.max_file_bytes);
      if (pendingBytes(req.subscriber, dir) + size > room) throw paymentRequired('Unfinished uploads already fill your plan');
    }
    reserve(dir, size, total, req.get('x-upload-process') === '1');
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(req.file.path, path.join(dir, `${index}.part`));
    res.json({ success: true, chunk: index });
  } catch (e) {
    drop();
    sendError(res, e);
  }
});

// The second path is for pages cached before this version.
app.get(['/api/upload/status/:uploadId', '/api/upload/status'], requireUploader, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const id = req.params.uploadId ?? req.query.uploadId;
  const dir = chunkDir(id, req.subscriber);
  if (!dir) return res.status(400).json({ success: false, error: 'Bad uploadId' });
  try {
    if (req.permit && !claimUpload(req.permit, dir)) return res.status(403).json({ success: false, error: 'Permit does not cover this upload' });
    const uploadedChunks = listChunks(dir);
    const chunkSizes = Object.fromEntries(uploadedChunks.map((i) => [i, chunkSize(dir, i)]));
    res.json({ uploadedChunks, chunkSizes, uploaded: uploadedChunks, processing: jobs.has(dir), done: readDone(dir) });
  } catch (e) {
    sendError(res, e);
  }
});

async function publish(dir, subscriber, { teamLink = 'hassania', fileName = 'clip.mp4', icon = 'video', signalMap = {}, quality, edits: rawEdits, visit: rawVisit }) {
  const visit = subscriber ? cleanVisit(rawVisit) : null;
  let name = safeName(fileName) || 'file';
  const stamp = Date.now();
  const finalPath = path.join(incomingDir, `${stamp}-${path.basename(dir)}`);
  const assets = []; // text picture and music, if any
  try {
    const chunks = listChunks(dir).map((i) => `${i}.part`);
    const original = fromParts(chunks.map((c) => path.join(dir, c)));
    const uploaded = [];
    let qualityFailed = false;
    if (name.toLowerCase().endsWith('.zip')) {
      uploaded.push(...await publishZip(original, stamp, subscriber, visit));
    } else {
      let source = original;
      let side = SIDES[quality];
      const edits = cleanEdits(rawEdits);
      if (edits && typeOf(name).startsWith('video/')) {
        for (const [key, ext] of [['text', 'png'], ['music', edits.music?.ext]]) {
          if (!edits[key]) continue;
          const from = chunkDir(edits[key].id, subscriber);
          edits[key].path = `${finalPath}.${key}.${ext}`;
          assets.push({ dir: from, file: edits[key].path });
          await assemble(from, edits[key].path);
        }
        if (edits.text) assertPng(edits.text.path);
      }
      if (subscriber && !PLANS[subscriber.plan].paidFeatures && (side || edits)) side = Math.min(side || 720, 720);
      if (edits?.highlights) {
        if (!typeOf(name).startsWith('video/')) throw new UserError(415, 'Auto-Highlights needs a video');
        uploaded.push(...await publishHighlights({
          input: `concat:${chunks.join('|')}`, output: `${finalPath}.mp4`, side: side || 4320, edits,
          priority: subscriber ? PLANS[subscriber.plan].priority : 1,
          precheck: () => assertRoom(dir, original.size, original.size, true), cwd: dir, stamp, name, subscriber, visit,
        }));
      } else if ((side || edits) && typeOf(name).startsWith('video/')) {
        try {
          // GDNA and Zenith are never queued behind outside users
          // checked when its turn comes: the chunks and the assembled copy are on the disk by now
          // names relative to the upload's folder keep the command short with 1000 chunks
          await transcode(`concat:${chunks.join('|')}`, `${finalPath}.mp4`, side || 4320, edits, subscriber ? PLANS[subscriber.plan].priority : 1,
            () => assertRoom(dir, original.size, original.size, true), dir);
          source = fromFile(`${finalPath}.mp4`);
          name = `${name.slice(0, name.length - path.extname(name).length)}-${side ? `${side}p` : 'edit'}.mp4`;
        } catch (e) {
          // never publish the unedited original: the user may have cut something out
          if (edits) throw e;
          console.error(e); // the upload must not be lost: publish the original and say so
          qualityFailed = true;
        }
      }
      if (!edits?.highlights) {
        await uploadFile(stamp, name, source, subscriber, visit);
        uploaded.push(name);
      }
    }
    const urls = uploaded.map((n) => linkFor(stamp, n));
    const result = { success: true, system: 'Qaisypro', mode: 'TITAN', team: 'CROSS-TEAM-ONE', via: pickBestNode(signalMap), uploaded, urls, teamLink, icon, keepOpen: true, qualityFailed };
    fs.writeFileSync(path.join(dir, 'done.json'), JSON.stringify(result));
    removeChunks(dir);
    release(dir);
    for (const a of assets) fs.rmSync(a.dir, { recursive: true, force: true });
    return result;
  } catch (e) {
    if (e instanceof UserError && e.status !== 507) { removeChunks(dir); release(dir); } // a rejected file does not stay on disk; a full disk is worth a retry
    throw e;
  } finally {
    // freed at once, not left for the sweep
    for (const file of [`${finalPath}.mp4`, ...assets.map((a) => a.file)]) fs.rmSync(file, { force: true });
  }
}

// Safe to call twice: the page and the service worker may both ask to finish.
// With async:true it answers 202 at once and the client polls until it is done.
app.post('/api/upload/finish', requireUploader, async (req, res) => {
  try {
    const { uploadId, total, size, async: later, fileName = 'clip.mp4' } = req.body;
    const dir = chunkDir(uploadId, req.subscriber);
    if (!dir) return res.status(400).json({ success: false, error: 'Bad uploadId' });
    if (!Number.isInteger(total) || total < 1 || total > MAX_CHUNKS || !Number.isSafeInteger(size) || size < 0) {
      return res.status(400).json({ success: false, error: 'total and size are required' });
    }
    if (size > MAX_UPLOAD_BYTES) return res.status(413).json({ success: false, error: 'File too large' });
    const name = safeName(String(fileName));
    if (req.permit) {
      const type = path.extname(name).slice(1).toLowerCase();
      if (!PERMIT_TYPES.includes(type) || !claimUpload(req.permit, dir)) return res.status(403).json({ success: false, error: 'Permit does not cover this upload' });
    }
    const done = readDone(dir);
    if (done) return res.json(done);
    if (!allowed(name)) return res.status(415).json({ success: false, error: 'File type not allowed' });
    const missingEnv = configured();
    if (missingEnv.length) return res.status(503).json({ success: false, error: `Missing env vars: ${missingEnv.join(', ')}` });
    if (!jobs.has(dir)) {
      if (later && failures.has(dir)) {
        const error = failures.get(dir);
        failures.delete(dir);
        return sendError(res, error);
      }
      if (req.subscriber) {
        assertCanUpload(req.subscriber, size);
        assertFeatures(req.subscriber, name, req.body.quality);
      }
      const have = listChunks(dir);
      const complete = have.length === total && have.every((v, i) => v === i)
        && have.reduce((sum, i) => sum + chunkSize(dir, i), 0) === size;
      if (!complete) return res.status(409).json({ success: false, error: 'Missing chunks', uploaded: have });
      const processing = processes(name, req.body.quality, req.body.edits);
      assertRoom(dir, size, size, processing);
      keepReservation(dir, size, processing);
      failures.delete(dir);
      const job = publish(dir, req.subscriber, req.body);
      jobs.set(dir, job);
      job.catch((e) => { console.error(e); failures.set(dir, e); }).finally(() => jobs.delete(dir));
    }
    if (later) return res.status(202).json({ success: true, processing: true });
    res.json(await jobs.get(dir));
  } catch (e) {
    sendError(res, e);
  }
});

// a subscriber who cancels gets the space the half-sent file was holding
app.post('/api/upload/cancel', requireUploader, (req, res) => {
  const dir = req.subscriber && chunkDir(req.body?.uploadId, req.subscriber);
  if (!dir) return res.status(400).json({ success: false, error: 'Bad uploadId' });
  if (jobs.has(dir)) return res.status(409).json({ success: false, error: 'Already publishing' });
  if (!readDone(dir)) { reservations.delete(dir); fs.rmSync(dir, { recursive: true, force: true }); }
  res.json({ success: true });
});

// the size limit is set before the body is read, from the caller's plan
const busy = new Map(); // subscriber id -> direct uploads running
function receiveFile(req, res, next) {
  const s = req.subscriber;
  if (s) {
    if ((busy.get(s.id) || 0) >= 3) return res.status(429).json({ success: false, error: 'Too many uploads at once' });
    busy.set(s.id, (busy.get(s.id) || 0) + 1);
    res.once('close', () => busy.set(s.id, busy.get(s.id) - 1));
  }
  const limit = s ? Math.min(MAX_UPLOAD_BYTES, s.max_file_bytes, s.quota_bytes - s.used_bytes) : MAX_UPLOAD_BYTES;
  multer({ dest: os.tmpdir(), limits: { fileSize: limit + 1, files: 1, fields: 5 } }).single('file')(req, res, (e) => {
    if (e?.code === 'LIMIT_FILE_SIZE' && s) return sendError(res, paymentRequired('File is larger than your plan or remaining quota allows'));
    next(e);
  });
}
app.post('/api/qaisypro', requireApiKey, receiveFile, async (req, res) => {
  const file = req.file;
  try {
    const missing = configured();
    if (missing.length) return res.status(503).json({ success: false, error: `Missing env vars: ${missing.join(', ')}` });
    if (!file) return res.status(400).json({ success: false, error: 'No file' });
    const name = safeName(file.originalname) || 'file';
    if (!allowed(name)) throw new UserError(415, 'File type not allowed');
    if (req.subscriber) assertFeatures(req.subscriber, name);
    const stamp = Date.now();
    let uploaded = [name];
    if (name.toLowerCase().endsWith('.zip')) uploaded = await publishZip(fromFile(file.path), stamp, req.subscriber);
    else await uploadFile(stamp, name, fromFile(file.path), req.subscriber);
    const urls = uploaded.map((n) => linkFor(stamp, n));
    // lets an API client warn its owner before the space runs out
    const usage = req.subscriber ? { usage: usageOf(await findById(req.subscriber.id)) } : {};
    res.json({ success: true, system: 'Qaisypro', mode: 'TITAN', team: 'CROSS-TEAM-ONE', uploaded, urls, ...usage });
  } catch (e) {
    sendError(res, e);
  } finally {
    if (file) fs.unlink(file.path, () => {});
  }
});

// --- subscriptions ---
const api = (handler) => async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try { await handler(req, res); } catch (e) { sendError(res, e); }
};

const signups = new Map(); // ip -> { count, until }
const SIGNUPS_PER_DAY = 5;
// counts every new account, whether it comes from the free plan or a payment
function takeSignup(req) {
  const ip = req.get('x-real-ip') || req.socket.remoteAddress, now = Date.now();
  let tries = signups.get(ip);
  if (!tries || tries.until < now) signups.set(ip, (tries = { count: 0, until: now + 24 * HOUR }));
  if (tries.count >= SIGNUPS_PER_DAY) throw new UserError(429, 'Too many new accounts from this address, try again tomorrow');
  tries.count++;
}
app.post('/api/saas/register-free', api(async (req, res) => {
  takeSignup(req);
  res.status(201).json({ success: true, ...await registerFree(req.body?.email) });
}));

app.get('/api/saas/me', api(async (req, res) => {
  const subscriber = await subscriberOf(req);
  res.json({ success: true, ...describe(subscriber), upgrade: UPGRADE_URL });
}));

app.post('/api/admin/subscribers', (req, res, next) => (hasSession(req) ? next() : res.status(401).json({ success: false, error: 'Unauthorized' })),
  api(async (req, res) => res.json({ success: true, ...await activate(req.body || {}) })));

paymentRoutes(app, { api, takeSignup });
gdnaRoutes(app, { api, takeSignup });
fileRoutes(app, { api, s3, Bucket, cdnUrl: CDN_URL });

// the admin's studio; "/" is the public page (public/guest.js)
app.get('/admin-login', (_req, res) => res.sendFile('index.html', { root: 'public' }));

for (const page of ['pricing', 'account', 'admin-subscribers']) {
  app.get(`/${page}`, (_req, res) => res.sendFile(`${page}.html`, { root: 'public' }));
}

// addresses people try for "the dashboard"
app.get('/dashboard', (_req, res) => res.redirect('/account'));
app.get('/admin', (_req, res) => res.redirect('/admin-subscribers'));

// A browser ignores "download" on a link to another origin, so published files are passed
// through here. Only objects under our own public folder can be asked for.
app.get('/api/file-download', async (req, res) => {
  try {
    const url = new URL(String(req.query.url || ''));
    if (!CDN_URL || !url.href.startsWith(new URL(`${CDN_URL}/qaisypro/`).href)) return res.sendStatus(404);
    const file = await fetch(url, { redirect: 'error' });
    if (!file.ok) return res.sendStatus(404);
    const name = decodeURIComponent(url.pathname.split('/').pop()).replace(/^\d+-/, '');
    res.attachment(name);
    if (file.headers.has('content-length')) res.setHeader('Content-Length', file.headers.get('content-length'));
    await pipeline(Readable.fromWeb(file.body), res);
  } catch (e) {
    console.error('download', e.message);
    if (res.headersSent) res.destroy(); else res.sendStatus(502);
  }
});

app.get('/download/:fileName', async (req, res) => {
  const fileName = safeName(req.params.fileName);
  res.json({ ok: true, download: `${CDN_URL}/qaisypro/${encodeURIComponent(fileName)}`, team: 'CROSS-TEAM-ONE' });
});

app.get('/preview/:fileName', async (req, res) => {
  const name = encodeURIComponent(safeName(req.params.fileName));
  res.json({
    ok: true,
    thumbnail: `${CDN_URL}/thumbs/${name}.jpg`,
    preview: `${CDN_URL}/preview/${name}`,
  });
});

app.get('/nodes', (req, res) => {
  res.json({ ok: true, nodes: PARTNER_NODES, mode: 'WIN-WIN - CROSS-TEAM-ONE' });
});

// never let Express print a stack trace or a server path
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) return res.status(413).json({ success: false, error: 'File too large' });
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ success: false, error: status === 500 ? 'Server error' : 'Bad request' });
});

const server = app.listen(process.env.PORT || 8080, '0.0.0.0', () => console.log('QaisyPro TITAN Ready'));
// Node cuts a request after 5 minutes by default; one chunk on a slow line can take longer (Railway's limit is 15)
server.requestTimeout = 15 * 60 * 1000;
