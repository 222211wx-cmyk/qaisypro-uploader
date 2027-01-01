// The public side of "/": the studio itself is the free trial (pick, preview, edit - all in
// the browser), and publishing asks for a free key. The admin's studio lives at /admin-login.
(() => {
  if (embedded || location.pathname.replace(/\/$/, '') === '/admin-login') return;
  const saved = () => { try { return sessionStorage.getItem('titan_key') || localStorage.getItem('titan_key'); } catch { return null; } };
  const showHome = params.has('home'); // "/?home" shows the visitor page to anyone
  if (!showHome && saved()) return location.replace('/account');
  if (!showHome) fetch('/api/admin/session', { cache: 'no-store' }).then((r) => { if (r.ok) location.replace('/admin-login'); }).catch(() => {});

  const TEXT = {
    en: {
      headline: 'Upload big videos without starting over', lead: 'Try it here without an account: choose a file, preview it and edit it. Nothing leaves your device until you publish.',
      cta: 'Get 5 GB free', account: 'My account', plans: 'Plans', month: '30 days', forever: 'no expiry', storage: 'storage', perFile: 'per file', choose: 'Choose',
      f1: 'Uploads in small pieces', f1d: 'Only the piece that failed is sent again.', f2: 'Resumes by itself', f2d: 'If the connection drops, the upload continues where it stopped.', f3: 'Quick editing', f3d: 'Trim, format, text, speed and filters, applied when you publish.',
      signTitle: 'Your free key', signLead: '5 GB free, up to 500 MB per file. No card needed.', email: 'Your e-mail', create: 'Create my key', keyOnce: 'This is your key. Copy it now, it is not shown again.',
      copy: 'Copy key', copied: 'Copied', send: 'Upload my file now', open: 'Open my dashboard', haveKey: 'I already have a key', exists: 'This e-mail already has an account. Sign in with your key.', invalid: 'Invalid e-mail.',
      tooBig: 'The free plan takes up to 500 MB per file.', zip: 'ZIP needs a paid plan.', close: 'Close',
    },
    fr: {
      headline: 'Envoyez de grosses vidéos sans tout recommencer', lead: 'Essayez sans compte : choisissez un fichier, regardez-le et montez-le. Rien ne quitte votre appareil avant la publication.',
      cta: 'Obtenir 5 Go gratuits', account: 'Mon compte', plans: 'Offres', month: '30 jours', forever: 'sans expiration', storage: 'de stockage', perFile: 'par fichier', choose: 'Choisir',
      f1: 'Envoi par petits morceaux', f1d: 'Seul le morceau échoué est renvoyé.', f2: 'Reprise automatique', f2d: 'Si la connexion coupe, l’envoi reprend là où il s’est arrêté.', f3: 'Montage rapide', f3d: 'Découpe, format, texte, vitesse et filtres, appliqués à la publication.',
      signTitle: 'Votre clé gratuite', signLead: '5 Go gratuits, jusqu’à 500 Mo par fichier. Sans carte.', email: 'Votre e-mail', create: 'Créer ma clé', keyOnce: 'Voici votre clé. Copiez-la maintenant, elle ne sera plus affichée.',
      copy: 'Copier la clé', copied: 'Copiée', send: 'Envoyer mon fichier', open: 'Ouvrir mon espace', haveKey: 'J’ai déjà une clé', exists: 'Cet e-mail a déjà un compte. Connectez-vous avec votre clé.', invalid: 'E-mail invalide.',
      tooBig: 'L’offre gratuite accepte 500 Mo par fichier.', zip: 'Le ZIP nécessite une offre payante.', close: 'Fermer',
    },
    ar: {
      headline: 'ارفع الفيديوهات الكبيرة دون البدء من جديد', lead: 'جرّب هنا دون حساب: اختر ملفاً وعاينه وعدّله. لا يغادر أي شيء جهازك حتى تنشره.',
      cta: 'احصل على 5GB مجاناً', account: 'حسابي', plans: 'الباقات', month: '30 يوماً', forever: 'دون انتهاء', storage: 'تخزين', perFile: 'للملف', choose: 'اختر',
      f1: 'رفع على أجزاء صغيرة', f1d: 'لا يُعاد إلا الجزء الذي فشل.', f2: 'استئناف تلقائي', f2d: 'إذا انقطع الاتصال يكمل الرفع من حيث توقف.', f3: 'مونتاج سريع', f3d: 'قص ومقاس ونص وسرعة وفلاتر، تُطبق عند النشر.',
      signTitle: 'مفتاحك المجاني', signLead: '5GB مجاناً، حتى 500MB للملف. دون بطاقة.', email: 'بريدك الإلكتروني', create: 'إنشاء المفتاح', keyOnce: 'هذا مفتاحك. انسخه الآن، لن يظهر مرة أخرى.',
      copy: 'نسخ المفتاح', copied: 'تم النسخ', send: 'ارفع ملفي الآن', open: 'افتح لوحتي', haveKey: 'لدي مفتاح', exists: 'هذا البريد له حساب. ادخل بمفتاحك.', invalid: 'البريد الإلكتروني غير صحيح.',
      tooBig: 'الباقة المجانية تقبل حتى 500MB للملف.', zip: 'ZIP للباقات المدفوعة.', close: 'إغلاق',
    },
  };
  TEXT.darija = TEXT.ar;
  const tr = () => TEXT[currentLang] || TEXT.en;
  const GB = 1024 ** 3;
  const space = (bytes) => (bytes >= 1024 * GB ? `${bytes / (1024 * GB)} TB` : bytes >= GB ? `${+(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);
  const add = (parent, tag, props = {}) => parent.appendChild(Object.assign(document.createElement(tag), props));

  const css = add(document.head, 'style');
  css.textContent = `
    .hero{text-align:center;padding:6px 4px 12px}.hero h1{margin:0 0 4px;font-size:clamp(19px,3.4vw,30px);line-height:1.25}.hero p{margin:0 auto;max-width:560px;color:var(--muted)}
    .hero div{display:flex;justify-content:center;flex-wrap:wrap;gap:8px;margin-top:10px}
    .g-btn{min-height:40px;padding:8px 18px;border-radius:10px;border:1px solid var(--line);background:#18181b;color:#f4f4f5;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;font-weight:bold;cursor:pointer}
    .g-btn.gold{background:var(--gold);border-color:var(--gold);color:#000}
    .guest #stage{height:clamp(260px,calc(100dvh - 400px),520px)}
    .g-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-top:12px}
    .g-card{display:flex;flex-direction:column;gap:4px;padding:14px;border:1px solid var(--line);border-radius:14px;background:var(--card)}
    .g-card h3{margin:0;font-size:14px;color:var(--gold)}.g-card p{margin:0;color:var(--muted);font-size:13px}.g-card b{font-size:26px}.g-card .g-btn{margin-top:auto}
    .g-card.hot{border-color:var(--gold)}#plans{margin:24px 0 0;font-size:18px;text-align:center}
    #join{width:min(440px,calc(100vw - 24px));background:#18181b;color:#f4f4f5;border:1px solid var(--gold);border-radius:16px;padding:20px}
    #join::backdrop{background:#000b}#join h2{margin:0;color:var(--gold);font-size:18px}#join form{display:grid;gap:8px}
    #join input{min-height:44px;border-radius:10px;border:1px solid var(--line);background:#09090b;color:#fff;padding:0 12px;font:16px system-ui,sans-serif}
    #join code{display:block;direction:ltr;padding:10px;background:#09090b;border-radius:10px;word-break:break-all}
    #join .g-stack{display:grid;gap:8px;margin-top:10px}#join .g-msg{color:#f87171;min-height:1.2em;margin:4px 0}`;
  document.documentElement.classList.add('guest');

  const column = document.querySelector('main .column');
  const hero = column.insertBefore(Object.assign(document.createElement('section'), { className: 'hero' }), column.firstChild);
  const below = add(column, 'section');
  const dialog = add(document.body, 'dialog', { id: 'join' });
  let plans = [], key = '', email = '';

  function render() {
    const x = tr();
    hero.replaceChildren();
    add(hero, 'h1', { textContent: x.headline });
    add(hero, 'p', { textContent: x.lead });
    const buttons = add(hero, 'div');
    add(buttons, 'button', { type: 'button', className: 'g-btn gold', id: 'joinBtn', textContent: x.cta, onclick: join });
    add(buttons, 'a', { className: 'g-btn', href: '#plans', textContent: x.plans });
    add(buttons, 'a', { className: 'g-btn', href: '/account', textContent: x.account });

    below.replaceChildren();
    const features = add(below, 'div', { className: 'g-grid' });
    for (const n of [1, 2, 3]) {
      const card = add(features, 'div', { className: 'g-card' });
      add(card, 'h3', { textContent: x['f' + n] });
      add(card, 'p', { textContent: x[`f${n}d`] });
    }
    add(below, 'h2', { id: 'plans', textContent: x.plans });
    const grid = add(below, 'div', { className: 'g-grid' });
    for (const p of plans) {
      const card = add(grid, 'div', { className: 'g-card' + (p.id === 'pro' ? ' hot' : '') });
      add(card, 'h3', { textContent: p.name });
      add(card, 'b', { textContent: `${p.price} €`, dir: 'ltr' });
      add(card, 'p', { textContent: p.price ? `/ ${x.month}` : x.forever });
      add(card, 'p', { textContent: `${space(p.quota_bytes)} ${x.storage}` });
      add(card, 'p', { textContent: `${space(p.max_file_bytes)} ${x.perFile}` });
      if (p.price) add(card, 'a', { className: 'g-btn', href: `/pricing?plan=${p.id}`, textContent: x.choose });
      else add(card, 'button', { type: 'button', className: 'g-btn gold', textContent: x.cta, onclick: join });
    }
  }

  function join() {
    closePanels();
    const x = tr();
    dialog.replaceChildren();
    add(dialog, 'h2', { textContent: x.signTitle });
    const body = add(dialog, 'div');
    if (key) showKey(body);
    else {
      add(body, 'p', { textContent: x.signLead });
      const form = add(body, 'form');
      const input = add(form, 'input', { type: 'email', required: true, autocomplete: 'email', placeholder: x.email, dir: 'ltr', value: email });
      input.setAttribute('aria-label', x.email);
      const submit = add(form, 'button', { className: 'g-btn gold', textContent: x.create });
      const message = add(form, 'p', { className: 'g-msg' });
      message.setAttribute('role', 'alert');
      form.onsubmit = async (e) => {
        e.preventDefault();
        submit.disabled = true; message.textContent = '';
        const res = await fetch('/api/saas/register-free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: input.value }) }).catch(() => null);
        const data = await res?.json().catch(() => null);
        submit.disabled = false;
        if (!res?.ok) { message.textContent = res?.status === 409 ? x.exists : res?.status === 400 ? x.invalid : data?.error || t().serverError; return; }
        key = data.api_key; email = data.subscriber.email;
        try { sessionStorage.setItem('titan_key', key); localStorage.setItem('titan_key', key); } catch {}
        body.replaceChildren(); showKey(body);
      };
      add(body, 'a', { href: '/account', textContent: x.haveKey, style: 'color:var(--gold)' });
    }
    add(dialog, 'div', { className: 'g-stack' }).appendChild(Object.assign(document.createElement('button'), { type: 'button', className: 'g-btn', textContent: x.close, onclick: () => dialog.close() }));
    if (!dialog.open) dialog.showModal();
  }

  function showKey(body) {
    const x = tr();
    add(body, 'p', { textContent: x.keyOnce });
    add(body, 'code', { textContent: key });
    const stack = add(body, 'div', { className: 'g-stack' });
    const copyKey = add(stack, 'button', { type: 'button', className: 'g-btn', textContent: x.copy });
    copyKey.onclick = () => navigator.clipboard.writeText(key).then(() => { copyKey.textContent = x.copied; });
    const message = add(body, 'p', { className: 'g-msg' });
    const go = add(stack, 'button', { type: 'button', className: 'g-btn gold', textContent: current ? x.send : x.open });
    // the chosen file and its edits go with the visitor: /account finds the job and uploads it
    go.onclick = async () => {
      if (!current) return location.assign('/account');
      if (current.size > 500 * 1024 ** 2) { message.textContent = x.tooBig; return; }
      if (/\.zip$/i.test(current.name)) { message.textContent = x.zip; return; }
      go.disabled = true; message.textContent = '';
      try {
        QU.token = key; QU.owner = email;
        await hold(current);
        const edits = await editor.edits(current);
        await QU.create(current, labels(), quality === '1080p' ? '720p' : quality, edits, email);
        location.assign('/account');
      } catch (e) {
        message.textContent = t().errorPrefix + e.message; go.disabled = false;
      }
    };
  }

  // publishing is where the free key is asked for
  window.doPublish = () => { if (needFile()) join(); };

  new MutationObserver(render).observe(document.documentElement, { attributeFilter: ['lang'] });
  render();
  fetch('/api/saas/plans').then((r) => r.json()).then((d) => { plans = d.plans || []; render(); }).catch(() => {});
})();
