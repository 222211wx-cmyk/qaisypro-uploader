// Upload cards: speed, percentage, chunk X/Y, time left, pause/resume, background.
// Uses the helpers from index.html ($, el, t, say, store, projects, linkRow, arena, setProgress).
const jobs = new Map(); // unfinished uploads by id
const live = new Set(); // uploads running now (here, in the service worker or in a Background Fetch)
const cutHere = new Set(); // started in this visit: retried by the page when the connection returns
let focusId = null, repickId = null;
const BACKUP = 'qaisy-upload:';
// the admin's jobs have no owner; a subscriber's are handled only while signed in as that subscriber
const ours = (j) => !j.owner || j.owner === QU.owner;

const labels = () => ({ running: t().upNotify, done: t().upNotifyDone, stopped: t().upNotifyStopped });
const fill = (text, j) => text.replace('{name}', j.name).replace('{p}', QU.percent(j));
const isRunning = (j) => live.has(j.id) && ['uploading', 'processing', 'bgfetch'].includes(j.status);
const sameFile = (j, f) => j.name === f.name && j.size === f.size && (!j.modified || j.modified === f.lastModified);
const swReady = () => (navigator.serviceWorker ? Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 3000))]) : Promise.resolve());

// second copy of the progress in localStorage, in case IndexedDB is cleared
function backup(j) {
  store.set(BACKUP + j.id, JSON.stringify({ uploadId: j.id, fileName: j.name, size: j.size, chunkIndex: j.done.length, total: j.total, chunk: j.chunk, modified: j.modified,
    type: j.type, quality: j.quality, edits: j.edits, sig: j.sig, owner: j.owner }));
}
const dropBackup = (id) => { try { localStorage.removeItem(BACKUP + id); } catch {} };

// When TITAN runs inside the gdnaarena.app publish form, hand it the video links.
// The fixed target origin means no other embedding page can read them.
function notifyParentPlatform(j) {
  if (window.parent === window) return;
  const urls = j.result.urls.filter((u) => /\.(mp4|mov|webm|m4v)$/i.test(u));
  if (!urls.length) return;
  window.parent.postMessage({ type: 'TITAN_UPLOAD_COMPLETE', uploadId: j.id, fileName: j.name, urls }, 'https://gdnaarena.app');
}

function finished(j) {
  const urls = j.result.urls; // already encoded by the server
  if (!projects().some((p) => p.urls[0] === urls[0])) {
    store.set('qaisypro-projects', JSON.stringify([{ name: j.name, urls, date: new Date().toISOString() }, ...projects()].slice(0, 100)));
  }
  if (current && sameFile(j, current) && (j.sig || '') === editor.signature(current)) currentUrls = urls;
  if (embedded) showResult(urls.map(linkRow));
  else showFinal(j.name, urls);
  say(() => (j.result.qualityFailed ? t().qFailed + ' ' : '') + t().uploaded + j.result.uploaded.join(', '));
  setProgress(100); arena('done');
  if (embedded) $('resultBox').scrollIntoView({ block: 'center' });
  else window.scrollTo({ top: 0 });
  notifyParentPlatform(j);
}

QU.onchange = (j) => {
  if (!ours(j)) return;
  if (j.status === 'done') {
    if (!jobs.has(j.id)) return;
    jobs.delete(j.id); live.delete(j.id); dropBackup(j.id);
    finished(j); QU.remove(j.id); renderJobs();
    return;
  }
  if (j.removed) return;
  const before = jobs.get(j.id);
  jobs.set(j.id, j); backup(j);
  // a change coming from the service worker means it is working on it
  if (before && j.status === 'uploading' && j.done.length > before.done.length) live.add(j.id);
  if (['paused', 'waiting', 'error', 'nofile'].includes(j.status)) live.delete(j.id);
  renderJobs();
};

function duration(seconds) {
  const s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), pad = (n) => String(n).padStart(2, '0');
  return (h ? h + ':' : '') + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60);
}

