// Upload engine for the gdnaarena.app studio (TITAN runs in a hidden ?embed=1 frame).
// The studio sends the file, TITAN uploads it in 2 MB chunks and reports back.
(() => {
  if (window.parent === window || !embedded) return;
  const ORIGINS = ['https://gdnaarena.app', 'https://www.gdnaarena.app', 'https://titan.gdnaarena.app', 'https://zenith-royal.net', 'https://www.zenith-royal.net'];
  let request = null; // { id, jobId, origin }
  const send = (origin, type, data) => window.parent.postMessage({ type, ...data }, origin);

  const inner = QU.onchange;
  QU.onchange = (j) => {
    inner(j);
    if (!request || j.id !== request.jobId || j.removed) return;
    const { id, origin } = request;
    if (j.status === 'done') {
      request = null;
      send(origin, 'TITAN_UPLOAD_COMPLETE', { requestId: id, uploadId: j.id, fileName: j.name, urls: j.result.urls });
    } else if (j.status === 'error' || j.status === 'nofile') {
      send(origin, 'TITAN_ERROR', { requestId: id, error: j.error || j.status });
    } else {
      send(origin, 'TITAN_PROGRESS', { requestId: id, percent: QU.percent(j), status: j.status });
    }
  };

  async function begin({ requestId, file, quality: wanted, edits, permit }, origin) {
    if (!(file instanceof File) || !QUALITIES.includes(wanted)) throw new Error('Bad request');
    const same = (j) => sameFile(j, file) && j.quality === wanted && JSON.stringify(j.edits || null) === JSON.stringify(edits || null);
    let j = [...jobs.values()].find(same);
    if (j) {
      await QU.saveFile(j.id, file);
      jobs.set(j.id, await QU.set(j.id, (x) => { x.permit = permit; }) || j);
      request = { id: requestId, jobId: j.id, origin };
      if (!isRunning(j)) await resumeJob(j.id);
      return;
    }
    j = await QU.create(file, labels(), wanted, edits);
    j = await QU.set(j.id, (x) => { x.permit = permit; }) || j;
    request = { id: requestId, jobId: j.id, origin };
    focusId = j.id; jobs.set(j.id, j); backup(j);
    await start(j);
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || !ORIGINS.includes(e.origin)) return;
    if (e.data?.type === 'TITAN_PING') send(e.origin, 'TITAN_READY', { protocol: 2 });
    if (e.data?.type === 'TITAN_PERMIT' && request?.id === e.data.requestId) {
      QU.set(request.jobId, (x) => { x.permit = e.data.permit; });
    }
    if (e.data?.type === 'TITAN_UPLOAD') {
      begin(e.data, e.origin).catch((err) => send(e.origin, 'TITAN_ERROR', { requestId: e.data.requestId, error: err.message }));
    }
  });

  // also say ready without waiting for a ping, only when the browser tells us who the parent is
  let parent = location.ancestorOrigins?.[0];
  if (!parent) { try { parent = new URL(document.referrer).origin; } catch {} }
  if (ORIGINS.includes(parent)) send(parent, 'TITAN_READY', { protocol: 2 });
})();
