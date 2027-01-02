// Studio feedback and screen 2: a toast for every press, and the published result with its
// tools. Uses the helpers from index.html ($, el, t, say, ...) at run time.
(() => {
  const KEYS = 'getKey pricing account badge ready saveProject projectName saved deleteCloud confirmCloud deleted newUpload'.split(' ');
  const TEXTS = {
    en: 'Free 1,024 MB · Get Key|Pricing|My Account|✨ Free 1,024 MB|Your video is live ✅|Save Project|Project name|Project saved ✓|Delete from cloud|Delete this file from the cloud for good? Its link will stop working.|Deleted from the cloud ✓|New Upload',
    ar: 'مجاني 1,024 MB · مفتاحك|الأسعار|حسابي|✨ باقة مجانية 1,024 MB|ملفك منشور وجاهز ✅|حفظ المشروع|اسم المشروع|تم حفظ المشروع ✓|حذف من السحابة|حذف هذا الملف من السحابة نهائيا؟ سيتوقف رابطه.|تم الحذف من السحابة ✓|رفع ملف جديد',
    darija: '1,024 MB فابور · الساروت|الأثمنة|الحساب ديالي|✨ 1,024 MB فابور|الفيديو ديالك منشور ✅|سجل المشروع|سمية المشروع|تسجل المشروع ✓|مسح من السحابة|تمسح هاد الملف من السحابة نهائيا؟ الرابط غادي يتقطع.|تمسح من السحابة ✓|ملف جديد',
    fr: '1,024 MB gratuits · Clé|Tarifs|Mon compte|✨ 1,024 MB gratuits|Votre fichier est en ligne ✅|Enregistrer le projet|Nom du projet|Projet enregistré ✓|Supprimer du cloud|Supprimer définitivement ce fichier du cloud ? Son lien ne marchera plus.|Supprimé du cloud ✓|Nouvel envoi',
    es: '1,024 MB gratis · Clave|Precios|Mi cuenta|✨ 1,024 MB gratis|Tu archivo está publicado ✅|Guardar proyecto|Nombre del proyecto|Proyecto guardado ✓|Borrar de la nube|¿Borrar este archivo de la nube para siempre? Su enlace dejará de funcionar.|Borrado de la nube ✓|Subir otro',
    pt: '1,024 MB grátis · Chave|Preços|A minha conta|✨ 1,024 MB grátis|O seu ficheiro está publicado ✅|Guardar projeto|Nome do projeto|Projeto guardado ✓|Apagar da nuvem|Apagar este ficheiro da nuvem para sempre? O link deixa de funcionar.|Apagado da nuvem ✓|Novo envio',
    de: '1,024 MB gratis · Schlüssel|Preise|Mein Konto|✨ 1,024 MB gratis|Deine Datei ist online ✅|Projekt speichern|Projektname|Projekt gespeichert ✓|Aus der Cloud löschen|Diese Datei endgültig aus der Cloud löschen? Der Link funktioniert dann nicht mehr.|Aus der Cloud gelöscht ✓|Neuer Upload',
    it: '1,024 MB gratis · Chiave|Prezzi|Il mio account|✨ 1,024 MB gratis|Il tuo file è online ✅|Salva progetto|Nome del progetto|Progetto salvato ✓|Elimina dal cloud|Eliminare per sempre questo file dal cloud? Il link non funzionerà più.|Eliminato dal cloud ✓|Nuovo caricamento',
    tr: '1,024 MB ücretsiz · Anahtar|Fiyatlar|Hesabım|✨ 1,024 MB ücretsiz|Dosyan yayında ✅|Projeyi kaydet|Proje adı|Proje kaydedildi ✓|Buluttan sil|Bu dosya buluttan kalıcı olarak silinsin mi? Bağlantısı çalışmayacak.|Buluttan silindi ✓|Yeni yükleme',
    hi: '1,024 MB मुफ़्त · कुंजी|मूल्य|मेरा खाता|✨ 1,024 MB मुफ़्त|आपकी फ़ाइल लाइव है ✅|प्रोजेक्ट सहेजें|प्रोजेक्ट का नाम|प्रोजेक्ट सहेजा गया ✓|क्लाउड से हटाएँ|यह फ़ाइल क्लाउड से हमेशा के लिए हटाएँ? इसका लिंक बंद हो जाएगा।|क्लाउड से हटाया गया ✓|नया अपलोड',
    zh: '免费1,024 MB · 获取密钥|价格|我的账户|✨ 免费1,024 MB|文件已发布 ✅|保存项目|项目名称|项目已保存 ✓|从云端删除|从云端永久删除此文件？链接将失效。|已从云端删除 ✓|上传新文件',
    ja: '無料1,024 MB · キー取得|料金|マイアカウント|✨ 無料1,024 MB|公開しました ✅|プロジェクトを保存|プロジェクト名|保存しました ✓|クラウドから削除|このファイルをクラウドから完全に削除しますか？リンクは使えなくなります。|クラウドから削除しました ✓|新しくアップロード',
    ko: '무료 1,024 MB · 키 받기|요금|내 계정|✨ 무료 1,024 MB|파일이 게시되었습니다 ✅|프로젝트 저장|프로젝트 이름|저장되었습니다 ✓|클라우드에서 삭제|이 파일을 클라우드에서 영구 삭제할까요? 링크가 작동하지 않게 됩니다.|클라우드에서 삭제됨 ✓|새 업로드',
    ru: '1,024 MB бесплатно · Ключ|Цены|Мой аккаунт|✨ 1,024 MB бесплатно|Файл опубликован ✅|Сохранить проект|Название проекта|Проект сохранён ✓|Удалить из облака|Удалить этот файл из облака навсегда? Ссылка перестанет работать.|Удалено из облака ✓|Новая загрузка',
    id: 'Gratis 1,024 MB · Kunci|Harga|Akun Saya|✨ Gratis 1,024 MB|File sudah terbit ✅|Simpan Proyek|Nama proyek|Proyek disimpan ✓|Hapus dari cloud|Hapus file ini dari cloud secara permanen? Tautannya tidak akan berfungsi.|Dihapus dari cloud ✓|Unggah Baru',
  };
  for (const [lang, row] of Object.entries(TEXTS)) row.split('|').forEach((value, i) => { if (I18N[lang]) I18N[lang]['ui_' + KEYS[i]] = value; });

  /* ---------- toast ---------- */
  // a popover sits in the top layer, so it also shows over the key window
  const box = document.body.appendChild(Object.assign(el('div'), { id: 'toast' }));
  box.setAttribute('role', 'status');
  box.popover = 'manual';
  let timer = 0;
  window.toast = (text, bad = false) => {
    if (embedded) return;
    box.textContent = text;
    box.classList.toggle('bad', bad);
    box.hidePopover?.();
    box.showPopover?.();
    clearTimeout(timer);
    timer = setTimeout(() => box.hidePopover?.(), 2600);
  };

  // every press answers at once; an action with something more precise to say replaces this
  const words = (node) => [...node.childNodes].map((c) => c.textContent.trim()).filter(Boolean).join(' ');
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button, a.hbtn, a.item');
    if (!b || b.disabled) return;
    const text = words(b) || b.getAttribute('aria-label') || b.value;
    if (text) toast('✓ ' + text);
  }, true);
  document.addEventListener('change', (e) => {
    const input = e.target.closest('#editor input');
    if (!input || input.type === 'file') return;
    const line = input.closest('label');
    const value = input.type === 'range' ? line.querySelector('output').textContent : input.type === 'checkbox' ? (input.checked ? '✓' : '✕') : input.value;
    toast(`${line ? words(line.querySelector('span') || line) : '🔤'} ${value}`.trim());
  });
  // leaving the studio would drop the chosen file: open those pages beside it instead
  for (const id of ['pricingBtn', 'accountBtn']) $(id).addEventListener('click', () => { $(id).target = current || jobs.size ? '_blank' : ''; });

  /* ---------- screen 2 ---------- */
  let shown = null; // { name, urls, at }
  const kindOfUrl = (url) => kindOf({ name: decodeURIComponent(url.split('/').pop()) });

  async function removeFromCloud(url) {
    const call = async (path, options = {}) => {
      const headers = { ...(QU.token ? { authorization: 'Bearer ' + QU.token } : {}), ...options.headers };
      const res = await fetch(path, { cache: 'no-store', ...options, headers });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || t().serverError);
      return data;
    };
    if (!QU.token) return call('/api/admin/files/delete-url', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
    const file = (await call('/api/saas/files')).files.find((f) => f.url === url);
    if (!file) throw new Error('File not found');
    return call(`/api/saas/files/${file.id}/delete`, { method: 'POST' });
  }

  function render() {
    const { name, urls, at } = shown, url = urls[at], kind = kindOfUrl(url);
    const view = el('div'); view.className = 'final';
    view.append(el('h1', t().ui_ready));
    const tag = kind === 'video' || kind === 'audio' ? kind : kind === 'image' ? 'img' : 'a';
    const media = el(tag); media.className = 'media';
    if (tag === 'a') { media.textContent = '📁 ' + name; media.href = url; media.target = '_blank'; media.className = 'url'; }
    else { media.src = url; media.controls = true; media.playsInline = true; media.preload = 'metadata'; if (tag === 'img') media.alt = name; }
    view.append(media);
    if (urls.length > 1) { // ZIP contents or Auto-Highlights clips: choose which one the tools work on
      const picks = el('div'); picks.className = 'picks';
      urls.forEach((u, i) => {
        const clip = /-highlight-(\d)\.mp4$/.exec(u);
        const b = el('button', clip ? `✨ Highlight ${clip[1]}` : decodeURIComponent(u.split('/').pop()).replace(/^\d+-/, ''));
        b.type = 'button'; b.setAttribute('aria-pressed', String(i === at));
        b.onclick = () => { shown.at = i; draw(); };
        picks.append(b);
      });
      view.append(picks);
    }
    const title = el('p', name); title.className = 'name'; title.dir = 'auto';
    const link = el('a', url); link.className = 'url'; link.href = url; link.target = '_blank'; link.rel = 'noopener'; link.dir = 'ltr';
    const tools = el('div'); tools.className = 'tools';
    const tool = (id, icon, label, run, style = '') => {
      const b = el('button'); b.type = 'button'; b.id = id; b.className = 'tool ' + style;
      b.append(icon, el('small', label)); b.onclick = (e) => run(b, e); tools.append(b);
      return b;
    };
    const flash = (b) => { b.classList.add('done'); setTimeout(() => b.classList.remove('done'), 1500); };
    tool('copyTool', '📋', t().copy, async (b) => {
      try { await navigator.clipboard.writeText(url); flash(b); toast(t().copied + ' ✓'); } catch { toast(url); }
    }, 'gold');
    tool('shareTool', '🔗', t().menuShare, () => doShare(url, name)).dataset.menu = '';
    tool('saveTool', '💾', t().ui_saveProject, (b) => {
      const title = prompt(t().ui_projectName, name)?.trim();
      if (!title) return;
      const rest = projects().filter((p) => p.urls[0] !== urls[0]);
      store.set('qaisypro-projects', JSON.stringify([{ name: title, urls, date: new Date().toISOString() }, ...rest].slice(0, 100)));
      renderProjects(); flash(b); toast(t().ui_saved);
    });
    tool('downloadTool', '⬇️', t().menuDownload, (b) => {
      const a = el('a'); a.href = '/api/file-download?url=' + encodeURIComponent(url); a.download = ''; a.click(); flash(b);
    });
    tool('deleteTool', '🗑️', t().ui_deleteCloud, async (b) => {
      if (!confirm(t().ui_confirmCloud)) return;
      b.disabled = true;
      try { await removeFromCloud(url); } catch (e) { b.disabled = false; toast(t().errorPrefix + e.message, true); return; }
      const left = urls.filter((u) => u !== url);
      store.set('qaisypro-projects', JSON.stringify(projects().map((p) => ({ ...p, urls: p.urls.filter((u) => u !== url) })).filter((p) => p.urls.length)));
      renderProjects(); currentUrls = null;
      if (left.length) { shown = { name, urls: left, at: 0 }; draw(); } else clearFile();
      toast(t().ui_deleted);
    }, 'danger');
    tool('newTool', '➕', t().ui_newUpload, () => { clearFile(); window.scrollTo({ top: 0 }); });
    view.append(title, tools, link);
    return view;
  }
  function draw() { $('result').className = ''; showResult([render()]); }

  window.showFinal = (name, urls) => { shown = { name, urls, at: 0 }; draw(); };
  new MutationObserver(() => { if (document.body.dataset.stage === 'result' && shown && !embedded) draw(); })
    .observe(document.documentElement, { attributeFilter: ['lang'] });
  applyLang(currentLang); // the page was written before these texts existed
})();