function renderJobs() {
  const box = $('jobs');
  document.body.classList.toggle('sending', [...jobs.values()].some(isRunning));
  for (const node of [...box.children]) if (!jobs.has(node.dataset.id)) node.remove();
  for (const j of [...jobs.values()].sort((a, b) => b.created - a.created)) {
    let card = box.querySelector(`[data-id="${j.id}"]`);
    if (!card) {
      card = el('div'); card.className = 'job'; card.dataset.id = j.id;
      card.innerHTML = '<p class="job-title" dir="auto"></p><div class="job-bar"><div></div></div><p class="job-stats" dir="auto"></p>' +
        '<div class="job-actions"><button type="button" class="job-main"></button><button type="button" class="job-bg"></button><button type="button" class="job-x">✕</button></div>';
      card.querySelector('.job-main').onclick = () => (isRunning(jobs.get(j.id)) ? pauseJob(j.id) : resumeJob(j.id));
      card.querySelector('.job-bg').onclick = () => backgroundJob(j.id);
      card.querySelector('.job-x').onclick = () => cancelJob(j.id);
      box.append(card);
    }
    const on = isRunning(j), p = QU.percent(j);
    const found = !on && j.status !== 'paused';
    card.querySelector('.job-title').textContent = found ? fill(t().upFound, j) : `${j.name} - ${p}%`;
    card.querySelector('.job-bar div').style.width = p + '%';
    const stats = [`${p}%`, `${t().upChunk} ${Math.min(j.total, j.done.length + (on ? 1 : 0))}/${j.total}`];
    if (on && j.status === 'uploading' && j.speed) {
      stats.push(`${Math.round(j.speed / 1024)} Ko/s`, `${t().upLeft} ${duration((j.size - QU.bytes(j) - (j.sent || 0)) / j.speed)}`);
    }
    const note = j.status === 'processing' ? t().processing
      : j.status === 'paused' ? t().upPaused
      : j.status === 'waiting' ? t().upWaiting
      : j.status === 'nofile' ? t().upRepick
      : j.status === 'error' ? t().errorPrefix + j.error
      : on && j.bg ? t().upBgOn : '';
    card.querySelector('.job-stats').textContent = stats.join(' · ') + (note ? '\n' + note : '');
    const main = card.querySelector('.job-main');
    main.textContent = on ? t().upPause : found ? t().upResumeBtn : t().upPlay;
    const bg = card.querySelector('.job-bg');
    bg.textContent = (j.bg && on ? '✓ ' : '') + t().upBg;
    bg.hidden = Boolean(j.owner); // the service worker has no subscriber key
    bg.disabled = j.status === 'processing' || (j.bg && on);
    card.querySelector('.job-x').setAttribute('aria-label', t().upCancel);
  }
  syncArena();
}

// the main progress bar never drops to 0% while an upload is unfinished
function syncArena() {
  const j = jobs.get(focusId) || [...jobs.values()].sort((a, b) => b.created - a.created)[0];
  if (!j) return;
  setProgress(QU.percent(j));
  arena(isRunning(j) ? (j.status === 'processing' ? 'processing' : 'uploading') : j.status === 'error' ? 'error' : 'upPaused');
}

async function start(j) {
  live.add(j.id); cutHere.add(j.id); renderJobs();
  await QU.run(j.id);
}

async function upload() {
  if (!needFile()) return;
  closePanels();
  const f = current;
  askNotifications();
  // wait for the copy started at pick time (or try it again if it failed)
  if (!(await hold(f)) || current !== f) return;
  const sig = editor.signature(f);
  // 1080p is part of the paid plans
  const wanted = window.titanPlan === 'starter' && quality === '1080p' ? '720p' : quality;
  const old = [...jobs.values()].find((j) => sameFile(j, f) && (j.sig || '') === sig && (j.quality || 'original') === wanted);
  if (old) { await QU.saveFile(old.id, f); focusId = old.id; return isRunning(old) ? null : resumeJob(old.id); }
  if (upload.creating) return;
  upload.creating = true;
  let j;
  try {
    if (sig) say(() => t().ed_preparing);
    const edits = await editor.edits(f);
    j = await QU.create(f, labels(), wanted, edits, QU.owner);
    if (sig) j = await QU.set(j.id, (x) => { x.sig = sig; }) || j;
  } catch (e) { say(() => t().errorPrefix + e.message); return; } finally { upload.creating = false; }
  navigator.storage?.persist?.();
  focusId = j.id; jobs.set(j.id, j); backup(j);
  showResult(); say(() => t().sending + f.name);
  await start(j);
}

