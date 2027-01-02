// Resumable upload engine, shared by the page and service-worker.js.
// Progress and the file itself live in IndexedDB, so either side can continue an upload.
(() => {
  const CHUNK = 2 * 1024 * 1024; // the server's largest piece
  const SMALL = 512 * 1024; // new uploads: a slow phone line loses little and the bar keeps moving
  const chunkOf = (j) => j.chunk || CHUNK; // jobs saved before have no size of their own
  const CHUNK_TIMEOUT = 14 * 60 * 1000; // a slow phone line (3 KB/s) needs over 10 minutes for one chunk
  const inSW = typeof window === 'undefined';
  const MAX_FILE = 7680 * CHUNK; // same limits as server.js
  const TYPES = /\.(mp4|mov|webm|m4v|mp3|m4a|wav|jpe?g|png|webp|pdf|zip)$/i;
  const memory = new Map(); // files that did not fit in IndexedDB
  const running = new Map(); // id -> AbortController
  const channel = 'BroadcastChannel' in self ? new BroadcastChannel('qaisy-upload') : null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let dbPromise;

  const db = () => dbPromise || (dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open('qaisypro-uploads', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('jobs', { keyPath: 'id' }); r.result.createObjectStore('files'); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  }

  const get = (id) => tx('jobs', 'readonly', (s) => s.get(id));
  const all = () => tx('jobs', 'readonly', (s) => s.getAll());
  const file = async (id) => memory.get(id) || tx('files', 'readonly', (s) => s.get(id));

  // A phone hands the page a temporary reference to the picked file (gallery, Drive, WhatsApp) that can
  // stop being readable a moment later. Copy the bytes into the browser at once and upload the copy.
  const COPY_MAX = 500 * 1024 * 1024; // bigger files would exhaust a phone's memory: read in place
  const copies = new WeakMap();
  async function copy(f, onprogress) {
    const parts = [];
    for (let at = 0; at < f.size; at += CHUNK) {
      for (let attempt = 0; ; attempt++) {
        try { parts.push(new Blob([await f.slice(at, at + CHUNK).arrayBuffer()])); break; }
        catch { if (attempt >= 3) throw Object.assign(new Error('The phone did not let the browser read this file'), { unreadable: true }); await sleep(500 * 2 ** attempt); }
      }
      onprogress?.(Math.min(100, Math.round((at + CHUNK) / f.size * 100)));
    }
    return new File(parts, f.name, { type: f.type, lastModified: f.lastModified });
  }
  function keep(f, onprogress) {
    if (f.size > COPY_MAX) return Promise.resolve(f);
    let p = copies.get(f);
    if (!p) {
      p = copy(f, onprogress);
      copies.set(f, p);
      p.then((c) => copies.set(c, p), () => copies.delete(f)); // the copy is never copied again
    }
    return p;
  }

  async function saveFile(id, file) {
    const f = await keep(file);
    memory.set(id, f);
    try { await tx('files', 'readwrite', (s) => s.put(f, id)); return true; } catch { return false; }
  }
  async function remove(id) {
    memory.delete(id);
    await tx('files', 'readwrite', (s) => s.delete(id));
    await tx('jobs', 'readwrite', (s) => s.delete(id));
  }

  const total = (size) => Math.max(1, Math.ceil(size / CHUNK));
  const bytes = (j) => j.done.reduce((n, i) => n + Math.min(chunkOf(j), j.size - i * chunkOf(j)), 0);
  const percent = (j) => (j.status === 'done' ? 100 : j.size ? Math.min(99, Math.floor((bytes(j) + (j.sent || 0)) / j.size * 100)) : 0);

  const registration = async () => (inSW ? self.registration : navigator.serviceWorker?.getRegistration());

  // one persistent notification per upload, rewritten as the percentage moves
  const shown = new Map();
  async function notify(j) {
    try {
      if (!self.Notification || Notification.permission !== 'granted' || j.status === 'bgfetch') return;
      const reg = await registration();
      if (!reg) return;
      const tag = 'qaisy-' + j.id;
      const away = inSW || j.bg || document.hidden;
      if (!away || j.status === 'paused') {
        shown.delete(j.id);
        (await reg.getNotifications({ tag })).forEach((n) => n.close());
        return;
      }
      const text = (j.status === 'done' ? j.labels.done : ['waiting', 'error', 'interrupted', 'nofile'].includes(j.status) ? j.labels.stopped : j.labels.running)
        .replace('{p}', percent(j));
      if (shown.get(j.id) === text) return;
      shown.set(j.id, text);
      await reg.showNotification(text, { tag, body: j.name, silent: true, renotify: false, requireInteraction: j.status !== 'done' });
    } catch {}
  }

  // owner and token are set by /account. Jobs with an owner are left alone everywhere else.
  const api = { CHUNK, closing: false, onchange: null, owner: null, token: null, visit: null };
  const mine = (j) => !j.owner || j.owner === api.owner;

  async function set(id, change) {
    let job;
    await tx('jobs', 'readwrite', (s) => {
      const r = s.get(id);
      r.onsuccess = () => { job = r.result; if (job) { change(job); s.put(job); } };
    });
    if (job) {
      api.onchange?.(job);
      channel?.postMessage({ type: 'job', job });
      notify(job);
    }
    return job;
  }

  if (channel) channel.onmessage = ({ data }) => {
    if (data.type === 'job') api.onchange?.(data.job);
    if (data.type === 'abort') running.get(data.id)?.abort();
  };

  async function create(f, labels, quality = 'original', edits = null, owner = null) {
    if (!TYPES.test(f.name)) throw new Error('File type not allowed');
    if (f.size > MAX_FILE) throw new Error('File too large (max 15,360 MB)');
    await keep(f); // an unreadable file must not leave a half-made job behind
    const chunk = Math.min(CHUNK, Math.max(SMALL, Math.ceil(f.size / 1000))); // at most 1000 pieces
    const job = {
      chunk, id: crypto.randomUUID(), name: f.name, size: f.size, type: f.type, modified: f.lastModified,
      total: Math.max(1, Math.ceil(f.size / chunk)), done: [], status: 'uploading', bg: false, speed: 0, created: Date.now(), labels, quality, edits, ...(owner ? { owner } : {}),
    };
    await tx('jobs', 'readwrite', (s) => s.put(job));
    await saveFile(job.id, f);
    return job;
  }

  // network trouble (offline, restart of the server) is retried; a server "error" is shown
  // fetch cannot report how much of a body has left the phone; XMLHttpRequest can (not in a service worker)
  const send = (url, { method, headers, body, signal }, onsent) => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    for (const [k, v] of Object.entries(headers || {})) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => onsent(e.loaded);
    x.onload = () => resolve({ status: x.status, ok: x.status >= 200 && x.status < 300, json: async () => JSON.parse(x.responseText) });
    x.onerror = x.onabort = () => reject(new Error('Network error'));
    if (signal?.aborted) return reject(new Error('Aborted'));
    signal?.addEventListener('abort', () => x.abort(), { once: true });
    x.send(body);
  });

  async function call(url, options, signal, timeout = 90000, onsent = null) {
    let res, data;
    const limit = AbortSignal.timeout ? AbortSignal.timeout(timeout) : null;
    try {
      const opts = { ...options, cache: 'no-store', signal: signal && limit && AbortSignal.any ? AbortSignal.any([signal, limit]) : signal || limit || undefined };
      res = onsent && self.XMLHttpRequest ? await send(url, opts, onsent) : await fetch(url, opts);
      data = await res.json().catch(() => null);
    } catch (e) {
      throw Object.assign(e, { network: true });
    }
    if (res.status === 409 && data) return { ...data, incomplete: true };
    // a damaged chunk (422) and a rate limit (429) are worth sending again
    if (!res.ok || !data) throw Object.assign(new Error(data?.error || 'HTTP ' + res.status), { network: !data?.error || res.status === 422 || res.status === 429 });
    return data;
  }

  // the studio's upload permit; read from the job each time because it is renewed during long uploads
  const auth = async (id) => {
    const j = await get(id), token = j?.owner ? api.token : j?.permit;
    return token ? { authorization: 'Bearer ' + token } : {};
  };
  // "uploaded" = the chunks the server really holds, at the right size
  async function serverStatus(id, signal) {
    const s = await call('/api/upload/status/' + encodeURIComponent(id), { headers: await auth(id) }, signal);
    const j = await get(id);
    s.uploaded = s.uploadedChunks.filter((i) => !j || s.chunkSizes[i] === Math.min(chunkOf(j), j.size - i * chunkOf(j)));
    return s;
  }

  async function chunkHeaders(j, f, i) {
    const headers = await auth(j.id);
    headers['x-upload-size'] = String(j.size); // lets a full server refuse before the file is sent
    if ((j.edits || (j.quality && j.quality !== 'original')) && /\.(mp4|mov|webm|m4v)$/i.test(j.name)) headers['x-upload-process'] = '1'; // needs more room
    if (crypto.subtle) {
      const hash = await crypto.subtle.digest('SHA-256', await f.slice(i * chunkOf(j), (i + 1) * chunkOf(j)).arrayBuffer());
      headers['x-chunk-sha256'] = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return headers;
  }

  function chunkForm(j, f, i) {
    const fd = new FormData();
    fd.append('uploadId', j.id);
    fd.append('index', i);
    fd.append('chunk', f.slice(i * chunkOf(j), (i + 1) * chunkOf(j)), 'chunk');
    return fd;
  }

  async function complete(id, result) {
    await set(id, (j) => { j.done = Array.from({ length: j.total }, (_, i) => i); j.status = 'done'; j.result = result; });
    memory.delete(id);
    await tx('files', 'readwrite', (s) => s.delete(id));
  }

  const active = (j) => j && (j.status === 'uploading' || j.status === 'processing');

  async function loop(id) {
    let j = await get(id);
    if (!active(j) || !mine(j)) return;
    const ac = new AbortController();
    running.set(id, ac);
    const { signal } = ac;
    try {
      for (let pass = 0; pass < 3; pass++) {
        const server = await serverStatus(id, signal);
        if (server.done) return await complete(id, server.done);
        // the server is the truth about which chunks exist
        j = await set(id, (x) => { x.done = server.uploaded.filter((i) => i < x.total); x.error = ''; x.sent = 0; });
        if (!active(j)) return;
        const have = new Set(j.done);
        const missing = Array.from({ length: j.total }, (_, i) => i).filter((i) => !have.has(i));
        if (missing.length) {
          const f = await file(id);
          if (!f) return await set(id, (x) => { x.status = 'nofile'; });
          await set(id, (x) => { if (active(x)) x.status = 'uploading'; });
          for (const i of missing) {
            if ((await get(id))?.status !== 'uploading') return;
            const started = Date.now();
            const size = Math.min(chunkOf(j), j.size - i * chunkOf(j));
            let shownAt = 0, showing = null;
            const onsent = (loaded) => {
              if (Date.now() - shownAt < 1000) return;
              shownAt = Date.now();
              showing = set(id, (x) => { if (x.status === 'uploading' && !x.done.includes(i)) x.sent = Math.min(loaded, size); });
            };
            for (let attempt = 0; ; attempt++) {
              try { await call('/api/upload/chunk', { method: 'POST', headers: await chunkHeaders(j, f, i), body: chunkForm(j, f, i) }, signal, CHUNK_TIMEOUT, onsent); break; }
              catch (e) {
                await showing; await set(id, (x) => { x.sent = 0; });
                if (signal.aborted || !e.network || attempt >= 2) throw e;
                await sleep(1000 * 2 ** attempt);
              }
            }
            const rate = size / Math.max(0.05, (Date.now() - started) / 1000);
            await set(id, (x) => {
              if (!x.done.includes(i)) x.done.push(i);
              x.sent = 0;
              x.speed = x.speed ? x.speed * 0.7 + rate * 0.3 : rate;
            });
          }
        }
        for (;;) {
          if (!active(await get(id))) return;
          const r = await call('/api/upload/finish', {
            method: 'POST', headers: { 'content-type': 'application/json', ...await auth(id) },
            body: JSON.stringify({ uploadId: id, total: j.total, size: j.size, fileName: j.name, quality: j.quality, edits: j.edits, async: true, ...(api.visit ? { visit: api.visit } : {}) }),
          }, signal);
          if (r.incomplete) break; // send what the server is missing
          if (!r.processing) return await complete(id, r);
          await set(id, (x) => { if (active(x)) x.status = 'processing'; });
          await sleep(2000);
        }
      }
      throw new Error('Missing chunks');
    } catch (e) {
      if (signal.aborted || api.closing) return;
      await set(id, (x) => { if (active(x)) { x.status = e.network ? 'waiting' : 'error'; x.error = e.message; x.speed = 0; } });
      // Background Sync: the browser wakes the service worker when the connection is back
      if (e.network) { try { await (await registration())?.sync?.register('qaisy-upload'); } catch {} }
    } finally {
      if (running.get(id) === ac) running.delete(id);
    }
  }

  // a Web Lock keeps the page and the service worker from sending the same file twice
  function run(id, { wait = false } = {}) {
    if (!navigator.locks) return running.has(id) ? Promise.resolve() : loop(id);
    return navigator.locks.request('qaisy-up-' + id, wait ? {} : { ifAvailable: true }, (lock) => (lock ? loop(id) : 'busy'));
  }
  const locked = async (id) => (navigator.locks ? (await navigator.locks.query()).held.some((l) => l.name === 'qaisy-up-' + id) : running.has(id));

  Object.assign(api, {
    get, all, file, keep, saveFile, remove, create, set, run, locked, percent, bytes, total, notify, chunkForm, chunkHeaders, serverStatus,
    stop: (id) => running.get(id)?.abort(), // this context only
    stopEverywhere: (id) => { running.get(id)?.abort(); channel?.postMessage({ type: 'abort', id }); },
  });
  self.QU = api;
})();
