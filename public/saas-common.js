const $ = (id) => document.getElementById(id);
const size = (n) => (n >= 1024 ** 3 ? `${+(n / 1024 ** 3).toFixed(2)} GB` : `${+(n / 1024 ** 2).toFixed(1)} MB`);
async function api(url, options = {}) {
  const res = await fetch(url, { cache: 'no-store', ...options }).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok) throw Object.assign(new Error(data?.error || 'تعذر الاتصال، عاود المحاولة'), { status: res?.status });
  return data;
}
const fileName = (url) => { const last = url.split('/').pop().replace(/^\d+-/, ''); try { return decodeURIComponent(last); } catch { return last; } };
const post = (url, body) => api(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const copy = (button, text) => navigator.clipboard.writeText(text).then(() => {
  const label = button.textContent;
  button.textContent = 'تم النسخ';
  setTimeout(() => { button.textContent = label; }, 1500);
});
