// The free key and the subscriber's side of the studio: "Get Key" opens a centred window,
// and a signed-in subscriber publishes right here. The admin's studio lives at /admin-login.
(() => {
  if (embedded) return;
  const admin = location.pathname.replace(/\/$/, '') === '/admin-login';
  const saved = () => { try { return sessionStorage.getItem('titan_key') || localStorage.getItem('titan_key'); } catch { return null; } };
  if (!admin && !saved()) fetch('/api/admin/session', { cache: 'no-store' }).then((r) => { if (r.ok) location.replace('/admin-login'); }).catch(() => {});

  const TEXT = {
    en: {
      signTitle: 'Your free key', signLead: '1,024 MB free, up to 500 MB per file. No card needed.', email: 'Your e-mail', create: 'Create my key', creating: 'Creating…',
      made: 'Key created and activated ✓', active: 'Your key is active on this device ✓', keyOnce: 'Copy it now and keep it safe.', signedIn: 'You are signed in. Manage your key from My Account.',
      copy: 'Copy key', copied: 'Key copied ✓', send: 'Publish my file now', choose: 'Choose a file', haveKey: 'I already have a key', exists: 'This e-mail already has an account. Sign in with your key.', invalid: 'Invalid e-mail.',
      tooBig: 'This file is larger than your plan allows.', full: 'Not enough space left in your plan.', zip: 'ZIP needs a paid plan.', close: 'Close',
    },
    fr: {
      signTitle: 'Votre clé gratuite', signLead: '1,024 MB gratuits, jusqu’à 500 MB par fichier. Sans carte.', email: 'Votre e-mail', create: 'Créer ma clé', creating: 'Création…',
      made: 'Clé créée et activée ✓', active: 'Votre clé est active sur cet appareil ✓', keyOnce: 'Copiez-la maintenant et gardez-la.', signedIn: 'Vous êtes connecté. Gérez votre clé depuis Mon compte.',
      copy: 'Copier la clé', copied: 'Clé copiée ✓', send: 'Publier mon fichier', choose: 'Choisir un fichier', haveKey: 'J’ai déjà une clé', exists: 'Cet e-mail a déjà un compte. Connectez-vous avec votre clé.', invalid: 'E-mail invalide.',
      tooBig: 'Ce fichier dépasse la limite de votre offre.', full: 'Espace insuffisant dans votre offre.', zip: 'Le ZIP nécessite une offre payante.', close: 'Fermer',
    },
    ar: {
      signTitle: 'مفتاحك المجاني', signLead: '1,024 MB مجاناً، حتى 500 MB للملف. دون بطاقة.', email: 'بريدك الإلكتروني', create: 'توليد المفتاح', creating: 'جاري التوليد…',
      made: 'تم توليد المفتاح وتفعيله ✓', active: 'مفتاحك مفعّل على هذا الجهاز ✓', keyOnce: 'انسخه الآن واحتفظ به.', signedIn: 'أنت مسجل الدخول. تدير مفتاحك من «حسابي».',
      copy: 'نسخ المفتاح', copied: 'تم نسخ المفتاح ✓', send: 'انشر ملفي الآن', choose: 'اختر ملفا', haveKey: 'لدي مفتاح', exists: 'هذا البريد له حساب. ادخل بمفتاحك.', invalid: 'البريد الإلكتروني غير صحيح.',
      tooBig: 'الملف أكبر من حد باقتك.', full: 'المساحة المتبقية في باقتك لا تكفي.', zip: 'ZIP للباقات المدفوعة.', close: 'إغلاق',
    },
  };
  TEXT.darija = TEXT.ar;
  const tr = () => TEXT[currentLang] || TEXT.en;
  const add = (parent, tag, props = {}) => parent.appendChild(Object.assign(document.createElement(tag), props));

  const css = add(document.head, 'style');
  css.textContent = `
    #join{position:fixed;inset:0;margin:auto;height:fit-content;max-height:92dvh;overflow:auto;width:min(440px,calc(100vw - 24px));background:#18181b;color:#f4f4f5;border:1px solid var(--gold);border-radius:18px;padding:22px;text-align:center}
    #join::backdrop{background:#000c}#join h2{margin:0 0 8px;color:var(--gold);font-size:19px}#join form{display:grid;gap:8px}#join a{color:var(--gold)}
    #join input{min-height:46px;border-radius:10px;border:1px solid var(--line);background:#09090b;color:#fff;padding:0 12px;font:16px system-ui,sans-serif}
    #join code{display:block;direction:ltr;padding:12px;background:#09090b;border:1px dashed var(--gold);border-radius:10px;word-break:break-all}
    #join .g-stack{display:grid;gap:8px;margin-top:10px}#join .g-msg{color:#f87171;min-height:1.2em;margin:4px 0}
    .g-btn{min-height:44px;padding:8px 18px;border-radius:12px;border:1px solid var(--line);background:#09090b;color:#f4f4f5;font-weight:bold;cursor:pointer}
    .g-btn.gold{background:var(--gold);border-color:var(--gold);color:#000}`;

  const dialog = add(document.body, 'dialog', { id: 'join' });
  let me = null, fresh = ''; // the account in use here, and a key made in this visit

  function signIn(key, account) {
    me = account;
    window.titanPlan = account.plan;
    const first = QU.owner !== account.email;
    QU.token = key; QU.owner = account.email;
    $('keyBtn').classList.add('on');
    if (first) restore(); // uploads this account left unfinished
  }
  async function loadAccount(key) {
    const res = await fetch('/api/saas/me', { cache: 'no-store', headers: { authorization: 'Bearer ' + key } }).catch(() => null);
    if (res?.ok) return signIn(key, await res.json());
    if (res?.status === 401) { me = null; QU.token = QU.owner = null; $('keyBtn').classList.remove('on'); try { localStorage.removeItem('titan_key'); sessionStorage.removeItem('titan_key'); } catch {} }
  }
  // the admin publishes with the session cookie, never with a subscriber key
  let ready = !admin && saved() ? loadAccount(saved()) : Promise.resolve();

  function open() {
    closePanels();
    const x = tr();
    dialog.replaceChildren();
    dialog.dir = document.documentElement.dir;
    const key = fresh || saved();
    add(dialog, 'h2', { textContent: key ? (fresh ? x.made : x.active) : x.signTitle });
    const body = add(dialog, 'div');
    if (key) showKey(body, key);
    else {
      add(body, 'p', { textContent: x.signLead });
      const form = add(body, 'form');
      const input = add(form, 'input', { type: 'email', required: true, autocomplete: 'email', placeholder: x.email, dir: 'ltr' });
      input.setAttribute('aria-label', x.email);
      const submit = add(form, 'button', { className: 'g-btn gold', textContent: x.create });
      const message = add(form, 'p', { className: 'g-msg' });
      message.setAttribute('role', 'alert');
      form.onsubmit = async (e) => {
        e.preventDefault();
        submit.disabled = true; message.textContent = ''; submit.textContent = x.creating;
        const res = await fetch('/api/saas/register-free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: input.value }) }).catch(() => null);
        const data = await res?.json().catch(() => null);
        submit.disabled = false; submit.textContent = x.create;
        if (!res?.ok) { message.textContent = res?.status === 409 ? x.exists : res?.status === 400 ? x.invalid : data?.error || t().serverError; toast(message.textContent, true); return; }
        fresh = data.api_key;
        try { sessionStorage.setItem('titan_key', fresh); localStorage.setItem('titan_key', fresh); } catch {}
        if (!admin) signIn(fresh, data.subscriber);
        open();
        toast(x.made);
      };
      add(body, 'a', { href: '/account', textContent: x.haveKey });
    }
    add(add(dialog, 'div', { className: 'g-stack' }), 'button', { type: 'button', className: 'g-btn', textContent: x.close, onclick: () => dialog.close() });
    if (!dialog.open) dialog.showModal();
  }

  function showKey(body, key) {
    const x = tr();
    // a GDNA sign-in holds a temporary session token, not a key worth copying
    if (key.startsWith('titan_live_s_')) { add(body, 'p', { textContent: x.signedIn }); add(body, 'a', { href: '/account', textContent: t().ui_account }); return; }
    add(body, 'p', { textContent: x.keyOnce });
    const code = add(body, 'code', { textContent: fresh ? key : `${key.slice(0, 15)}…${key.slice(-4)}` });
    const stack = add(body, 'div', { className: 'g-stack' });
    const copyKey = add(stack, 'button', { type: 'button', className: 'g-btn gold', id: 'copyKey', textContent: '📋 ' + x.copy });
    copyKey.onclick = async () => {
      try { await navigator.clipboard.writeText(key); copyKey.textContent = x.copied; toast(x.copied); }
      catch {
        code.textContent = key; getSelection().selectAllChildren(code);
        if (document.execCommand('copy')) { copyKey.textContent = x.copied; toast(x.copied); }
      }
    };
    if (admin) return;
    add(stack, 'button', { type: 'button', className: 'g-btn', textContent: current ? '🚀 ' + x.send : '📂 ' + x.choose, onclick: () => { dialog.close(); if (current) doPublish(); else pickFile(); } });
  }

  $('keyBtn').addEventListener('click', open);

  if (admin) return;
  const studioPublish = window.doPublish;
  window.doPublish = async () => {
    if (!needFile()) return;
    await ready;
    if (!me) return open();
    const x = tr(), f = current;
    // fresh numbers: other uploads may have used space since the page opened
    await loadAccount(QU.token);
    const refuse = f.size > me.max_file_bytes ? x.tooBig : me.remaining_bytes !== undefined && f.size > me.remaining_bytes ? x.full
      : me.plan === 'starter' && /\.zip$/i.test(f.name) ? x.zip : '';
    if (refuse) return say(() => refuse);
    studioPublish();
  };
})();