function askNotifications() {
  if (window.Notification && Notification.permission === 'default') Notification.requestPermission();
}

async function pauseJob(id) {
  live.delete(id);
  const j = await QU.set(id, (x) => { x.status = 'paused'; x.speed = 0; });
  QU.stopEverywhere(id);
  if (j?.bfId) { try { await (await (await swReady())?.backgroundFetch?.get(j.bfId))?.abort(); } catch {} }
}

async function resumeJob(id) {
  focusId = id;
  if (!(await QU.file(id))) {
    const server = await QU.serverStatus(id).catch(() => null);
    // nothing left to send (only publishing) needs no file; otherwise ask for the same file again
    if (!server || (!server.done && !server.processing && server.uploaded.length < jobs.get(id).total)) {
      repickId = id; say(() => t().upRepick); pickFile(); return;
    }
  }
  const j = await QU.set(id, (x) => { x.status = 'uploading'; x.labels = labels(); });
  if (j.bg) return backgroundJob(id);
  await start(j);
}

// Keep going outside the page: Background Fetch if the browser has it, else the service worker.
async function backgroundJob(id) {
  focusId = id;
  askNotifications(); // never wait for the answer: the upload moves to the background either way
  const reg = await swReady();
  let j = await QU.set(id, (x) => { x.bg = true; x.labels = labels(); if (x.status !== 'processing') x.status = 'uploading'; });
  // without Background Fetch the page uploads itself; IndexedDB resumes it later
  if (!reg?.active || !reg.backgroundFetch) {
    say(() => t().upNoBg);
    return start(await QU.set(id, (x) => { x.bg = false; }));
  }
  live.add(id); cutHere.add(id);
  QU.stop(id);
  if (await backgroundFetch(reg, j)) return renderJobs();
  try { await reg.sync?.register('qaisy-upload'); } catch {}
  reg.active.postMessage({ type: 'run', id });
  renderJobs();
}

async function backgroundFetch(reg, j) {
  if (!reg.backgroundFetch) return false;
  try {
    const server = await QU.serverStatus(j.id), f = await QU.file(j.id);
    const have = new Set(server.uploaded);
    const missing = Array.from({ length: j.total }, (_, i) => i).filter((i) => !have.has(i));
    if (server.done || !f || !missing.length) return false;
    const requests = [];
    for (const i of missing) requests.push(new Request(`/api/upload/chunk?i=${i}`, { method: 'POST', headers: await QU.chunkHeaders(j, f, i), body: QU.chunkForm(j, f, i) }));
    const bfId = `qaisy:${j.id}:${Date.now()}`;
    await QU.set(j.id, (x) => { x.status = 'bgfetch'; x.bfId = bfId; x.done = server.uploaded; });
    await reg.backgroundFetch.fetch(bfId, requests, { title: t().upNotify.replace(' - {p}%', '') });
    return true;
  } catch (e) {
    console.warn('Background Fetch unavailable', e);
    await QU.set(j.id, (x) => { x.status = 'uploading'; });
    return false;
  }
}

async function cancelJob(id) {
  if (!confirm(t().upConfirmCancel)) return;
  const owner = jobs.get(id)?.owner;
  await pauseJob(id);
  // gives a subscriber back the room the half-sent file holds
  if (owner) fetch('/api/upload/cancel', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + QU.token }, body: JSON.stringify({ uploadId: id }) }).catch(() => {});
  jobs.delete(id); dropBackup(id);
  await QU.remove(id);
  renderJobs();
  if (!jobs.size) { setProgress(0); say(''); arena('ready'); }
}

// same file picked again after the browser dropped the saved copy
async function reattach(f) {
  const id = repickId; repickId = null;
  const j = jobs.get(id);
  if (!j) return false;
  // phones often give a re-picked file a new date, so name and size decide here
  if (j.name !== f.name || j.size !== f.size) { say(() => t().upWrongFile); return true; }
  await QU.saveFile(id, f);
  await resumeJob(id);
  return true;
}

