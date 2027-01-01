// Montage tools for the standalone page: trim, format, text, speed and sound, colour filters.
// The preview imitates them in the browser; server.js applies them with ffmpeg.
// Uses the helpers from index.html ($, el, t, say, current, currentUrls, kindOf) at run time.
(() => {
  // order of the values in every row below
  const KEYS = 'trim ratio text audio filters start end length original textPh top middle bottom aNone aFade aSlide aScroll mute music voice voiceStop remove none reset preparing needVideo origSound hlHint hlOn'.split(' ');
  const TEXTS = {
    en: 'Trim|Format|Text|Speed & audio|Filters|Start|End|Length|Original|Goal title, score, caption…|Top|Middle|Bottom|Still|Fade|Slide|Scroll|Mute original sound|Music file|Voiceover|Stop recording|Remove|None|Reset edits|Preparing text and audio…|Choose a video first|Original sound is kept|Finds goal roars and decisive moments from the sound and cuts them in seconds|Extract highlights',
    darija: 'القص|المقاس|النص|السرعة والصوت|الفلاتر|البداية|النهاية|المدة|الأصلي|عنوان الهدف، النتيجة، شرح…|الفوق|الوسط|التحت|ثابت|كيبان|كيدخل|كيدوز|كتم الصوت الأصلي|ملف موسيقى|تعليق صوتي|وقف التسجيل|حيد|بلا|مسح التعديلات|كنوجدو النص والصوت…|اختار فيديو هو الأول|الصوت الأصلي باقي|كيلقا صياح الأهداف واللحظات الحاسمة بوحدو من الصوت وكيقصهم فثواني|استخرج اللحظات',
    ar: 'القص|المقاس|النص|السرعة والصوت|الفلاتر|البداية|النهاية|المدة|الأصلي|عنوان الهدف، النتيجة، شرح…|أعلى|وسط|أسفل|ثابت|ظهور تدريجي|انزلاق|متحرك|كتم الصوت الأصلي|ملف موسيقى|تعليق صوتي|إيقاف التسجيل|إزالة|بدون|إلغاء التعديلات|جار تجهيز النص والصوت…|اختر فيديو أولا|الصوت الأصلي محفوظ|يكتشف صيحات الأهداف واللحظات الحاسمة تلقائيا من الصوت ويقصها في ثوان|استخراج اللحظات الحاسمة',
    fr: "Couper|Format|Texte|Vitesse & son|Filtres|Début|Fin|Durée|Original|Titre du but, score, légende…|Haut|Milieu|Bas|Fixe|Fondu|Glissé|Défilant|Couper le son d'origine|Fichier musique|Voix off|Arrêter|Retirer|Aucun|Réinitialiser|Préparation du texte et du son…|Choisissez d'abord une vidéo|Le son d'origine est gardé|Repère les cris de but et les moments décisifs au son et les découpe en quelques secondes|Extraire les temps forts",
    es: 'Recortar|Formato|Texto|Velocidad y audio|Filtros|Inicio|Fin|Duración|Original|Título del gol, marcador…|Arriba|Centro|Abajo|Fijo|Aparecer|Deslizar|Desplazar|Silenciar audio original|Archivo de música|Voz en off|Detener|Quitar|Ninguno|Restablecer|Preparando texto y audio…|Primero elige un video|Se conserva el audio original|Detecta por el sonido los gritos de gol y los momentos decisivos y los corta en segundos|Extraer momentos clave',
    pt: 'Cortar|Formato|Texto|Velocidade e áudio|Filtros|Início|Fim|Duração|Original|Título do golo, placar…|Topo|Meio|Base|Fixo|Aparecer|Deslizar|Rolar|Silenciar áudio original|Ficheiro de música|Narração|Parar|Remover|Nenhum|Repor|A preparar texto e áudio…|Escolha um vídeo primeiro|O áudio original é mantido|Deteta pelo som os gritos de golo e os momentos decisivos e corta-os em segundos|Extrair melhores momentos',
    de: 'Schneiden|Format|Text|Tempo & Ton|Filter|Anfang|Ende|Länge|Original|Torüberschrift, Ergebnis…|Oben|Mitte|Unten|Fest|Einblenden|Gleiten|Laufschrift|Originalton stumm|Musikdatei|Sprachaufnahme|Stopp|Entfernen|Keiner|Zurücksetzen|Text und Ton werden vorbereitet…|Zuerst ein Video wählen|Originalton bleibt|Erkennt Torjubel und entscheidende Momente am Ton und schneidet sie in Sekunden|Höhepunkte ausschneiden',
    it: 'Taglia|Formato|Testo|Velocità e audio|Filtri|Inizio|Fine|Durata|Originale|Titolo del gol, risultato…|Alto|Centro|Basso|Fisso|Dissolvenza|Scivola|Scorre|Disattiva audio originale|File musicale|Voce narrante|Ferma|Rimuovi|Nessuno|Ripristina|Preparazione di testo e audio…|Scegli prima un video|Audio originale mantenuto|Riconosce dall\'audio le urla dei gol e i momenti decisivi e li taglia in pochi secondi|Estrai i momenti salienti',
    tr: 'Kırp|Boyut|Metin|Hız ve ses|Filtreler|Başlangıç|Bitiş|Süre|Orijinal|Gol başlığı, skor…|Üst|Orta|Alt|Sabit|Belirme|Kayma|Akan|Orijinal sesi kapat|Müzik dosyası|Seslendirme|Kaydı durdur|Kaldır|Yok|Sıfırla|Metin ve ses hazırlanıyor…|Önce bir video seçin|Orijinal ses korunur|Gol coşkusunu ve kritik anları sesten bulur ve saniyeler içinde keser|Öne çıkan anları çıkar',
    hi: 'ट्रिम|फ़ॉर्मेट|टेक्स्ट|गति और ऑडियो|फ़िल्टर|शुरू|अंत|अवधि|मूल|गोल का शीर्षक, स्कोर…|ऊपर|बीच|नीचे|स्थिर|फ़ेड|स्लाइड|स्क्रॉल|मूल आवाज़ बंद करें|संगीत फ़ाइल|वॉइसओवर|रिकॉर्डिंग रोकें|हटाएँ|कोई नहीं|रीसेट|टेक्स्ट और ऑडियो तैयार हो रहा है…|पहले वीडियो चुनें|मूल आवाज़ रहेगी|आवाज़ से गोल की गूँज और निर्णायक पल पहचानकर कुछ सेकंड में काटता है|हाइलाइट निकालें',
    zh: '剪切|画幅|文字|速度和声音|滤镜|开始|结束|时长|原始|进球标题、比分…|上|中|下|静止|淡入|滑入|滚动|静音原声|音乐文件|配音|停止录音|移除|无|重置|正在准备文字和音频…|请先选择视频|保留原声|根据声音自动识别进球欢呼和关键时刻，数秒内剪辑完成|提取精彩片段',
    ja: 'トリム|比率|テキスト|速度と音声|フィルター|開始|終了|長さ|オリジナル|ゴールの見出し、スコア…|上|中央|下|固定|フェード|スライド|スクロール|元の音声をミュート|音楽ファイル|ナレーション|録音停止|削除|なし|リセット|テキストと音声を準備中…|先に動画を選んでください|元の音声は残ります|音声からゴールの歓声や決定的な場面を見つけ、数秒で切り出します|ハイライトを抽出',
    ko: '자르기|비율|텍스트|속도와 소리|필터|시작|끝|길이|원본|골 제목, 점수…|위|가운데|아래|고정|페이드|슬라이드|스크롤|원본 소리 끄기|음악 파일|내레이션|녹음 중지|삭제|없음|초기화|텍스트와 오디오 준비 중…|먼저 동영상을 선택하세요|원본 소리 유지|소리로 골 함성과 결정적 순간을 찾아 몇 초 만에 잘라냅니다|하이라이트 추출',
    ru: 'Обрезка|Формат|Текст|Скорость и звук|Фильтры|Начало|Конец|Длина|Оригинал|Заголовок гола, счёт…|Сверху|Центр|Снизу|Статично|Появление|Выезд|Бегущая|Выключить исходный звук|Файл музыки|Озвучка|Остановить|Убрать|Нет|Сбросить|Готовим текст и звук…|Сначала выберите видео|Исходный звук сохраняется|Находит по звуку крики после голов и решающие моменты и вырезает их за секунды|Вырезать лучшие моменты',
    id: 'Potong|Format|Teks|Kecepatan & audio|Filter|Awal|Akhir|Durasi|Asli|Judul gol, skor…|Atas|Tengah|Bawah|Diam|Muncul|Geser|Berjalan|Bisukan suara asli|File musik|Sulih suara|Stop rekaman|Hapus|Tidak ada|Atur ulang|Menyiapkan teks dan audio…|Pilih video dulu|Suara asli dipertahankan|Mengenali sorakan gol dan momen penting dari suara lalu memotongnya dalam hitungan detik|Ambil cuplikan terbaik',
  };
  for (const [lang, row] of Object.entries(TEXTS)) row.split('|').forEach((value, i) => { if (I18N[lang]) I18N[lang]['ed_' + KEYS[i]] = value; });

  const FILTERS = { none: 'none', vivid: 'saturate(1.35) contrast(1.08)', cinema: 'contrast(1.12) saturate(.85) brightness(.97) sepia(.12)', bw: 'grayscale(1)', contrast: 'contrast(1.35)' };
  const RATIOS = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1 };
  const SIZES = { s: 0.055, m: 0.085, l: 0.125 };
  const COLORS = ['#ffffff', '#fbbf24', '#ef4444', '#22c55e', '#38bdf8', '#000000'];
  const MUSIC_TYPES = ['mp3', 'm4a', 'wav', 'webm', 'ogg'];
  const MAX_MUSIC = 50 * 1024 * 1024;
  const fresh = () => ({ start: 0, end: 0, aspect: 'original', filter: 'none', speed: 1, highlights: false, mute: false, text: '', color: '#ffffff', size: 'm', pos: 'bottom', anim: 'none', music: null, loop: true });

  let state = fresh(), owner = null; // the file these edits belong to
  let video = null, frame = null, layer = null, track = null, trackUrl = '', zoomed = 100, painting = 0;
  let voice = null; // MediaRecorder while a voiceover is recorded

  /* ---------- panel ---------- */
  const label = (key) => `<span data-i18n="ed_${key}"></span>`;
  const chips = (name, values) => `<div class="ed-row" data-pick="${name}">${values.map(([v, html]) => `<button type="button" value="${v}">${html}</button>`).join('')}</div>`;
  const TABS = [['trim', '✂️', 'trim'], ['ratio', '📐', 'ratio'], ['text', '🔤', 'text'], ['audio', '⚡', 'audio'], ['filters', '🎨', 'filters'], ['highlights', '✨', '']];
  const panel = document.getElementById('editor');
  panel.innerHTML = `<div class="ed-tabs" role="tablist">${TABS.map(([id, icon, key]) => `<button type="button" role="tab" data-tab="${id}">${icon}<small${key ? ` data-i18n="ed_${key}"` : ''}>${key ? '' : 'Auto-Highlights'}</small></button>`).join('')}</div>
    <div class="ed-body" data-body="trim">
      <label class="ed-line">${label('start')}<input type="range" data-trim="start" min="0" step="0.1" dir="ltr"><output data-out="start"></output></label>
      <label class="ed-line">${label('end')}<input type="range" data-trim="end" min="0" step="0.1" dir="ltr"><output data-out="end"></output></label>
      <p class="ed-note">${label('length')}: <output data-out="length"></output></p>
    </div>
    <div class="ed-body" data-body="ratio">${chips('aspect', [['original', label('original')], ['9:16', '9:16<small>Reels / TikTok</small>'], ['16:9', '16:9<small>YouTube</small>'], ['1:1', '1:1<small>Square</small>']])}</div>
    <div class="ed-body" data-body="text">
      <input type="text" data-field="text" maxlength="120" dir="auto" data-i18n-ph="ed_textPh" data-i18n-aria="ed_textPh">
      <div class="ed-row">${chips('color', COLORS.map((c) => [c, `<i style="background:${c}"></i>`]))}${chips('size', [['s', 'S'], ['m', 'M'], ['l', 'L']])}</div>
      ${chips('pos', [['top', label('top')], ['middle', label('middle')], ['bottom', label('bottom')]])}
      ${chips('anim', [['none', label('aNone')], ['fade', label('aFade')], ['slide', label('aSlide')], ['scroll', label('aScroll')]])}
    </div>
    <div class="ed-body" data-body="audio">
      ${chips('speed', [['0.5', '0.5×<small>Slow-Mo</small>'], ['1', '1×'], ['1.5', '1.5×'], ['2', '2×']])}
      <label class="ed-check"><input type="checkbox" data-field="mute">🔇 ${label('mute')}</label>
      <div class="ed-row"><button type="button" data-do="music">🎵 ${label('music')}</button><button type="button" data-do="voice">🎙️ ${label('voice')}</button></div>
      <p class="ed-note" data-track hidden><span dir="auto"></span><button type="button" data-do="remove">✕ ${label('remove')}</button></p>
      <input type="file" data-field="music" accept="audio/*,.mp3,.m4a,.wav,.ogg" hidden>
    </div>
    <div class="ed-body" data-body="filters">${chips('filter', [['none', label('none')], ['vivid', 'Vibrant'], ['cinema', 'Cinema'], ['bw', 'B&amp;W'], ['contrast', 'Contrast']])}</div>
    <div class="ed-body" data-body="highlights">
      <div class="ed-row"><button type="button" data-do="highlights" aria-pressed="false">✨ ${label('hlOn')}</button></div>
      <p class="ed-note">${label('hlHint')}</p>
      ${chips('aspect', [['original', label('original')], ['9:16', '9:16<small>Reels / TikTok</small>']])}
    </div>
    <button type="button" class="ed-reset" data-do="reset" hidden>↺ ${label('reset')}</button>`;
  const one = (selector) => panel.querySelector(selector);
  const all = (selector) => [...panel.querySelectorAll(selector)];

  const length = () => (video && Number.isFinite(video.duration) ? video.duration : 0);
  const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  const trimmedEnd = () => (state.end && (!length() || state.end < length() - 0.05) ? state.end : 0);
  const changedAny = () => state.start > 0 || trimmedEnd() > 0 || state.aspect !== 'original' || state.filter !== 'none'
    || state.speed !== 1 || state.highlights || state.mute || Boolean(state.text.trim()) || Boolean(state.music);
  const signature = () => (changedAny() ? JSON.stringify([state.start, trimmedEnd(), state.aspect, state.filter, state.speed, state.mute, state.highlights,
    state.text.trim() && [state.text.trim(), state.color, state.size, state.pos, state.anim],
    state.music && [state.music.name, state.music.size, state.loop]]) : '');

  function tab(name) {
    for (const b of all('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
    for (const body of all('[data-body]')) body.hidden = body.dataset.body !== name;
  }

  function render() {
    for (const row of all('[data-pick]')) {
      for (const b of row.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.value === String(state[row.dataset.pick])));
    }
    const full = length(), end = state.end || full;
    for (const input of all('[data-trim]')) {
      input.max = String(full);
      input.value = String(input.dataset.trim === 'start' ? state.start : end);
      input.disabled = !full;
    }
    one('[data-out="start"]').textContent = clock(state.start);
    one('[data-out="end"]').textContent = clock(end);
    one('[data-out="length"]').textContent = clock(Math.max(0, end - state.start) / state.speed);
    one('[data-do="highlights"]').setAttribute('aria-pressed', String(state.highlights));
    one('[data-field="mute"]').checked = state.mute;
    one('[data-field="text"]').value !== state.text && (one('[data-field="text"]').value = state.text);
    const chosen = one('[data-track]');
    chosen.hidden = !state.music;
    chosen.querySelector('span').textContent = state.music ? '♪ ' + state.music.name : '';
    one('[data-do="reset"]').hidden = !changedAny();
    one('[data-do="voice"]').classList.toggle('rec', Boolean(voice));
    one('[data-do="voice"] span').dataset.i18n = voice ? 'ed_voiceStop' : 'ed_voice';
    one('[data-do="voice"] span').textContent = t()[voice ? 'ed_voiceStop' : 'ed_voice'];
    preview();
  }
  // any change makes a new version: the links of the old one no longer describe it
  function changed() { currentUrls = null; render(); }

  /* ---------- preview ---------- */
  const ratio = () => RATIOS[state.aspect] || (video?.videoWidth ? video.videoWidth / video.videoHeight : 16 / 9);
  function layout() {
    if (!frame) return;
    const box = $('viewerStage'), r = ratio();
    const width = Math.min(box.clientWidth, box.clientHeight * r);
    if (!width) return;
    frame.style.width = `${width * zoomed / 100}px`;
    frame.style.height = `${width / r * zoomed / 100}px`;
  }
  new ResizeObserver(layout).observe(document.getElementById('viewerStage'));

  /** The caption, drawn the same way for the preview and for the picture ffmpeg lays over the video. */
  function drawText(canvas, width, height) {
    canvas.width = width; canvas.height = height;
    const c = canvas.getContext('2d'), text = state.text.trim();
    if (!text) return;
    const size = Math.max(10, Math.round(Math.min(width, height) * SIZES[state.size]));
    c.font = `800 ${size}px system-ui, -apple-system, "Segoe UI", "Noto Sans Arabic", sans-serif`;
    c.direction = /[\u0590-\u08FF]/.test(text) ? 'rtl' : 'ltr';
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    const lines = [];
    let line = '';
    for (const word of text.split(/\s+/)) {
      const longer = line ? `${line} ${word}` : word;
      if (line && c.measureText(longer).width > width * 0.9) { lines.push(line); line = word; } else line = longer;
    }
    lines.push(line);
    const step = size * 1.3, block = step * lines.length;
    const top = state.pos === 'top' ? height * 0.07 : state.pos === 'middle' ? (height - block) / 2 : height * 0.88 - block;
    c.strokeStyle = state.color === '#000000' ? '#ffffff' : '#000000';
    c.lineWidth = size * 0.18;
    c.fillStyle = state.color;
    lines.forEach((l, i) => {
      const y = top + step * (i + 0.5);
      c.strokeText(l, width / 2, y, width * 0.96);
      c.fillText(l, width / 2, y, width * 0.96);
    });
  }
  // output frame size with a bounded long side
  function frameSize(long) {
    const r = ratio(), vw = video?.videoWidth || 1280, vh = video?.videoHeight || 720;
    let width = Math.min(vw, vh * r), height = width / r;
    const k = Math.min(1, long / Math.max(width, height));
    return [Math.max(2, Math.round(width * k)), Math.max(2, Math.round(height * k))];
  }

  // time on the finished video
  const outTime = () => Math.max(0, (video.currentTime - state.start) / state.speed);
  function animate() {
    cancelAnimationFrame(painting);
    if (!video || !layer) return;
    const moving = !video.paused && state.anim !== 'none', s = moving ? outTime() : 0;
    layer.style.opacity = moving && state.anim === 'fade' ? String(Math.min(1, s)) : '1';
    const x = !moving ? 0 : state.anim === 'slide' ? Math.min(0, -100 + 125 * s) : state.anim === 'scroll' ? 100 - (s * 25) % 200 : 0;
    layer.style.transform = `translateX(${x}%)`;
    if (moving) painting = requestAnimationFrame(animate);
  }
  function preview() {
    if (!video) return;
    video.style.filter = FILTERS[state.filter];
    video.playbackRate = state.speed;
    video.muted = state.mute || Boolean(voice);
    drawText(layer, ...frameSize(1280));
    layout();
    animate();
  }

  function playTrack() {
    if (!track || !video || video.paused || voice) return;
    let at = outTime();
    if (Number.isFinite(track.duration) && track.duration) {
      if (state.loop) at %= track.duration;
      else if (at >= track.duration) return;
    }
    track.currentTime = at;
    track.play().catch(() => {});
  }
  function setTrack() {
    track?.pause();
    if (trackUrl) URL.revokeObjectURL(trackUrl);
    track = null; trackUrl = '';
    if (!state.music || !video) return;
    trackUrl = URL.createObjectURL(state.music);
    track = new Audio(trackUrl);
    track.loop = state.loop;
  }

  /** Called by the viewer with the video it has just built. */
  function mount(node, file) {
    unmount();
    if (owner !== file) { owner = file; state = fresh(); }
    video = node;
    frame = el('div'); frame.className = 'ed-frame';
    layer = el('canvas');
    frame.append(video, layer);
    $('viewerStage').replaceChildren(frame);
    document.body.classList.add('editing');
    video.addEventListener('loadedmetadata', () => { if (length() && state.end > length()) state.end = 0; render(); });
    video.addEventListener('play', () => {
      const end = state.end || length();
      if (video.currentTime < state.start || (end && video.currentTime >= end - 0.05)) video.currentTime = state.start;
      video.playbackRate = state.speed;
      playTrack(); animate();
    });
    video.addEventListener('pause', () => { track?.pause(); animate(); });
    video.addEventListener('seeked', playTrack);
    video.addEventListener('ended', () => { track?.pause(); voice?.stop(); });
    video.addEventListener('timeupdate', () => {
      if (!video.paused && state.end && video.currentTime >= state.end) { video.pause(); voice?.stop(); }
    });
    setTrack();
    tab('trim');
    render();
  }
  function unmount() {
    voice?.stop();
    cancelAnimationFrame(painting);
    track?.pause(); track = null;
    if (trackUrl) URL.revokeObjectURL(trackUrl);
    trackUrl = ''; video = frame = layer = null; zoomed = 100;
    document.body.classList.remove('editing');
  }

  function setMusic(file, loop) {
    if (file && (file.size > MAX_MUSIC || !MUSIC_TYPES.includes(file.name.split('.').pop().toLowerCase()))) {
      say('MP3, M4A, WAV, OGG, WEBM - max 50 MB'); return;
    }
    state.music = file; state.loop = loop;
    setTrack(); changed();
  }

  // the voice is recorded while the chosen part of the video plays, so both stay in step
  async function record() {
    if (voice) { voice.stop(); return; }
    if (record.asking || !video) return;
    record.asking = true;
    const target = video;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const stop = () => stream.getTracks().forEach((x) => x.stop());
      if (video !== target) return stop();
      const chunks = [], rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        stop(); voice = null;
        if (video !== target) return;
        video.pause();
        const type = rec.mimeType || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        setMusic(new File(chunks, `voiceover.${ext}`, { type }), false);
      };
      rec.start(); voice = rec;
      track?.pause();
      video.currentTime = state.start;
      render();
      video.play().catch(() => {});
    } catch { say(() => t().micError); } finally { record.asking = false; }
  }

  panel.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const row = button.closest('[data-pick]');
    if (button.dataset.tab) tab(button.dataset.tab);
    else if (row) { state[row.dataset.pick] = row.dataset.pick === 'speed' ? Number(button.value) : button.value; changed(); }
    else if (button.dataset.do === 'highlights') { state.highlights = !state.highlights; changed(); }
    else if (button.dataset.do === 'music') one('input[data-field="music"]').click();
    else if (button.dataset.do === 'voice') record();
    else if (button.dataset.do === 'remove') setMusic(null, true);
    else if (button.dataset.do === 'reset') { state = fresh(); setTrack(); changed(); }
  });
  one('input[data-field="music"]').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) setMusic(file, true);
  });
  one('[data-field="mute"]').addEventListener('change', (e) => { state.mute = e.target.checked; changed(); });
  one('[data-field="text"]').addEventListener('input', (e) => { state.text = e.target.value; changed(); });
  for (const input of all('[data-trim]')) {
    input.addEventListener('input', () => {
      const side = input.dataset.trim, full = length(), value = Number(input.value);
      if (side === 'start') state.start = Math.max(0, Math.min(value, (state.end || full) - 0.5));
      else state.end = Math.min(full, Math.max(value, state.start + 0.5));
      if (video) { video.pause(); video.currentTime = side === 'start' ? state.start : state.end; }
      changed();
    });
  }

  /* ---------- export ---------- */
  // text and music travel like the video: 2 MB chunks, each under an id of its own
  async function send(blob) {
    const job = { id: 'asset-' + crypto.randomUUID() };
    for (let i = 0; i < QU.total(blob.size); i++) {
      for (let attempt = 0; ; attempt++) {
        const headers = await QU.chunkHeaders(job, blob, i);
        if (QU.token) headers.authorization = 'Bearer ' + QU.token; // a new subscriber publishing from "/"
        const res = await fetch('/api/upload/chunk', { method: 'POST', headers, body: QU.chunkForm(job, blob, i) }).catch(() => null);
        if (res?.ok) break;
        if (attempt >= 2) throw new Error((await res?.json().catch(() => null))?.error || 'Network error');
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      }
    }
    return job.id;
  }

  /** What the server is asked to apply to this file, or null to publish it as it is. */
  async function edits(file) {
    if (owner !== file || !changedAny()) return null;
    const out = { trimStart: state.start, trimEnd: trimmedEnd(), speed: state.speed, filter: state.filter, aspect: state.aspect, mute: state.mute, highlights: state.highlights };
    if (state.text.trim()) {
      const canvas = el('canvas');
      drawText(canvas, ...frameSize(1920));
      const png = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      out.text = { id: await send(png), anim: state.anim };
    }
    if (state.music) out.music = { id: await send(state.music), ext: state.music.name.split('.').pop().toLowerCase(), loop: state.loop };
    return out;
  }

  window.editor = {
    mount, unmount, edits,
    signature: (file) => (owner === file ? signature() : ''),
    zoom: (value) => { zoomed = value; layout(); },
    // from the Tools menu
    open(name) {
      if (!video) { say(() => t().ed_needVideo); if (!current) pickFile(); return; }
      tab(name);
      panel.scrollIntoView({ block: 'nearest' });
    },
  };
})();
