// Admin password gate, only at /admin-login: "/" is public (guest.js) and the studio
// frame (?embed=1) uses its own upload permit. The server enforces access; this is only the form.
(() => {
  if (location.pathname.replace(/\/$/, '') !== '/admin-login') return;
  document.getElementById('adminLink').hidden = false;
  let gate = null;
  function show() {
    if (gate) return;
    gate = document.createElement('form');
    gate.id = 'adminGate';
    gate.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;background:#0b0b0f;color:#fbbf24;font:16px system-ui,sans-serif';
    gate.innerHTML = '<strong>QaisyPro • TITAN</strong>'
      + '<div dir="ltr" style="position:relative;width:100%;max-width:280px">'
      + '<input type="password" name="password" required autocomplete="current-password" autocapitalize="off" spellcheck="false" placeholder="Admin password" aria-label="Admin password" style="width:100%;box-sizing:border-box;padding:12px 48px 12px 12px;border-radius:8px;border:1px solid #444;background:#16161d;color:#fff">'
      + '<button type="button" id="eye" aria-label="Show password" aria-pressed="false" title="Show password" style="position:absolute;top:0;bottom:0;right:0;width:44px;border:0;background:transparent;color:#fff;cursor:pointer;font-size:18px">👁</button></div>'
      + '<button style="width:100%;max-width:280px;padding:12px;border-radius:8px;border:0;background:#fbbf24;color:#000;font-weight:700">Log in</button><p role="alert" style="margin:0;color:#f87171;min-height:1em"></p>';
    const eye = gate.querySelector('#eye');
    eye.onclick = () => {
      const reveal = gate.password.type === 'password';
      gate.password.type = reveal ? 'text' : 'password';
      eye.textContent = reveal ? '🙈' : '👁';
      eye.title = reveal ? 'Hide password' : 'Show password';
      eye.setAttribute('aria-label', eye.title);
      eye.setAttribute('aria-pressed', reveal);
    };
    gate.onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: gate.password.value }) }).catch(() => null);
      if (res?.ok) return location.reload(); // unfinished uploads are looked up again, now signed in
      const data = await res?.json().catch(() => null);
      gate.querySelector('p').textContent = data?.error || 'Network error';
    };
    document.body.append(gate);
  }
  const check = async () => {
    const res = await fetch('/api/admin/session', { cache: 'no-store' }).catch(() => null);
    if (res?.status === 401) show();
  };
  check();
  setInterval(check, 5 * 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
})();
