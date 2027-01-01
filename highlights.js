// Auto-Highlights: finds the sudden loud moments (a crowd roar, the referee's whistle)
// in a video's sound and turns each into the window of the video around it.
import { spawn } from 'child_process';

const STEP = 0.5; // seconds per loudness reading
export const BEFORE = 12, AFTER = 5, MAX_HIGHLIGHTS = 3;
const JUMP_DB = 6; // louder than the 20 seconds before it by at least this
const LOUD_DB = 3; // and louder than the video usually is by at least this

// RMS level (dB) of every half second, read by ffmpeg's astats; the picture is not decoded
export function loudness(input, cut, cwd) {
  const filter = 'aresample=8000,aformat=channel_layouts=mono,asetnsamples=4000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-';
  const args = ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe,concat', ...cut, '-i', input, '-map', '0:a:0', '-af', filter, '-f', 'null', '-'];
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    ff.stdout.on('data', (d) => { out += d; });
    ff.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}: ${err}`));
      // silence is reported as -inf
      resolve(Array.from(out.matchAll(/RMS_level=(\S+)/g), (m) => Math.max(-90, Number(m[1]) || -90)));
    });
  });
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];

/** Seconds at which the strongest jumps begin, in order; windows around them do not overlap. */
export function findPeaks(levels) {
  if (!levels.length) return [];
  const usual = median(levels);
  // one second of sound, so that a single click does not count as a moment
  const level = levels.map((v, i) => (v + (levels[i + 1] ?? v)) / 2);
  // compared only with what came before it
  const jump = level.map((v, i) => (i < 4 ? 0 : v - median(levels.slice(Math.max(0, i - 40), i))));
  const candidates = level.map((v, i) => i)
    .filter((i) => jump[i] >= JUMP_DB && level[i] >= usual + LOUD_DB)
    .sort((a, b) => (jump[b] + level[b]) - (jump[a] + level[a]));
  const apart = (BEFORE + AFTER) / STEP;
  const picked = [];
  for (let i of candidates) {
    // back to where the roar starts, five seconds at most
    for (let n = 0; n < 5 / STEP && jump[i - 1] >= JUMP_DB && level[i - 1] >= usual + LOUD_DB; n++) i--;
    if (picked.every((p) => Math.abs(p - i) >= apart)) picked.push(i);
    if (picked.length === MAX_HIGHLIGHTS) break;
  }
  return picked.sort((a, b) => a - b).map((i) => i * STEP);
}

/** The 17 seconds around a peak, kept inside [from, to]. */
export const windowAround = (peak, from, to) => ({ start: Math.max(from, peak - BEFORE), end: Math.min(to, peak + AFTER) });
