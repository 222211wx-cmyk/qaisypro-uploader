// QaisyPro TITAN service worker: background upload, Background Sync, Background Fetch.
importScripts('/upload-core.js');

const CACHE = 'qaisypro-shell-v12';
const SHELL = ['/', '/index.html', '/i18n.js', '/editor.js', '/upload-core.js', '/ui.js', '/upload-ui.js', '/embed.js', '/admin.js', '/guest.js', '/admin-login'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// network first, so a deploy shows at once; the cache only lets the app open offline
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !SHELL.includes(url.pathname)) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || Response.error())));
});

// the page hands an upload over with [Upload in background]
self.addEventListener('message', (e) => {
  if (e.data?.type === 'run') e.waitUntil(QU.run(e.data.id, { wait: true }));
});

// Background Sync: retry pending chunks when the connection returns
self.addEventListener('sync', (e) => {
  if (e.tag !== 'qaisy-upload') return;
  e.waitUntil((async () => {
    let pending = false;
    for (const job of await QU.all()) {
      if (job.owner || (job.status !== 'waiting' && !(job.bg && job.status === 'uploading'))) continue;
      await QU.set(job.id, (j) => { j.status = 'uploading'; });
      await QU.run(job.id);
      if ((await QU.get(job.id))?.status === 'waiting') pending = true;
    }
    if (pending) throw new Error('retry later'); // the browser schedules another sync
  })());
});

// Background Fetch: the browser sends the chunks itself, even with the app closed
const owner = async (bf) => {
  const job = await QU.get(bf.id.split(':')[1]);
  return job && job.status === 'bgfetch' && job.bfId === bf.id ? job : null;
};
async function settle(bf) {
  const job = await owner(bf);
  if (!job) return;
  await QU.set(job.id, (j) => { j.status = 'uploading'; });
  await QU.run(job.id, { wait: true }); // sends anything that failed, then publishes
}
self.addEventListener('backgroundfetchsuccess', (e) => e.waitUntil(settle(e.registration)));
self.addEventListener('backgroundfetchfail', (e) => e.waitUntil(settle(e.registration)));
self.addEventListener('backgroundfetchabort', (e) => e.waitUntil((async () => {
  const job = await owner(e.registration);
  if (job) await QU.set(job.id, (j) => { j.status = 'paused'; });
})()));

const openApp = async () => {
  const [win] = await self.clients.matchAll({ type: 'window' });
  return win ? win.focus() : self.clients.openWindow('/');
};
self.addEventListener('backgroundfetchclick', (e) => e.waitUntil(openApp()));
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(openApp()); });