// retry after a cut, revive a service worker the browser stopped, follow a Background Fetch
let watching = false;
async function watch() {
  if (watching) return;
  watching = true;
  try {
    for (const id of [...live]) {
      const j = await QU.get(id);
      if (!j) continue;
      if (j.status === 'bgfetch') {
        const bf = await (await swReady())?.backgroundFetch?.get(j.bfId);
        const server = await QU.serverStatus(id).catch(() => null);
        if (server) await QU.set(id, (x) => { if (x.status === 'bgfetch') x.done = server.uploaded; });
        if (!bf) { await QU.set(id, (x) => { if (x.status === 'bgfetch') x.status = 'uploading'; }); QU.run(id); }
      } else if (j.status === 'done') QU.onchange(j);
      else if ((j.status === 'uploading' || j.status === 'processing') && !(await QU.locked(id))) QU.run(id);
    }
  } finally { watching = false; }
}

// connection is back: continue what was cut while this page was open
async function retryWaiting() {
  if (!navigator.onLine) return;
  for (const j of await QU.all()) {
    if (!ours(j) || j.status !== 'waiting' || !cutHere.has(j.id)) continue;
    await QU.set(j.id, (x) => { x.status = 'uploading'; });
    live.add(j.id); QU.run(j.id);
  }
}
setInterval(() => { watch(); retryWaiting(); }, 3000);
window.addEventListener('online', retryWaiting);

// closing the tab must not be mistaken for a network error
window.addEventListener('pagehide', () => { QU.closing = true; });
window.addEventListener('pageshow', () => { QU.closing = false; });
document.addEventListener('visibilitychange', () => {
  for (const j of jobs.values()) if (isRunning(j)) QU.notify(j);
});

// on open: offer to resume whatever was left unfinished
async function restore() {
  const saved = (await QU.all()).filter((j) => ours(j) && !jobs.has(j.id));
  for (const key of Object.keys(localStorage).filter((k) => k.startsWith(BACKUP))) {
    const b = JSON.parse(store.get(key) || 'null');
    if (!b || !ours(b) || jobs.has(b.uploadId) || saved.some((j) => j.id === b.uploadId)) continue;
    // an older copy without the settings could publish what the user had cut out: start that one again
    if (!b.quality) { dropBackup(b.uploadId); continue; }
    saved.push({ id: b.uploadId, name: b.fileName, size: b.size, total: b.total, chunk: b.chunk, modified: b.modified, type: b.type, quality: b.quality, edits: b.edits, sig: b.sig, ...(b.owner ? { owner: b.owner } : {}), done: Array.from({ length: b.chunkIndex }, (_, i) => i), status: 'interrupted', bg: false, speed: 0, created: 0, labels: labels(), restored: true });
  }
  const reg = await swReady();
  for (let j of saved) {
    if (j.restored) { // IndexedDB lost this one: recreate the record
      delete j.restored;
      await new Promise((resolve) => {
        const r = indexedDB.open('qaisypro-uploads', 1);
        r.onsuccess = () => { const tr = r.result.transaction('jobs', 'readwrite'); tr.objectStore('jobs').put(j); tr.oncomplete = resolve; };
      });
    }
    if (j.status === 'done') { jobs.set(j.id, j); QU.onchange(j); continue; }
    const running = (j.status === 'bgfetch' && await reg?.backgroundFetch?.get(j.bfId)) || await QU.locked(j.id);
    if (running) live.add(j.id);
    jobs.set(j.id, j);
    // the server knows the real count (a background upload may have moved on)
    const server = await QU.serverStatus(j.id).catch(() => null);
    if (server?.done) { await QU.set(j.id, (x) => { x.status = 'done'; x.result = server.done; }); continue; }
    j = await QU.set(j.id, (x) => {
      if (server) x.done = server.uploaded.filter((i) => i < x.total);
      if (!running && !['paused', 'waiting', 'error', 'nofile'].includes(x.status)) { x.status = 'interrupted'; x.speed = 0; }
    }) || j;
  }
  renderJobs();
}

if (navigator.serviceWorker) navigator.serviceWorker.register('/service-worker.js').catch((e) => console.warn(e));
restore();
