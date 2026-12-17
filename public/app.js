/* AwanDrive v2 frontend — vanilla JS, no dependencies. */
(function () {
  'use strict';

  // ===================================================================== prefs & theme (runs in <head>)
  const PREFIX = 'awd:';
  const prefs = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem(PREFIX + key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (_) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (_) { /* private mode */ }
    }
  };
  const darkMql = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const t = prefs.get('theme', 'system');
    const dark = t === 'dark' || (t === 'system' && darkMql.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.density = prefs.get('density', 'comfortable');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0b1120' : '#ffffff');
  }
  applyTheme();
  darkMql.addEventListener('change', () => { applyTheme(); if (window.__awdRenderTheme) window.__awdRenderTheme(); });

  document.addEventListener('DOMContentLoaded', boot);

  // ===================================================================== helpers
  const $ = (id) => document.getElementById(id);
  const ICONS = '/assets/icons.svg#';
  const icon = (name, cls) => `<svg class="icon${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="${ICONS}${name}"/></svg>`;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const coarse = window.matchMedia('(pointer: coarse)');
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const MOD = isMac ? '⌘' : 'Ctrl';

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return (n >= 10 ? n.toFixed(1) : n.toFixed(2)).replace('.', ',') + ' ' + u[i];
  }
  const dtTime = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit' });
  const dtDay = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short' });
  const dtFull = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  const dtLong = new Intl.DateTimeFormat('id-ID', { dateStyle: 'long', timeStyle: 'short' });
  function fmtDate(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ts >= startToday) return 'Hari ini, ' + dtTime.format(d);
    if (ts >= startToday - 86400000) return 'Kemarin, ' + dtTime.format(d);
    if (d.getFullYear() === now.getFullYear()) return dtDay.format(d);
    return dtFull.format(d);
  }
  const fmtLong = (ts) => (ts ? dtLong.format(new Date(ts)) : '—');
  function debounce(fn, ms) {
    let t;
    return function () { clearTimeout(t); const args = arguments; t = setTimeout(() => fn.apply(null, args), ms); };
  }
  const plural = (n, word) => `${n.toLocaleString('id-ID')} ${word}`;
  function announce(msg) { const a = $('announcer'); if (a) { a.textContent = ''; setTimeout(() => { a.textContent = msg; }, 30); } }

  // ===================================================================== API
  class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
  async function api(method, path, body, extra) {
    const opts = { method, credentials: 'same-origin', headers: {}, signal: extra && extra.signal };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(path, opts); } catch (e) {
      if (e && e.name === 'AbortError') throw new ApiError('Dibatalkan.', -1);
      throw new ApiError('Tidak dapat terhubung ke server. Periksa koneksi Anda.', 0);
    }
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok) {
      const msg = (data && data.error) || `Permintaan gagal (${res.status}).`;
      if (res.status === 401 && S.me && !path.startsWith('/api/auth/')) sessionExpired();
      throw new ApiError(msg, res.status);
    }
    return data || {};
  }

  let searchCtl = null;

  // ===================================================================== state
  const S = {
    health: null, me: null, items: new Map(), used: 0, quota: 0, loading: true,
    nav: 'drive', folder: null, q: '', hits: new Set(), filter: 'all',
    sort: prefs.get('sort', 'modified'), dir: prefs.get('dir', 'desc'), layout: prefs.get('layout', 'grid'),
    sel: new Set(), anchor: null, focus: null, detail: prefs.get('detail', false), limit: 240, visible: []
  };

  const NAV_TITLES = { drive: 'Drive Saya', recent: 'Terbaru', starred: 'Berbintang', shared: 'Dibagikan', trash: 'Sampah' };
  const FILTERS = [
    ['all', 'Semua', null], ['folder', 'Folder', 'folder'], ['document', 'Dokumen', 'file-text'],
    ['image', 'Gambar', 'image'], ['media', 'Audio & video', 'film'], ['data', 'Data & arsip', 'archive']
  ];
  const COLLATOR = new Intl.Collator('id', { numeric: true, sensitivity: 'base' });
  const EXT = (name) => { const m = /\.([^.]+)$/.exec(name || ''); return m ? m[1].toLowerCase() : ''; };
  const TEXT_EXT = new Set('txt md markdown log ini conf cfg env js mjs ts tsx jsx html htm css scss py rb go rs java kt c h cpp hpp cs php sh bash zsh ps1 bat csv tsv json xml sql yml yaml toml dockerfile gitignore'.split(' '));
  const isText = (it) => it.type === 'file' && TEXT_EXT.has(EXT(it.name));
  const isMarkdown = (it) => ['md', 'markdown'].includes(EXT(it.name));
  function guessCategory(name) {
    const e = EXT(name);
    if (/^(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/.test(e)) return 'image';
    if (/^(mp4|m4v|webm|mov|ogv|mkv|avi|mp3|wav|ogg|oga|m4a|aac|flac)$/.test(e)) return 'media';
    if (/^(zip|rar|7z|tar|gz|tgz|xls|xlsx|ods|csv|tsv|json|xml|sql|ya?ml|toml)$/.test(e)) return 'data';
    return 'document';
  }

  function kind(it) {
    if (it.type === 'folder') return { icon: 'folder', cls: 'folder', label: 'Folder' };
    const e = EXT(it.name);
    const m = it.mimeType || '';
    if (it.category === 'image') return { icon: 'file-image', cls: 'image', label: 'Gambar' };
    if (m.startsWith('video/') || ['mkv', 'avi', 'mov', 'mp4', 'webm', 'm4v'].includes(e)) return { icon: 'file-video', cls: 'media', label: 'Video' };
    if (it.category === 'media') return { icon: 'file-audio', cls: 'media', label: 'Audio' };
    if (['zip', 'rar', '7z', 'tar', 'gz', 'tgz'].includes(e)) return { icon: 'file-archive', cls: 'data', label: 'Arsip' };
    if (['xls', 'xlsx', 'ods', 'csv', 'tsv'].includes(e)) return { icon: 'file-spreadsheet', cls: 'data', label: 'Spreadsheet' };
    if (it.category === 'data') return { icon: 'file-code', cls: 'data', label: 'Data' };
    if (['js', 'ts', 'py', 'go', 'rs', 'java', 'c', 'cpp', 'php', 'sh', 'html', 'css', 'rb', 'kt', 'cs'].includes(e)) return { icon: 'file-code', cls: 'document', label: 'Kode' };
    if (e === 'pdf') return { icon: 'file-text', cls: 'document', label: 'PDF' };
    if (TEXT_EXT.has(e)) return { icon: 'file-text', cls: 'document', label: isMarkdown(it) ? 'Markdown' : 'Teks' };
    return { icon: 'file', cls: 'document', label: e ? e.toUpperCase() : 'File' };
  }
  const typeIcon = (it, extra) => { const k = kind(it); return `<span class="type-icon ${k.cls}${extra ? ' ' + extra : ''}">${icon(k.icon)}</span>`; };
  const contentUrl = (it, download) => `/api/files/${encodeURIComponent(it.id)}/content${download ? '?download=1' : ''}`;
  const thumbUrl = (it) => `/api/files/${encodeURIComponent(it.id)}/thumb`;
  /** Small images and SVGs are shown as-is; everything else gets a ~480 px browser-made thumbnail. */
  const THUMB_MIN_BYTES = 150 * 1024;
  const wantsThumb = (it) => it.type === 'file' && it.category === 'image' && !it.hasThumb && it.size > THUMB_MIN_BYTES && EXT(it.name) !== 'svg';
  function imgTag(it, alt) {
    if (it.hasThumb) return `<img src="${thumbUrl(it)}" alt="${alt}" loading="lazy" decoding="async">`;
    const backfill = wantsThumb(it) ? ` data-backfill="${esc(it.id)}"` : '';
    return `<img src="${contentUrl(it)}" alt="${alt}" loading="lazy" decoding="async"${backfill}>`;
  }
  const shareUrl = (it) => `${location.origin}/s/${it.shareToken}`;
  const get = (id) => S.items.get(id);

  // ---- derived index ---------------------------------------------------------------------------
  // "Is this item in the trash (itself or via a parent)?" and "how many children does this folder
  // have?" used to be answered by walking the whole item map on every render: O(n²) for big
  // drives. Both are now computed once in O(n) and cached until the item map changes.
  let derivedCache = null;
  function touch() { derivedCache = null; }
  function setItem(it) { S.items.set(it.id, it); touch(); }
  function setItems(list) { S.items = new Map(list.map((it) => [it.id, it])); touch(); }
  function removeItems(ids) { ids.forEach((id) => S.items.delete(id)); touch(); }
  function derived() {
    if (derivedCache) return derivedCache;
    const kids = new Map();
    const dead = new Map();
    const resolve = (it) => {
      const chain = [];
      let cur = it, res = false, guard = 0;
      while (cur && guard++ < 64) {
        if (dead.has(cur.id)) { res = dead.get(cur.id); break; }
        chain.push(cur);
        if (cur.trashed) { res = true; break; }
        cur = cur.parentId ? S.items.get(cur.parentId) : null;
      }
      for (const c of chain) dead.set(c.id, res);
      return res;
    };
    S.items.forEach((it) => {
      resolve(it);
      if (it.parentId && !it.trashed) kids.set(it.parentId, (kids.get(it.parentId) || 0) + 1);
    });
    derivedCache = { kids, dead };
    return derivedCache;
  }
  const inTrash = (it) => { const d = derived().dead.get(it.id); return d === undefined ? !!it.trashed : d; };
  const alive = (it) => it && !inTrash(it);
  const childCount = (id) => derived().kids.get(id) || 0;
  function pathOf(id) {
    const out = [];
    let cur = id ? get(id) : null;
    let guard = 0;
    while (cur && guard++ < 64) { out.unshift(cur); cur = cur.parentId ? get(cur.parentId) : null; }
    return out;
  }
  function locationName(it) { const p = it.parentId ? get(it.parentId) : null; return p ? p.name : 'Drive Saya'; }

  function computeVisible() {
    const all = Array.from(S.items.values());
    let list;
    const q = S.q.trim().toLowerCase();
    if (q) {
      list = all.filter((it) => alive(it) && (it.name.toLowerCase().includes(q) || (it.description || '').toLowerCase().includes(q)
        || (it.preview || '').toLowerCase().includes(q) || S.hits.has(it.id)));
    } else if (S.nav === 'drive') {
      list = all.filter((it) => (it.parentId || null) === S.folder && !it.trashed);
    } else if (S.nav === 'recent') {
      list = all.filter((it) => it.type === 'file' && alive(it)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 100);
    } else if (S.nav === 'starred') {
      list = all.filter((it) => it.starred && alive(it));
    } else if (S.nav === 'shared') {
      list = all.filter((it) => it.shared && alive(it));
    } else {
      list = all.filter((it) => it.trashed && !(it.parentId && get(it.parentId) && inTrash(get(it.parentId))));
    }
    if (S.filter !== 'all') list = list.filter((it) => (S.filter === 'folder' ? it.type === 'folder' : it.type === 'file' && it.category === S.filter));
    if (S.nav !== 'recent' || q) {
      const dir = S.dir === 'asc' ? 1 : -1;
      const key = S.sort;
      const coll = COLLATOR;
      list.sort((a, b) => {
        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
        let r = 0;
        if (key === 'name') r = coll.compare(a.name, b.name);
        else if (key === 'size') r = (a.size || 0) - (b.size || 0);
        else if (key === 'type') r = coll.compare(kind(a).label, kind(b).label) || coll.compare(a.name, b.name);
        else r = (a.updatedAt || 0) - (b.updatedAt || 0);
        return r * dir;
      });
    }
    S.visible = list;
    return list;
  }

  // ===================================================================== history (Back button)
  // Folders and views get real URLs (#/folder/<id>, #/starred …) so Back/Forward, reload and
  // bookmarks work. Every dialog and the mobile drawer also owns a history entry, so the Android
  // Back gesture closes the top-most overlay instead of leaving the app.
  // history.back() is asynchronous: pushes issued while our own "back" is still pending are queued
  // until its popstate arrives, otherwise they would be undone by it.
  const H = { ignore: 0, queue: [], timer: 0, sidebar: false, scroll: new Map() };
  const routeOf = () => (S.nav === 'drive' ? (S.folder ? '#/folder/' + encodeURIComponent(S.folder) : '#/') : '#/' + S.nav);
  const currentHash = () => location.hash || '#/';
  function parseRoute() {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    if (parts[0] === 'folder' && parts[1]) { try { return ['drive', decodeURIComponent(parts[1])]; } catch (_) { return ['drive', null]; } }
    if (['recent', 'starred', 'shared', 'trash'].includes(parts[0])) return [parts[0], null];
    return ['drive', null];
  }
  function histFlush() { H.ignore = 0; clearTimeout(H.timer); H.queue.splice(0).forEach((f) => f()); }
  function histRun(fn) { if (H.ignore > 0) H.queue.push(fn); else fn(); }
  function histBack(n) {
    if (!n) return;
    H.ignore++;
    clearTimeout(H.timer);
    H.timer = setTimeout(histFlush, 1000); // safety net in case the popstate never arrives
    history.go(-n);
  }
  function histPushOverlay() { histRun(() => history.pushState({ awdOverlay: 1 }, '', location.href)); }
  function syncRoute(reuseOverlay) {
    const h = routeOf();
    histRun(() => {
      if (reuseOverlay) {
        if (currentHash() === h) histBack(1); else history.replaceState({ awdRoute: 1 }, '', h);
      } else if (currentHash() !== h) history.pushState({ awdRoute: 1 }, '', h);
    });
  }
  function validFolder(id) { const f = id && get(id); return !!(f && f.type === 'folder' && !inTrash(f)); }
  window.addEventListener('popstate', () => {
    if (H.ignore > 0) { if (--H.ignore === 0) histFlush(); return; }
    if (menuEl) closeMenu();
    const top = Array.from(openDialogs).pop();
    if (top) { top.close(false, true); return; }
    if (H.sidebar) { H.sidebar = false; toggleSidebar(false, true); return; }
    if (!S.me || $('app').hidden) return;
    const [nav, folder] = parseRoute();
    if (folder && !validFolder(folder)) { history.replaceState(null, '', '#/'); navigate('drive', null, { fromHistory: true }); return; }
    navigate(nav, folder, { fromHistory: true });
  });

  // ===================================================================== boot & auth
  let authMode = 'login';

  async function boot() {
    window.__awdRenderTheme = renderThemeButton;
    bindAuth();
    bindApp();
    try {
      const [health, me] = await Promise.all([
        api('GET', '/api/health'),
        api('GET', '/api/auth/me').catch(() => null)
      ]);
      S.health = health;
      if (me) { setMe(me); await enterApp(); } else showAuth();
    } catch (err) {
      $('boot').innerHTML = `<div class="empty"><div class="empty-art">${icon('alert-triangle', 'icon-xl')}</div><h2>Server tidak dapat dihubungi</h2><p>${esc(err.message)}</p><div class="actions"><button class="btn btn-primary" id="retryBoot">Coba lagi</button></div></div>`;
      $('retryBoot').addEventListener('click', () => location.reload());
    }
  }

  function setMe(me) {
    S.me = me.user;
    S.used = me.usedBytes || 0;
    S.quota = me.quotaBytes || me.user.quotaBytes || 0;
    S.sessions = me.sessions || [];
  }

  function showAuth(note) {
    $('boot').hidden = true;
    $('app').hidden = true;
    $('auth').hidden = false;
    const h = S.health || {};
    if (h.setupRequired) setAuthMode('register');
    else setAuthMode('login');
    $('authTabs').hidden = !!h.setupRequired || !h.allowRegistration;
    const err = $('authError');
    if (note) { err.className = 'form-note'; err.innerHTML = icon('info', 'icon-sm') + `<span>${esc(note)}</span>`; err.hidden = false; }
    setTimeout(() => (authMode === 'register' && h.setupRequired ? $('authName') : $('authEmail')).focus(), 50);
  }

  function setAuthMode(mode) {
    authMode = mode;
    const setup = S.health && S.health.setupRequired;
    document.querySelectorAll('[data-auth-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.authMode === mode)));
    $('nameField').hidden = mode !== 'register';
    $('pwMeter').hidden = mode !== 'register';
    $('authPassword').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    $('authTitle').textContent = setup ? 'Siapkan server Anda' : mode === 'register' ? 'Buat akun baru' : 'Masuk ke drive Anda';
    $('authSubtitle').textContent = setup
      ? 'Buat akun administrator pertama. Akun ini dapat mengelola pengguna lain.'
      : mode === 'register' ? 'Daftar untuk mulai menyimpan file Anda.' : 'Selamat datang kembali. Masukkan email dan kata sandi Anda.';
    $('authSubmit').textContent = setup ? 'Buat akun admin' : mode === 'register' ? 'Daftar' : 'Masuk';
    $('authError').hidden = true;
  }

  function passwordScore(pw) {
    let s = 0;
    if (pw.length >= 8) s++;
    if (pw.length >= 12) s++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
    if (/\d/.test(pw)) s++;
    if (/[^A-Za-z0-9]/.test(pw)) s++;
    return Math.min(4, pw.length < 8 ? Math.min(s, 1) : s);
  }
  function bindStrength(input, meter, hint) {
    const labels = ['Terlalu pendek', 'Lemah', 'Cukup', 'Kuat', 'Sangat kuat'];
    const colors = ['var(--danger)', 'var(--danger)', 'var(--warning)', 'var(--success)', 'var(--success)'];
    input.addEventListener('input', () => {
      const sc = passwordScore(input.value);
      const bar = meter.querySelector('span');
      bar.style.width = input.value ? (sc + 1) * 20 + '%' : '0';
      bar.style.background = colors[sc];
      if (hint) hint.textContent = input.value ? labels[sc] + (sc < 3 ? ' — tambahkan huruf besar, angka, atau simbol.' : '') : 'Gunakan kombinasi huruf, angka, dan simbol.';
    });
  }

  function bindAuth() {
    document.querySelectorAll('[data-auth-mode]').forEach((b) => b.addEventListener('click', () => setAuthMode(b.dataset.authMode)));
    const pw = $('authPassword');
    $('togglePassword').addEventListener('click', (e) => {
      const show = pw.type === 'password';
      pw.type = show ? 'text' : 'password';
      e.currentTarget.setAttribute('aria-pressed', String(show));
      e.currentTarget.setAttribute('aria-label', show ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi');
      e.currentTarget.innerHTML = icon(show ? 'eye-off' : 'eye');
    });
    const caps = (e) => { if (e.getModifierState) $('capsHint').hidden = !e.getModifierState('CapsLock'); };
    pw.addEventListener('keydown', caps);
    pw.addEventListener('keyup', caps);
    bindStrength(pw, $('pwMeter'), $('pwHint'));

    $('authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('authError');
      err.hidden = true;
      const email = $('authEmail').value.trim();
      const password = pw.value;
      const name = $('authName').value.trim();
      const minLen = (S.health && S.health.minPasswordLength) || 8;
      const fail = (m, el) => { err.className = 'form-error'; err.innerHTML = icon('alert-circle', 'icon-sm') + `<span>${esc(m)}</span>`; err.hidden = false; if (el) el.focus(); };
      if (authMode === 'register' && !name) return fail('Nama wajib diisi.', $('authName'));
      if (!/^\S+@\S+\.\S+$/.test(email)) return fail('Masukkan alamat email yang valid.', $('authEmail'));
      if (password.length < minLen) return fail(`Kata sandi minimal ${minLen} karakter.`, pw);
      const btn = $('authSubmit');
      const label = btn.textContent;
      btn.disabled = true;
      btn.innerHTML = icon('loader', 'spin') + 'Memproses…';
      try {
        const data = authMode === 'register'
          ? await api('POST', '/api/auth/register', { name, email, password })
          : await api('POST', '/api/auth/login', { email, password });
        setMe(data);
        pw.value = '';
        if (S.health) S.health.setupRequired = false;
        await enterApp();
        toast(`Selamat datang, ${S.me.name.split(' ')[0]}!`, 'success');
      } catch (ex) {
        fail(ex.message, pw);
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    });
  }

  async function enterApp() {
    $('boot').hidden = true;
    $('auth').hidden = true;
    $('app').hidden = false;
    S.loading = true;
    renderAll();
    await refresh();
    S.loading = false;
    const [nav, folder] = parseRoute();
    if (folder && !validFolder(folder)) { S.nav = 'drive'; S.folder = null; history.replaceState(null, '', '#/'); }
    else { S.nav = nav; S.folder = folder; }
    renderAll();
  }

  function sessionExpired() {
    S.me = null;
    setItems([]);
    closeAllDialogs();
    showAuth('Sesi Anda telah berakhir. Silakan masuk kembali.');
  }

  async function logout() {
    try { await api('POST', '/api/auth/logout'); } catch (_) { /* ignore */ }
    S.me = null; setItems([]); S.sel.clear(); S.folder = null; S.nav = 'drive';
    closeAllDialogs();
    histRun(() => history.replaceState(null, '', location.pathname));
    showAuth();
  }

  async function refresh() {
    try {
      const data = await api('GET', '/api/items');
      setItems(data.items);
      S.used = data.usedBytes; S.quota = data.quotaBytes;
      S.sel.forEach((id) => { if (!S.items.has(id)) S.sel.delete(id); });
      if (S.folder && !S.items.has(S.folder)) { S.folder = null; histRun(() => history.replaceState(null, '', routeOf())); }
    } catch (err) {
      if (err.status !== 401) toast(err.message, 'error');
    }
  }

  // ===================================================================== rendering
  function renderAll() {
    computeVisible();
    renderNav();
    renderStorage();
    renderHead();
    renderItems();
    renderDetail();
    renderAccount();
    renderThemeButton();
  }

  function renderAccount() {
    if (!S.me) return;
    const initials = S.me.name.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase() || 'A';
    $('avatar').textContent = initials;
    $('accountBtn').title = `${S.me.name} (${S.me.email})`;
  }

  function renderThemeButton() {
    const t = prefs.get('theme', 'system');
    const btn = $('themeBtn');
    if (!btn) return;
    const name = { system: 'monitor', light: 'sun', dark: 'moon' }[t];
    btn.innerHTML = icon(name);
    btn.title = `Tema: ${{ system: 'Ikuti sistem', light: 'Terang', dark: 'Gelap' }[t]}`;
  }

  function renderNav() {
    document.querySelectorAll('.nav-item').forEach((b) => {
      if (b.dataset.nav === S.nav && !S.q) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    let starred = 0, shared = 0, trash = 0;
    S.items.forEach((it) => {
      if (it.trashed) { if (!(it.parentId && get(it.parentId) && inTrash(get(it.parentId)))) trash++; return; }
      if (inTrash(it)) return;
      if (it.starred) starred++;
      if (it.shared) shared++;
    });
    const set = (k, v) => { const el = document.querySelector(`[data-count="${k}"]`); if (el) el.textContent = v ? v : ''; };
    set('starred', starred); set('shared', shared); set('trash', trash);
  }

  function renderStorage() {
    const pct = S.quota ? Math.min(100, (S.used / S.quota) * 100) : 0;
    const meter = $('storageMeter');
    meter.className = 'meter' + (pct >= 98 ? ' full' : pct >= 85 ? ' warn' : '');
    meter.firstElementChild.style.width = Math.max(pct, S.used ? 1.5 : 0) + '%';
    $('storageText').textContent = `${fmtBytes(S.used)} dari ${fmtBytes(S.quota)}`;
    $('storagePct').textContent = pct < 1 && S.used ? '<1%' : Math.round(pct) + '%';
  }

  function renderHead() {
    const crumbs = $('crumbs');
    if (S.q.trim()) {
      crumbs.innerHTML = `<span class="crumb">Hasil untuk “${esc(S.q.trim())}”</span>`;
    } else if (S.nav === 'drive') {
      const trail = pathOf(S.folder);
      let html = `<button class="crumb" data-crumb="">Drive Saya</button>`;
      trail.forEach((f, i) => {
        html += icon('chevron-right', 'crumb-sep');
        html += i === trail.length - 1
          ? `<button class="crumb" data-crumb="${esc(f.id)}" data-folder-menu="${esc(f.id)}" title="${esc(f.name)}">${esc(f.name)} ${icon('chevron-down', 'icon-sm')}</button>`
          : `<button class="crumb" data-crumb="${esc(f.id)}" title="${esc(f.name)}">${esc(f.name)}</button>`;
      });
      crumbs.innerHTML = html;
    } else {
      crumbs.innerHTML = `<span class="crumb">${NAV_TITLES[S.nav]}</span>`;
    }

    const hasSel = S.sel.size > 0;
    $('toolbar').hidden = hasSel;
    const bar = $('selectionBar');
    bar.hidden = !hasSel;
    if (hasSel) renderSelectionBar(bar);
    $('main').classList.toggle('has-selection', hasSel);

    $('sortSelect').value = S.sort;
    $('sortSelect').hidden = S.nav === 'recent' && !S.q;
    $('sortDirBtn').hidden = S.nav === 'recent' && !S.q;
    $('sortDirBtn').title = S.dir === 'asc' ? 'Urutan naik' : 'Urutan turun';
    $('layoutBtn').innerHTML = icon(S.layout === 'grid' ? 'list' : 'layout-grid');
    $('layoutBtn').title = S.layout === 'grid' ? 'Tampilan daftar' : 'Tampilan grid';
    $('detailBtn').setAttribute('aria-pressed', String(S.detail));

    const chips = $('chips');
    let html = FILTERS.map(([key, label, ic]) => `<button class="chip" data-filter="${key}" aria-pressed="${S.filter === key}">${ic ? icon(ic) : ''}${label}</button>`).join('');
    if (S.nav === 'trash' && !S.q && S.visible.length) {
      const days = (S.health && S.health.trashRetentionDays) || 0;
      html += `<span class="count-label">${days ? `Dihapus otomatis setelah ${days} hari · ` : ''}</span><button class="btn btn-danger btn-sm" data-act="empty-trash">${icon('trash-2', 'icon-sm')}Kosongkan sampah</button>`;
    } else {
      html += `<span class="count-label">${plural(S.visible.length, 'item')}</span>`;
    }
    chips.innerHTML = html;
  }

  function selectedItems() { return Array.from(S.sel).map(get).filter(Boolean); }

  function renderSelectionBar(bar) {
    const items = selectedItems();
    const one = items.length === 1 ? items[0] : null;
    const btn = (act, ic, label) => `<button class="btn-icon" data-sel="${act}" aria-label="${label}" title="${label}">${icon(ic)}</button>`;
    let html = `${btn('clear', 'x', 'Batalkan pilihan (Esc)')}<span class="sel-count">${items.length} dipilih</span>`;
    if (S.nav === 'trash' && !S.q) {
      html += btn('restore', 'rotate-ccw', 'Pulihkan') + btn('delete', 'trash-2', 'Hapus permanen');
    } else {
      if (one) html += btn('share', 'share-2', 'Bagikan');
      if (items.some((i) => i.type === 'file')) html += btn('download', 'download', 'Unduh');
      html += btn('move', 'folder-input', 'Pindahkan');
      const allStar = items.every((i) => i.starred);
      html += btn(allStar ? 'unstar' : 'star', 'star', allStar ? 'Hapus bintang' : 'Beri bintang');
      if (one) html += btn('rename', 'pencil', 'Ganti nama (F2)');
      html += btn('trash', 'trash-2', 'Pindahkan ke sampah (Del)');
    }
    html += `<span class="spacer"></span>${btn('more', 'more-vertical', 'Aksi lainnya')}`;
    bar.innerHTML = html;
  }

  function skeleton() {
    const n = 8;
    if (S.layout === 'list') return `<div class="stack">${'<div class="skeleton" style="height:48px"></div>'.repeat(n)}</div>`;
    return `<div class="grid">${'<div class="skeleton" style="aspect-ratio:16/13"></div>'.repeat(n)}</div>`;
  }

  function emptyState() {
    const q = S.q.trim();
    const e = (ic, title, text, actions) => `<div class="empty"><div class="empty-art">${icon(ic, 'icon-xl')}</div><h2>${title}</h2><p>${text}</p>${actions ? `<div class="actions">${actions}</div>` : ''}</div>`;
    if (q) return e('search', 'Tidak ada hasil', `Tidak ditemukan file atau folder yang cocok dengan “${esc(q)}”. Coba kata kunci lain.`, `<button class="btn" data-act="clear-search">Hapus pencarian</button>`);
    if (S.filter !== 'all') return e('sliders', 'Tidak ada item jenis ini', 'Coba pilih filter lain atau tampilkan semua item.', `<button class="btn" data-act="clear-filter">Tampilkan semua</button>`);
    switch (S.nav) {
      case 'recent': return e('clock', 'Belum ada aktivitas', 'File yang baru Anda unggah atau ubah akan muncul di sini.');
      case 'starred': return e('star', 'Belum ada item berbintang', 'Tandai file atau folder penting dengan bintang agar mudah ditemukan. Tekan S pada item terpilih.');
      case 'shared': return e('link', 'Belum ada yang dibagikan', 'Buat tautan publik untuk membagikan file atau folder kepada siapa saja.');
      case 'trash': return e('trash-2', 'Sampah kosong', 'Item yang Anda hapus akan disimpan di sini sebelum dihapus permanen.');
      default:
        return e(S.folder ? 'folder-open' : 'upload-cloud', S.folder ? 'Folder ini kosong' : 'Mulai isi drive Anda',
          'Seret & lepas file ke sini, atau gunakan tombol di bawah.',
          `<button class="btn btn-primary" data-act="upload">${icon('upload')}Unggah file</button><button class="btn" data-act="new-folder">${icon('folder-plus')}Folder baru</button>`);
    }
  }

  function flagsHtml(it) {
    let f = '';
    if (it.shared) f += `<span title="Dibagikan via tautan">${icon('link')}</span>`;
    if (it.starred) f += `<span class="star-on" title="Berbintang">${icon('star')}</span>`;
    return f ? `<span class="flags">${f}</span>` : '';
  }

  function cardHtml(it) {
    const sel = S.sel.has(it.id);
    const tab = S.focus === it.id ? 0 : -1;
    const common = `role="option" aria-selected="${sel}" tabindex="${tab}" draggable="${S.nav === 'trash' ? 'false' : 'true'}" data-id="${esc(it.id)}"`;
    const check = `<span class="check" data-act="check">${icon('check')}</span>`;
    const more = `<button class="btn-icon sm more-btn" data-act="menu" aria-label="Aksi untuk ${esc(it.name)}" tabindex="-1">${icon('more-vertical')}</button>`;
    if (it.type === 'folder') {
      const n = childCount(it.id);
      return `<div class="card folder" ${common}>${check}<div class="card-body">${typeIcon(it)}<div class="grow"><div class="card-name truncate" title="${esc(it.name)}">${esc(it.name)}</div><div class="card-meta">${plural(n, 'item')}</div></div>${flagsHtml(it)}${more}</div></div>`;
    }
    let thumb;
    if (it.category === 'image') thumb = imgTag(it, '');
    else if (it.preview && isText(it)) thumb = `<pre class="snippet">${esc(it.preview)}</pre>`;
    else thumb = typeIcon(it);
    const meta = S.nav === 'trash' ? `Dihapus ${fmtDate(it.trashedAt)}` : `${fmtBytes(it.size)} · ${fmtDate(it.updatedAt)}`;
    return `<div class="card" ${common}>${check}<div class="card-thumb">${thumb}</div><div class="card-body">${typeIcon(it)}<div class="grow"><div class="card-name truncate" title="${esc(it.name)}">${esc(it.name)}</div><div class="card-meta truncate">${meta}</div></div>${flagsHtml(it)}${more}</div></div>`;
  }

  function rowHtml(it) {
    const sel = S.sel.has(it.id);
    const tab = S.focus === it.id ? 0 : -1;
    const date = S.nav === 'trash' ? fmtDate(it.trashedAt) : fmtDate(it.updatedAt);
    return `<div class="row" role="option" aria-selected="${sel}" tabindex="${tab}" draggable="${S.nav === 'trash' ? 'false' : 'true'}" data-id="${esc(it.id)}">
      <span class="check" data-act="check">${icon('check')}</span>
      <div class="row-name">${typeIcon(it)}<span class="truncate" title="${esc(it.name)}">${esc(it.name)}</span>${flagsHtml(it)}</div>
      <div class="row-cell col-loc">${esc(locationName(it))}</div>
      <div class="row-cell col-date">${date}</div>
      <div class="row-cell col-size">${it.type === 'folder' ? plural(childCount(it.id), 'item') : fmtBytes(it.size)}</div>
      <button class="btn-icon sm" data-act="menu" aria-label="Aksi untuk ${esc(it.name)}" tabindex="-1">${icon('more-vertical')}</button>
    </div>`;
  }

  let moreObserver = null;
  function renderItems() {
    const c = $('content');
    if (moreObserver) { moreObserver.disconnect(); moreObserver = null; }
    if (S.loading) { c.innerHTML = skeleton(); return; }
    const list = S.visible;
    if (!list.length) { c.innerHTML = emptyState(); return; }
    if (S.focus && !list.some((i) => i.id === S.focus)) S.focus = null;
    if (!S.focus) S.focus = list[0].id;
    const shown = list.slice(0, S.limit);
    let html;
    if (S.layout === 'list') {
      const arrow = (k) => (S.sort === k ? icon('chevron-down', S.dir === 'asc' ? 'icon-sm flip' : 'icon-sm') : '');
      html = `<div class="rows" role="listbox" aria-multiselectable="true" aria-label="Daftar item">
        <div class="row row-head" role="presentation"><span></span><button data-sort="name">Nama ${arrow('name')}</button><span class="col-loc">Lokasi</span><button class="col-date" data-sort="modified">${S.nav === 'trash' ? 'Dihapus' : 'Diubah'} ${arrow('modified')}</button><button class="col-size" data-sort="size">Ukuran ${arrow('size')}</button><span></span></div>
        ${shown.map(rowHtml).join('')}</div>`;
    } else {
      const folders = shown.filter((i) => i.type === 'folder');
      const files = shown.filter((i) => i.type !== 'folder');
      html = '';
      if (folders.length) html += `<h2 class="section-title">Folder</h2><div class="grid" role="listbox" aria-multiselectable="true" aria-label="Folder">${folders.map(cardHtml).join('')}</div>`;
      if (files.length) html += `<h2 class="section-title">File</h2><div class="grid" role="listbox" aria-multiselectable="true" aria-label="File">${files.map(cardHtml).join('')}</div>`;
    }
    if (list.length > S.limit) html += `<div class="load-more" id="loadMore"><button class="btn" data-act="more">Tampilkan lebih banyak (${list.length - S.limit} lagi)</button></div>`;
    c.innerHTML = html;
    const lm = $('loadMore');
    if (lm && 'IntersectionObserver' in window) {
      moreObserver = new IntersectionObserver((entries) => { if (entries[0].isIntersecting) { S.limit += 240; renderItems(); } }, { root: c, rootMargin: '400px' });
      moreObserver.observe(lm);
    }
  }

  function renderDetail() {
    const d = $('detail');
    d.hidden = !S.detail;
    if (!S.detail) return;
    const items = selectedItems();
    let it = items.length === 1 ? items[0] : null;
    if (!it && items.length === 0 && S.nav === 'drive' && S.folder) it = get(S.folder);
    let body;
    if (items.length > 1) {
      const size = items.reduce((a, b) => a + (b.size || 0), 0);
      body = `<div class="empty" style="padding:32px 8px"><div class="empty-art">${icon('check-square', 'icon-xl')}</div><h2>${items.length} item dipilih</h2><p>Total ${fmtBytes(size)}</p></div>`;
    } else if (!it) {
      body = `<div class="empty" style="padding:32px 8px"><div class="empty-art">${icon('info', 'icon-xl')}</div><h2>Pilih item</h2><p>Klik sebuah file atau folder untuk melihat detailnya di sini.</p></div>`;
    } else {
      const k = kind(it);
      const preview = it.category === 'image' ? imgTag(it, '') : typeIcon(it);
      const share = it.shared
        ? `<span class="badge primary">${icon('link', 'icon-sm')}Publik</span>${it.shareExpiresAt ? `<div class="hint">hingga ${fmtLong(it.shareExpiresAt)}</div>` : ''}`
        : '<span class="badge">Pribadi</span>';
      body = `<div class="detail-preview">${preview}</div>
        <div class="detail-title">${esc(it.name)}</div>
        <div class="detail-actions">
          <button class="btn btn-primary" data-detail="open">${icon(it.type === 'folder' ? 'folder-open' : 'eye')}Buka</button>
          ${it.type === 'file' ? `<button class="btn" data-detail="download">${icon('download')}Unduh</button>` : `<button class="btn" data-detail="share">${icon('share-2')}Bagikan</button>`}
        </div>
        <dl class="props">
          <dt>Jenis</dt><dd>${esc(k.label)}</dd>
          <dt>Ukuran</dt><dd>${it.type === 'folder' ? plural(childCount(it.id), 'item') : fmtBytes(it.size)}</dd>
          <dt>Lokasi</dt><dd>${esc(locationName(it))}</dd>
          <dt>Diubah</dt><dd>${fmtLong(it.updatedAt)}</dd>
          <dt>Dibuat</dt><dd>${fmtLong(it.createdAt)}</dd>
          <dt>Akses</dt><dd>${share}</dd>
        </dl>
        <div class="field"><label class="label" for="descInput">Deskripsi</label>
          <textarea class="textarea" id="descInput" maxlength="1000" placeholder="Tambahkan catatan untuk item ini…" data-id="${esc(it.id)}">${esc(it.description || '')}</textarea>
          <span class="hint">Tersimpan otomatis saat Anda selesai mengetik.</span></div>`;
    }
    d.innerHTML = `<div class="detail-head"><h2>Detail</h2><button class="btn-icon sm" data-detail="close" aria-label="Tutup panel detail">${icon('x')}</button></div><div class="detail-body">${body}</div>`;
  }

  // ===================================================================== selection & navigation
  function setSelection(ids, anchor) {
    S.sel = new Set(ids);
    if (anchor !== undefined) S.anchor = anchor;
    updateSelectionDom();
  }
  function updateSelectionDom() {
    document.querySelectorAll('#content [data-id]').forEach((el) => el.setAttribute('aria-selected', String(S.sel.has(el.dataset.id))));
    renderHead();
    renderDetail();
    if (S.sel.size) announce(`${S.sel.size} item dipilih`);
  }
  function setFocus(id, scroll) {
    S.focus = id;
    document.querySelectorAll('#content [data-id]').forEach((el) => { el.tabIndex = el.dataset.id === id ? 0 : -1; });
    const el = document.querySelector(`#content [data-id="${CSS.escape(id)}"]`);
    if (el) { el.focus({ preventScroll: !scroll }); if (scroll) el.scrollIntoView({ block: 'nearest' }); }
  }

  function navigate(nav, folder, opts) {
    opts = opts || {};
    H.scroll.set(routeOf(), $('content').scrollTop);
    if (H.scroll.size > 100) H.scroll.delete(H.scroll.keys().next().value);
    S.nav = nav;
    S.folder = nav === 'drive' ? folder || null : null;
    S.q = ''; $('search').value = ''; $('searchClear').hidden = true; $('searchHint').hidden = false;
    S.hits.clear();
    if (searchCtl) searchCtl.abort();
    S.sel.clear(); S.anchor = null; S.focus = null; S.limit = 240;
    S.filter = 'all';
    // Navigating from the mobile drawer re-uses the drawer's history entry for the new location.
    const reuse = H.sidebar && !opts.fromHistory;
    H.sidebar = false;
    toggleSidebar(false, true);
    renderAll();
    $('content').scrollTop = opts.fromHistory ? H.scroll.get(routeOf()) || 0 : 0;
    if (!opts.fromHistory) syncRoute(reuse);
  }

  function openItem(it) {
    if (!it) return;
    if (it.trashed) { toast('Pulihkan item ini terlebih dahulu untuk membukanya.', 'info'); return; }
    if (it.type === 'folder') navigate('drive', it.id);
    else openViewer(it);
  }

  function toggleSidebar(open, fromHistory) {
    const was = $('sidebar').classList.contains('open');
    $('sidebar').classList.toggle('open', open);
    $('sidebarBackdrop').classList.toggle('open', open);
    if (open && !was) { H.sidebar = true; histPushOverlay(); }
    else if (!open && was && H.sidebar && !fromHistory) { H.sidebar = false; histBack(1); }
  }

  // ===================================================================== actions
  async function patchItem(id, patch) {
    const data = await api('PATCH', `/api/items/${encodeURIComponent(id)}`, patch);
    setItem(data.item);
    return data.item;
  }

  // Applies the server's answer (changed items / removed ids) locally: no full re-download.
  async function bulk(action, ids, extra) {
    const r = await api('POST', '/api/items/bulk', Object.assign({ ids, action }, extra || {}));
    if (!Array.isArray(r.items)) { await refresh(); return r; }
    r.items.forEach((it) => S.items.set(it.id, it));
    if (r.removed && r.removed.length) r.removed.forEach((id) => { S.items.delete(id); S.sel.delete(id); });
    touch();
    if (typeof r.usedBytes === 'number') S.used = r.usedBytes;
    return r;
  }

  async function toggleStar(items) {
    const target = !items.every((i) => i.starred);
    items.forEach((i) => { i.starred = target; });
    renderAll();
    try { await bulk(target ? 'star' : 'unstar', items.map((i) => i.id)); }
    catch (err) { toast(err.message, 'error'); await refresh(); }
    renderAll();
    toast(target ? `${items.length > 1 ? items.length + ' item' : '“' + items[0].name + '”'} diberi bintang` : 'Bintang dihapus', 'success');
  }

  async function trashItems(items) {
    if (!items.length) return;
    const ids = items.map((i) => i.id);
    try {
      await bulk('trash', ids);
      S.sel.clear();
      renderAll();
      toast(items.length > 1 ? `${items.length} item dipindahkan ke sampah` : `“${items[0].name}” dipindahkan ke sampah`, 'info', 'Urungkan', async () => {
        await bulk('restore', ids); renderAll(); toast('Dipulihkan', 'success');
      });
    } catch (err) { toast(err.message, 'error'); }
  }

  async function restoreItems(items) {
    try {
      await bulk('restore', items.map((i) => i.id));
      S.sel.clear(); renderAll();
      toast(items.length > 1 ? `${items.length} item dipulihkan` : `“${items[0].name}” dipulihkan`, 'success');
    } catch (err) { toast(err.message, 'error'); }
  }

  async function deleteForever(items) {
    const ok = await confirmDlg({
      title: 'Hapus permanen?',
      message: items.length > 1 ? `${items.length} item akan dihapus selamanya dan tidak dapat dipulihkan.` : `“${esc(items[0].name)}” akan dihapus selamanya dan tidak dapat dipulihkan.`,
      okText: 'Hapus permanen', danger: true
    });
    if (!ok) return;
    try { await bulk('delete', items.map((i) => i.id)); S.sel.clear(); renderAll(); toast('Item dihapus permanen', 'success'); }
    catch (err) { toast(err.message, 'error'); }
  }

  async function emptyTrash() {
    const ok = await confirmDlg({ title: 'Kosongkan sampah?', message: 'Semua item di sampah akan dihapus selamanya. Tindakan ini tidak dapat dibatalkan.', okText: 'Kosongkan', danger: true });
    if (!ok) return;
    try { await api('DELETE', '/api/trash'); await refresh(); S.sel.clear(); renderAll(); toast('Sampah dikosongkan', 'success'); }
    catch (err) { toast(err.message, 'error'); }
  }

  async function moveItems(items, targetId) {
    const ids = items.map((i) => i.id).filter((id) => id !== targetId);
    if (!ids.length) return;
    const before = new Map(items.map((i) => [i.id, i.parentId || null]));
    if (items.every((i) => (i.parentId || null) === (targetId || null))) return;
    try {
      await bulk('move', ids, { parentId: targetId || null });
      S.sel.clear(); renderAll();
      const name = targetId ? (get(targetId) || {}).name : 'Drive Saya';
      toast(`${ids.length > 1 ? ids.length + ' item' : '“' + items[0].name + '”'} dipindahkan ke ${name}`, 'success', 'Urungkan', async () => {
        const groups = new Map();
        before.forEach((p, id) => { const k = p || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(id); });
        for (const [p, gids] of groups) await bulk('move', gids, { parentId: p || null });
        renderAll();
      });
    } catch (err) { toast(err.message, 'error'); }
  }

  function download(items) {
    const files = items.filter((i) => i.type === 'file');
    files.forEach((f, idx) => setTimeout(() => {
      const a = document.createElement('a');
      a.href = contentUrl(f, true);
      a.download = f.name;
      document.body.appendChild(a); a.click(); a.remove();
    }, idx * 350));
    if (files.length > 1) toast(`Mengunduh ${files.length} file…`, 'info');
  }

  async function renameItem(it) {
    const name = await promptDlg({ title: 'Ganti nama', label: 'Nama baru', value: it.name, okText: 'Simpan', selectStem: it.type === 'file' });
    if (name == null || name.trim() === '' || name === it.name) return;
    try { await patchItem(it.id, { name: name.trim() }); renderAll(); toast('Nama diperbarui', 'success'); }
    catch (err) { toast(err.message, 'error'); }
  }

  async function newFolder(parentId) {
    const name = await promptDlg({ title: 'Folder baru', label: 'Nama folder', value: 'Folder tanpa judul', okText: 'Buat' });
    if (!name || !name.trim()) return;
    try {
      const data = await api('POST', '/api/folders', { name: name.trim(), parentId: parentId || null });
      setItem(data.item);
      renderAll();
      setSelection([data.item.id], data.item.id);
      setFocus(data.item.id, true);
      toast(`Folder “${data.item.name}” dibuat`, 'success');
    } catch (err) { toast(err.message, 'error'); }
  }

  function newDoc(parentId) {
    const dlg = dialog({
      title: 'Dokumen baru',
      body: `<div class="field"><label class="label" for="docName">Nama dokumen</label><input class="input" id="docName" value="Catatan baru" maxlength="140"></div>
        <div class="field"><span class="label">Format</span><div class="seg" id="docFmt"><button type="button" data-fmt="md" aria-pressed="true">Markdown (.md)</button><button type="button" data-fmt="txt" aria-pressed="false">Teks biasa (.txt)</button></div></div>`,
      foot: `<button class="btn" data-close>Batal</button><button class="btn btn-primary" data-ok>${icon('file-plus')}Buat & buka</button>`,
      onOpen(el) {
        const input = el.querySelector('#docName');
        input.select();
        let fmt = 'md';
        el.querySelectorAll('[data-fmt]').forEach((b) => b.addEventListener('click', () => {
          fmt = b.dataset.fmt;
          el.querySelectorAll('[data-fmt]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        }));
        const submit = async () => {
          let name = input.value.trim() || 'Catatan baru';
          if (!/\.[a-z0-9]+$/i.test(name)) name += '.' + fmt;
          try {
            const data = await api('POST', '/api/docs', { name, content: fmt === 'md' ? `# ${name.replace(/\.[^.]+$/, '')}\n\n` : '', parentId: parentId || null });
            setItem(data.item);
            S.used = data.usedBytes;
            dlg.close();
            renderAll();
            openViewer(data.item, { edit: true });
          } catch (err) { toast(err.message, 'error'); }
        };
        el.querySelector('[data-ok]').addEventListener('click', submit);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      }
    });
  }

  // ===================================================================== dialogs
  const openDialogs = new Set();
  function dialog({ title, body, foot, size, onOpen, onClose, raw, label }) {
    const el = document.createElement('dialog');
    el.className = 'dlg' + (size ? ' dlg-' + size : '');
    el.setAttribute('aria-label', label || title || 'Dialog');
    el.innerHTML = raw || `<div class="dlg-head"><h2>${esc(title)}</h2><button class="btn-icon sm" data-close aria-label="Tutup">${icon('x')}</button></div>
      <div class="dlg-body">${body || ''}</div>${foot ? `<div class="dlg-foot">${foot}</div>` : ''}`;
    document.body.appendChild(el);
    let closed = false;
    const ctl = {
      el,
      beforeClose: null,
      hist: false,
      noHist: false,
      async close(force, fromHistory) {
        if (closed) return;
        if (!force && ctl.beforeClose && !(await ctl.beforeClose())) {
          if (fromHistory) histPushOverlay(); // Back was cancelled (e.g. unsaved edits): keep our entry
          return;
        }
        closed = true;
        openDialogs.delete(ctl);
        releaseMedia(el);
        el.close();
        el.remove();
        if (ctl.hist && !fromHistory && !ctl.noHist) histBack(1);
        if (onClose) onClose();
      }
    };
    el.addEventListener('cancel', (e) => { e.preventDefault(); ctl.close(); });
    el.addEventListener('mousedown', (e) => { el._downOnBackdrop = e.target === el; });
    el.addEventListener('click', (e) => {
      if (e.target === el && el._downOnBackdrop) ctl.close();
      if (e.target.closest('[data-close]')) ctl.close();
    });
    openDialogs.add(ctl);
    el.showModal();
    histPushOverlay();
    ctl.hist = true;
    if (onOpen) onOpen(el, ctl);
    return ctl;
  }
  function closeAllDialogs() {
    let n = 0;
    Array.from(openDialogs).forEach((d) => { if (d.hist) n++; d.noHist = true; d.close(true); });
    histBack(n);
    closeMenu();
  }
  /** Stops media and drops decoded images so a closed viewer frees its memory immediately. */
  function releaseMedia(root) {
    root.querySelectorAll('video, audio').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch (_) { /* ignore */ } });
    root.querySelectorAll('img').forEach((img) => { img.removeAttribute('src'); });
  }

  function confirmDlg({ title, message, okText, danger }) {
    return new Promise((resolve) => {
      let result = false;
      const d = dialog({
        title,
        body: `<p class="muted">${message}</p>`,
        foot: `<button class="btn" data-close>Batal</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(okText || 'OK')}</button>`,
        onOpen(el) { const ok = el.querySelector('[data-ok]'); ok.focus(); ok.addEventListener('click', () => { result = true; d.close(); }); },
        onClose() { resolve(result); }
      });
    });
  }

  function promptDlg({ title, label, value, okText, selectStem }) {
    return new Promise((resolve) => {
      let result = null;
      const d = dialog({
        title,
        body: `<div class="field"><label class="label" for="promptInput">${esc(label)}</label><input class="input" id="promptInput" value="${esc(value || '')}" maxlength="160" autocomplete="off"></div>`,
        foot: `<button class="btn" data-close>Batal</button><button class="btn btn-primary" data-ok>${esc(okText || 'OK')}</button>`,
        onOpen(el) {
          const input = el.querySelector('#promptInput');
          input.focus();
          const dot = (value || '').lastIndexOf('.');
          if (selectStem && dot > 0) input.setSelectionRange(0, dot); else input.select();
          const done = () => { result = input.value; d.close(); };
          el.querySelector('[data-ok]').addEventListener('click', done);
          input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } });
        },
        onClose() { resolve(result); }
      });
    });
  }

  // ===================================================================== context menus
  let menuEl = null;
  let menuReturnFocus = null;
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove();
    menuEl = null;
    if (menuReturnFocus && document.contains(menuReturnFocus)) menuReturnFocus.focus({ preventScroll: true });
    menuReturnFocus = null;
  }
  function openMenu(at, entries) {
    closeMenu();
    menuReturnFocus = document.activeElement;
    const m = document.createElement('div');
    m.className = 'menu';
    m.setAttribute('role', 'menu');
    const actions = [];
    m.innerHTML = entries.filter(Boolean).map((e) => {
      if (e === '-') return '<div class="menu-sep" role="separator"></div>';
      if (e.header) return e.header;
      if (e.section) return `<div class="menu-label">${esc(e.section)}</div>`;
      actions.push(e.run);
      const role = e.checked !== undefined ? 'menuitemradio' : 'menuitem';
      return `<button class="menu-item${e.danger ? ' danger' : ''}" role="${role}" ${e.checked !== undefined ? `aria-checked="${e.checked}"` : ''} data-mi="${actions.length - 1}">${icon(e.checked ? 'check' : e.icon || 'minus')}<span class="grow truncate">${esc(e.label)}</span>${e.kbd ? `<span class="kbd">${esc(e.kbd)}</span>` : ''}</button>`;
    }).join('');
    document.body.appendChild(m);
    menuEl = m;
    const r = m.getBoundingClientRect();
    let x, y;
    if (at instanceof Element) {
      const a = at.getBoundingClientRect();
      x = a.right - r.width; y = a.bottom + 6;
      if (x < 8) x = a.left;
      if (y + r.height > innerHeight - 8) y = a.top - r.height - 6;
    } else { x = at.x; y = at.y; if (x + r.width > innerWidth - 8) x = at.x - r.width; if (y + r.height > innerHeight - 8) y = innerHeight - r.height - 8; }
    m.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
    m.style.top = Math.max(8, y) + 'px';
    m.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mi]');
      if (!b) return;
      const fn = actions[Number(b.dataset.mi)];
      closeMenu();
      if (fn) fn();
    });
    m.addEventListener('keydown', (e) => {
      const items = Array.from(m.querySelectorAll('.menu-item'));
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
      else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(); }
    });
    const first = m.querySelector('.menu-item');
    if (first) first.focus({ preventScroll: true });
  }
  document.addEventListener('pointerdown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);
  window.addEventListener('resize', closeMenu);

  function itemMenuEntries(items) {
    const one = items.length === 1 ? items[0] : null;
    if (items.every((i) => i.trashed || inTrash(i))) {
      return [
        { icon: 'rotate-ccw', label: 'Pulihkan', run: () => restoreItems(items) },
        '-',
        { icon: 'trash-2', label: 'Hapus permanen', danger: true, kbd: 'Del', run: () => deleteForever(items) }
      ];
    }
    const files = items.filter((i) => i.type === 'file');
    const allStar = items.every((i) => i.starred);
    return [
      one && { icon: one.type === 'folder' ? 'folder-open' : 'eye', label: one.type === 'folder' ? 'Buka' : 'Pratinjau', kbd: 'Enter', run: () => openItem(one) },
      files.length && { icon: 'download', label: files.length > 1 ? `Unduh ${files.length} file` : 'Unduh', run: () => download(files) },
      '-',
      one && { icon: 'share-2', label: 'Bagikan…', run: () => openShare(one) },
      one && one.shared && { icon: 'copy', label: 'Salin tautan', run: () => copyText(shareUrl(one), 'Tautan disalin') },
      one && { icon: 'pencil', label: 'Ganti nama', kbd: 'F2', run: () => renameItem(one) },
      { icon: 'folder-input', label: 'Pindahkan ke…', run: () => openMovePicker(items) },
      { icon: 'star', label: allStar ? 'Hapus bintang' : 'Beri bintang', kbd: 'S', run: () => toggleStar(items) },
      one && { icon: 'info', label: 'Detail', kbd: 'I', run: () => { S.detail = true; prefs.set('detail', true); renderAll(); } },
      '-',
      { icon: 'trash-2', label: 'Pindahkan ke sampah', kbd: 'Del', danger: true, run: () => trashItems(items) }
    ];
  }

  function newMenuEntries() {
    const parent = S.nav === 'drive' ? S.folder : null;
    return [
      { icon: 'folder-plus', label: 'Folder baru', kbd: '⇧N', run: () => newFolder(parent) },
      { icon: 'file-plus', label: 'Dokumen teks baru', run: () => newDoc(parent) },
      '-',
      { icon: 'upload', label: 'Unggah file', kbd: 'U', run: () => pickFiles(false) },
      { icon: 'folder-up', label: 'Unggah folder', run: () => pickFiles(true) }
    ];
  }

  function accountMenu() {
    const t = prefs.get('theme', 'system');
    const setTheme = (v) => { prefs.set('theme', v); applyTheme(); renderThemeButton(); };
    openMenu($('accountBtn'), [
      { header: `<div class="menu-user"><span class="avatar">${esc($('avatar').textContent)}</span><div class="grow"><div class="truncate" style="font-weight:650">${esc(S.me.name)}</div><div class="hint truncate">${esc(S.me.email)}</div></div>${S.me.role === 'admin' ? '<span class="badge primary">Admin</span>' : ''}</div><div class="menu-sep"></div>` },
      { icon: 'settings', label: 'Setelan akun', run: () => openSettings('account') },
      { icon: 'shield', label: 'Keamanan & sesi', run: () => openSettings('security') },
      S.me.role === 'admin' && { icon: 'users', label: 'Kelola pengguna', run: () => openSettings('users') },
      '-',
      { section: 'Tema' },
      { label: 'Ikuti sistem', checked: t === 'system', run: () => setTheme('system') },
      { label: 'Terang', checked: t === 'light', run: () => setTheme('light') },
      { label: 'Gelap', checked: t === 'dark', run: () => setTheme('dark') },
      '-',
      { icon: 'keyboard', label: 'Pintasan keyboard', kbd: '?', run: openShortcuts },
      { icon: 'rocket', label: 'Pasang sendiri & tentang', run: () => openSettings('about') },
      '-',
      { icon: 'log-out', label: 'Keluar', danger: true, run: logout }
    ]);
  }

  // ===================================================================== move picker
  function openMovePicker(items) {
    const moving = new Set(items.map((i) => i.id));
    const blocked = (folder) => { let cur = folder; let g = 0; while (cur && g++ < 64) { if (moving.has(cur.id)) return true; cur = cur.parentId ? get(cur.parentId) : null; } return false; };
    let at = items.length === 1 ? items[0].parentId || null : S.folder;
    const d = dialog({
      title: items.length > 1 ? `Pindahkan ${items.length} item` : `Pindahkan “${items[0].name}”`,
      body: '<div id="mvBody"></div>',
      foot: `<button class="btn left" data-newf>${icon('folder-plus')}Folder baru</button><button class="btn" data-close>Batal</button><button class="btn btn-primary" data-ok>Pindahkan ke sini</button>`,
      onOpen(el) {
        const render = () => {
          const trail = pathOf(at);
          const folders = Array.from(S.items.values()).filter((f) => f.type === 'folder' && !f.trashed && (f.parentId || null) === at)
            .sort((a, b) => a.name.localeCompare(b.name, 'id', { numeric: true }));
          el.querySelector('#mvBody').innerHTML = `<div class="crumbs" style="font-size:15px;flex-wrap:wrap"><button class="crumb" data-go="">Drive Saya</button>${trail.map((f) => icon('chevron-right', 'crumb-sep') + `<button class="crumb" data-go="${esc(f.id)}">${esc(f.name)}</button>`).join('')}</div>
            <ul class="list-plain" style="max-height:340px;overflow:auto">${folders.length ? folders.map((f) => blocked(f)
              ? `<li class="tile" style="opacity:.5">${typeIcon(f)}<span class="grow truncate">${esc(f.name)}</span><span class="hint">item yang dipindah</span></li>`
              : `<li><button class="tile" style="width:100%" data-go="${esc(f.id)}">${typeIcon(f)}<span class="grow truncate" style="text-align:left">${esc(f.name)}</span>${icon('chevron-right', 'icon-sm')}</button></li>`).join('')
              : '<li class="hint" style="padding:12px">Tidak ada subfolder.</li>'}</ul>`;
          el.querySelector('[data-ok]').disabled = items.every((i) => (i.parentId || null) === at);
        };
        el.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); if (g) { at = g.dataset.go || null; render(); } });
        el.querySelector('[data-ok]').addEventListener('click', () => { d.close(); moveItems(items, at); });
        el.querySelector('[data-newf]').addEventListener('click', async () => {
          const name = await promptDlg({ title: 'Folder baru', label: 'Nama folder', value: 'Folder baru', okText: 'Buat' });
          if (!name) return;
          try { const r = await api('POST', '/api/folders', { name, parentId: at }); setItem(r.item); at = r.item.id; render(); }
          catch (err) { toast(err.message, 'error'); }
        });
        render();
      }
    });
  }

  // ===================================================================== share dialog
  function openShare(it) {
    const d = dialog({
      title: `Bagikan “${it.name}”`,
      body: '<div id="shBody" class="stack" style="gap:16px"></div>',
      foot: '<button class="btn btn-primary" data-close>Selesai</button>',
      onOpen(el) {
        const render = () => {
          const cur = get(it.id) || it;
          const exp = cur.shareExpiresAt;
          const expSel = !exp ? '0' : '';
          el.querySelector('#shBody').innerHTML = `
            <label class="switch"><input type="checkbox" id="shToggle" ${cur.shared ? 'checked' : ''}><span class="track"></span><span>Tautan publik ${cur.shared ? 'aktif' : 'nonaktif'}</span></label>
            ${cur.shared ? `
              <div class="code-box"><input id="shUrl" readonly value="${esc(shareUrl(cur))}" aria-label="Tautan berbagi"><button class="btn btn-primary" data-copy>${icon('copy')}Salin</button></div>
              <div class="field"><label class="label" for="shExp">Masa berlaku</label>
                <select class="select" id="shExp"><option value="" ${expSel === '' ? 'selected' : ''} hidden>${exp ? 'Hingga ' + esc(fmtLong(exp)) : ''}</option><option value="0" ${expSel === '0' ? 'selected' : ''}>Tidak pernah kedaluwarsa</option><option value="1">1 hari</option><option value="7">7 hari</option><option value="30">30 hari</option></select></div>
              <div class="form-note">${icon('globe', 'icon-sm')}<span>Siapa pun yang memiliki tautan dapat ${cur.type === 'folder' ? 'melihat isi folder dan mengunduh file di dalamnya' : 'melihat dan mengunduh file ini'}, tanpa perlu login.</span></div>
              <div class="row-actions"><a class="btn btn-sm" href="${esc(shareUrl(cur))}" target="_blank" rel="noopener noreferrer">${icon('external-link', 'icon-sm')}Buka tautan</a><button class="btn btn-sm" data-rotate>${icon('refresh-cw', 'icon-sm')}Buat tautan baru</button></div>`
              : `<p class="muted">Aktifkan untuk membuat tautan yang bisa dibuka siapa saja. Anda dapat menonaktifkannya kapan pun.</p>`}`;
        };
        el.addEventListener('change', async (e) => {
          try {
            if (e.target.id === 'shToggle') {
              await patchItem(it.id, { shared: e.target.checked });
              if (e.target.checked) toast('Tautan publik dibuat', 'success'); else toast('Tautan publik dinonaktifkan', 'info');
            } else if (e.target.id === 'shExp' && e.target.value !== '') {
              await patchItem(it.id, { shareExpiresDays: Number(e.target.value) });
              toast('Masa berlaku diperbarui', 'success');
            }
            render(); renderAll();
          } catch (err) { toast(err.message, 'error'); render(); }
        });
        el.addEventListener('click', async (e) => {
          if (e.target.closest('[data-copy]')) copyText(shareUrl(get(it.id)), 'Tautan disalin');
          if (e.target.closest('[data-rotate]')) {
            const ok = await confirmDlg({ title: 'Buat tautan baru?', message: 'Tautan lama akan langsung berhenti berfungsi.', okText: 'Buat tautan baru' });
            if (!ok) return;
            try { await patchItem(it.id, { rotateShareToken: true }); render(); toast('Tautan baru dibuat', 'success'); } catch (err) { toast(err.message, 'error'); }
          }
        });
        render();
      }
    });
    return d;
  }

  async function copyText(text, msg) {
    try { await navigator.clipboard.writeText(text); }
    catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (__) { /* ignore */ }
      ta.remove();
    }
    toast(msg || 'Disalin', 'success');
  }

  // ===================================================================== viewer & editor
  function renderMarkdown(src) {
    const lines = esc(src).split('\n');
    const inline = (s) => s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => (/^(https?:|mailto:|\/|#)/i.test(u) ? `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>` : t));
    let out = '';
    let list = null;
    let para = [];
    const flushPara = () => { if (para.length) { out += `<p>${inline(para.join(' '))}</p>`; para = []; } };
    const flushList = () => { if (list) { out += `</${list}>`; list = null; } };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^```/.test(l)) {
        flushPara(); flushList();
        const buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        out += `<pre><code>${buf.join('\n')}</code></pre>`;
        continue;
      }
      let m;
      if ((m = /^(#{1,3})\s+(.*)$/.exec(l))) { flushPara(); flushList(); out += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; continue; }
      if (/^(-{3,}|\*{3,})\s*$/.test(l)) { flushPara(); flushList(); out += '<hr>'; continue; }
      if ((m = /^&gt;\s?(.*)$/.exec(l))) { flushPara(); flushList(); out += `<blockquote>${inline(m[1])}</blockquote>`; continue; }
      if ((m = /^\s*[-*]\s+(.*)$/.exec(l))) { flushPara(); if (list !== 'ul') { flushList(); out += '<ul>'; list = 'ul'; } out += `<li>${inline(m[1])}</li>`; continue; }
      if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(l))) { flushPara(); if (list !== 'ol') { flushList(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; continue; }
      if (!l.trim()) { flushPara(); flushList(); continue; }
      flushList();
      para.push(l);
    }
    flushPara(); flushList();
    return out || '<p class="muted">Dokumen kosong.</p>';
  }

  function openViewer(start, opts) {
    opts = opts || {};
    let it = start;
    let mode = opts.edit ? 'edit' : isMarkdown(it) ? 'read' : 'edit';
    let original = '';
    let dirty = false;
    const files = () => S.visible.filter((x) => x.type === 'file');

    const d = dialog({
      size: 'xl',
      label: 'Pratinjau file',
      raw: '<div class="viewer"><div class="viewer-head" id="vHead"></div><div class="viewer-stage" id="vStage"></div></div>'
    });
    const el = d.el;
    d.beforeClose = async () => (!dirty ? true : confirmDlg({ title: 'Buang perubahan?', message: 'Perubahan yang belum disimpan akan hilang.', okText: 'Buang', danger: true }));

    const save = async () => {
      const ta = el.querySelector('#vText');
      if (!ta) return;
      const btn = el.querySelector('[data-v="save"]');
      if (btn) { btn.disabled = true; btn.innerHTML = icon('loader', 'spin') + 'Menyimpan…'; }
      try {
        let data;
        try {
          data = await api('PUT', contentUrl(it), { content: ta.value, baseUpdatedAt: it.updatedAt });
        } catch (err) {
          if (err.status !== 409) throw err;
          const overwrite = await confirmDlg({
            title: 'Dokumen diubah di tempat lain',
            message: 'Versi yang lebih baru sudah disimpan (dari tab atau perangkat lain) setelah Anda membuka dokumen ini. Timpa dengan versi Anda? Pilih <b>Batal</b> untuk tetap mengedit dan menyalin perubahan Anda lebih dulu.',
            okText: 'Timpa versi itu', danger: true
          });
          if (!overwrite) { renderHeadBar(); return; }
          data = await api('PUT', contentUrl(it), { content: ta.value });
        }
        setItem(data.item);
        S.used = data.usedBytes;
        it = data.item;
        original = ta.value; dirty = false;
        renderHeadBar();
        renderAll();
        toast('Perubahan disimpan', 'success');
      } catch (err) { toast(err.message, 'error'); renderHeadBar(); }
    };

    function renderHeadBar() {
      const list = files();
      const idx = list.findIndex((x) => x.id === it.id);
      const k = kind(it);
      const canEdit = isText(it) && it.size <= 2 * 1024 * 1024;
      el.querySelector('#vHead').innerHTML = `${typeIcon(it)}<div class="grow"><div class="viewer-title truncate">${esc(it.name)}</div><div class="hint">${esc(k.label)} · ${fmtBytes(it.size)} · ${fmtDate(it.updatedAt)}${dirty ? ' · <span class="dirty-dot"></span> Belum disimpan' : ''}</div></div>
        ${canEdit && isMarkdown(it) ? `<div class="seg hide-mobile"><button data-v="read" aria-pressed="${mode === 'read'}">${icon('eye', 'icon-sm')}Baca</button><button data-v="edit" aria-pressed="${mode === 'edit'}">${icon('pencil', 'icon-sm')}Edit</button></div>` : ''}
        ${canEdit && mode === 'edit' ? `<button class="btn btn-primary btn-sm" data-v="save" ${dirty ? '' : 'disabled'} title="Simpan (${MOD}+S)">${icon('save', 'icon-sm')}Simpan</button>` : ''}
        <button class="btn-icon" data-v="share" aria-label="Bagikan" title="Bagikan">${icon('share-2')}</button>
        <button class="btn-icon" data-v="download" aria-label="Unduh" title="Unduh">${icon('download')}</button>
        <button class="btn-icon" data-v="close" aria-label="Tutup" title="Tutup (Esc)">${icon('x')}</button>`;
      const stage = el.querySelector('#vStage');
      stage.querySelectorAll('.viewer-nav').forEach((n) => n.remove());
      if (idx > 0) stage.insertAdjacentHTML('beforeend', `<button class="btn-icon viewer-nav prev" data-v="prev" aria-label="Sebelumnya">${icon('chevron-left')}</button>`);
      if (idx >= 0 && idx < list.length - 1) stage.insertAdjacentHTML('beforeend', `<button class="btn-icon viewer-nav next" data-v="next" aria-label="Berikutnya">${icon('chevron-right')}</button>`);
    }

    async function renderStage() {
      const stage = el.querySelector('#vStage');
      releaseMedia(stage);
      dirty = false;
      const k = kind(it);
      const url = contentUrl(it);
      const ext = EXT(it.name);
      if (it.category === 'image') stage.innerHTML = `<img src="${url}" alt="${esc(it.name)}">`;
      else if (k.label === 'Video' && ['mp4', 'webm', 'm4v', 'mov', 'ogv'].includes(ext)) stage.innerHTML = `<video src="${url}" controls preload="metadata"></video>`;
      else if (k.label === 'Audio' && ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac'].includes(ext)) stage.innerHTML = `<audio src="${url}" controls preload="metadata"></audio>`;
      else if (ext === 'pdf') stage.innerHTML = `<iframe src="${url}" title="${esc(it.name)}"></iframe>`;
      else if (isText(it) && it.size <= 2 * 1024 * 1024) {
        stage.innerHTML = `<div class="empty">${icon('loader', 'spin icon-lg')}</div>`;
        try {
          const res = await fetch(url, { credentials: 'same-origin' });
          if (!res.ok) throw new Error('Gagal memuat file.');
          original = await res.text();
        } catch (err) { stage.innerHTML = `<div class="empty"><h2>Gagal memuat</h2><p>${esc(err.message)}</p></div>`; return; }
        if (mode === 'read' && isMarkdown(it)) {
          stage.innerHTML = `<article class="md">${renderMarkdown(original)}</article>`;
        } else {
          stage.innerHTML = `<div class="editor"><textarea id="vText" spellcheck="false" aria-label="Isi dokumen">${esc(original)}</textarea>
            <div class="editor-bar"><span id="vCount"></span><span class="grow"></span><span>${MOD}+S untuk menyimpan</span></div></div>`;
          const ta = stage.querySelector('#vText');
          const count = () => { stage.querySelector('#vCount').textContent = `${ta.value.split('\n').length.toLocaleString('id-ID')} baris · ${ta.value.length.toLocaleString('id-ID')} karakter`; };
          count();
          ta.addEventListener('input', () => {
            count();
            const now = ta.value !== original;
            if (now !== dirty) { dirty = now; renderHeadBar(); }
          });
          ta.addEventListener('keydown', (e) => {
            if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText('  ', s, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
          });
          if (opts.edit) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); opts.edit = false; }
        }
      } else {
        stage.innerHTML = `<div class="empty"><div class="empty-art">${icon(k.icon, 'icon-xl')}</div><h2>Pratinjau tidak tersedia</h2><p>File ${esc(k.label)} ini tidak dapat ditampilkan di browser. Unduh untuk membukanya di perangkat Anda.</p><div class="actions"><button class="btn btn-primary" data-v="download">${icon('download')}Unduh (${fmtBytes(it.size)})</button></div></div>`;
      }
      renderHeadBar();
    }

    async function go(delta) {
      const list = files();
      const idx = list.findIndex((x) => x.id === it.id);
      const next = list[idx + delta];
      if (!next) return;
      if (dirty && !(await confirmDlg({ title: 'Buang perubahan?', message: 'Perubahan yang belum disimpan akan hilang.', okText: 'Buang', danger: true }))) return;
      it = next;
      mode = isMarkdown(it) ? 'read' : 'edit';
      setSelection([it.id], it.id);
      renderStage();
    }

    el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      const v = b.dataset.v;
      if (v === 'close') d.close();
      else if (v === 'download') download([it]);
      else if (v === 'share') openShare(it);
      else if (v === 'save') save();
      else if (v === 'prev') go(-1);
      else if (v === 'next') go(1);
      else if ((v === 'read' || v === 'edit') && v !== mode) {
        if (dirty && v === 'read') { original = el.querySelector('#vText').value; }
        mode = v;
        const keep = dirty ? el.querySelector('#vText') && el.querySelector('#vText').value : null;
        await renderStage();
        if (keep != null && el.querySelector('#vText')) { el.querySelector('#vText').value = keep; }
      }
    });
    el.addEventListener('keydown', (e) => {
      const inText = e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT';
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (dirty) save(); return; }
      if (inText) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    });
    renderStage();
  }

  // ===================================================================== settings
  function parseUA(ua) {
    ua = ua || '';
    const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|wget|node|python/i.test(ua) ? 'Klien API' : 'Peramban';
    const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
    return { label: browser + (os ? ' di ' + os : ''), mobile: /Android|iPhone|iPad|Mobile/.test(ua) };
  }

  function openSettings(tab) {
    const tabs = [
      ['account', 'user', 'Akun'], ['security', 'shield', 'Keamanan'], ['appearance', 'monitor', 'Tampilan'],
      S.me.role === 'admin' ? ['users', 'users', 'Pengguna'] : null, ['about', 'rocket', 'Pasang & tentang']
    ].filter(Boolean);
    let current = tabs.some((t) => t[0] === tab) ? tab : 'account';
    const d = dialog({
      size: 'lg',
      label: 'Setelan',
      raw: `<div class="dlg-head"><h2>Setelan</h2><button class="btn-icon sm" data-close aria-label="Tutup">${icon('x')}</button></div>
        <div class="dlg-tabs" role="tablist">${tabs.map(([k, ic, l]) => `<button role="tab" data-tab="${k}">${icon(ic)}${l}</button>`).join('')}</div>
        <div class="dlg-body" id="setBody" role="tabpanel"></div>`
    });
    const el = d.el;
    const body = el.querySelector('#setBody');

    const panels = {
      account() {
        const pct = S.quota ? Math.min(100, (S.used / S.quota) * 100) : 0;
        body.innerHTML = `<div class="dlg-panel stack" style="gap:20px">
          <div class="tile"><span class="avatar lg">${esc($('avatar').textContent)}</span><div class="grow"><div class="tile-title" style="font-size:16px">${esc(S.me.name)}</div><div class="hint">${esc(S.me.email)}</div></div><span class="badge ${S.me.role === 'admin' ? 'primary' : ''}">${S.me.role === 'admin' ? 'Administrator' : 'Pengguna'}</span></div>
          <form class="stack" id="nameForm"><div class="field"><label class="label" for="setName">Nama tampilan</label><input class="input" id="setName" value="${esc(S.me.name)}" maxlength="80" required></div>
          <div><button class="btn btn-primary" type="submit">Simpan nama</button></div></form>
          <div class="divider"></div>
          <div class="stack"><div class="label">Penyimpanan</div><div class="meter"><span class="fill" style="width:${Math.max(pct, 1)}%"></span></div><div class="hint">${fmtBytes(S.used)} dari ${fmtBytes(S.quota)} terpakai (${Math.round(pct)}%)</div></div>
        </div>`;
        body.querySelector('#nameForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          try { const r = await api('PATCH', '/api/auth/me', { name: body.querySelector('#setName').value }); S.me = Object.assign(S.me, r.user); renderAccount(); panels.account(); toast('Nama diperbarui', 'success'); }
          catch (err) { toast(err.message, 'error'); }
        });
      },
      async security() {
        body.innerHTML = `<div class="dlg-panel stack" style="gap:20px">
          <form class="stack" id="pwForm" autocomplete="off">
            <div class="label" style="font-size:16px">Ganti kata sandi</div>
            <div class="field"><label class="label" for="pwCur">Kata sandi saat ini</label><input class="input" id="pwCur" type="password" autocomplete="current-password" required></div>
            <div class="field"><label class="label" for="pwNew">Kata sandi baru</label><input class="input" id="pwNew" type="password" autocomplete="new-password" minlength="8" required>
              <div class="strength" id="pwNewMeter"><span></span></div><span class="hint" id="pwNewHint">Minimal 8 karakter.</span></div>
            <div class="field"><label class="label" for="pwNew2">Ulangi kata sandi baru</label><input class="input" id="pwNew2" type="password" autocomplete="new-password" required></div>
            <div class="form-error" id="pwErr" hidden></div>
            <div><button class="btn btn-primary" type="submit">${icon('key')}Perbarui kata sandi</button></div>
            <span class="hint">Setelah diganti, semua perangkat lain akan otomatis keluar.</span>
          </form>
          <div class="divider"></div>
          <div class="stack"><div class="row-actions"><div class="label grow" style="font-size:16px">Sesi aktif</div><button class="btn btn-sm btn-danger" data-logout-others>${icon('log-out', 'icon-sm')}Keluarkan perangkat lain</button></div>
          <ul class="list-plain" id="sessList"><li class="hint">Memuat…</li></ul></div>
        </div>`;
        bindStrength(body.querySelector('#pwNew'), body.querySelector('#pwNewMeter'), body.querySelector('#pwNewHint'));
        body.querySelector('#pwForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const err = body.querySelector('#pwErr');
          err.hidden = true;
          const a = body.querySelector('#pwNew').value, b = body.querySelector('#pwNew2').value;
          if (a !== b) { err.textContent = 'Konfirmasi kata sandi tidak cocok.'; err.hidden = false; return; }
          try {
            await api('POST', '/api/auth/password', { currentPassword: body.querySelector('#pwCur').value, newPassword: a });
            toast('Kata sandi diperbarui. Perangkat lain telah dikeluarkan.', 'success');
            panels.security();
          } catch (ex) { err.textContent = ex.message; err.hidden = false; }
        });
        body.querySelector('[data-logout-others]').addEventListener('click', async () => {
          try { const r = await api('POST', '/api/auth/logout-others'); toast(`${r.revoked} sesi lain dikeluarkan`, 'success'); panels.security(); }
          catch (err) { toast(err.message, 'error'); }
        });
        try {
          const me = await api('GET', '/api/auth/me');
          body.querySelector('#sessList').innerHTML = me.sessions.map((s) => {
            const ua = parseUA(s.userAgent);
            return `<li class="tile">${icon(ua.mobile ? 'smartphone' : 'laptop')}<div class="grow"><div class="tile-title">${esc(ua.label)} ${s.current ? '<span class="badge success">Perangkat ini</span>' : ''}</div><div class="hint">${esc(s.ip || '—')} · aktif ${fmtDate(s.lastSeen)}</div></div></li>`;
          }).join('') || '<li class="hint">Tidak ada sesi.</li>';
        } catch (_) { /* ignore */ }
      },
      appearance() {
        const seg = (key, opts, val) => `<div class="seg" data-pref="${key}">${opts.map(([v, l, ic]) => `<button type="button" data-val="${v}" aria-pressed="${val === v}">${ic ? icon(ic, 'icon-sm') : ''}${l}</button>`).join('')}</div>`;
        body.innerHTML = `<div class="dlg-panel stack" style="gap:22px">
          <div class="field"><span class="label">Tema</span>${seg('theme', [['system', 'Sistem', 'monitor'], ['light', 'Terang', 'sun'], ['dark', 'Gelap', 'moon']], prefs.get('theme', 'system'))}<span class="hint">"Sistem" mengikuti pengaturan perangkat Anda secara otomatis.</span></div>
          <div class="field"><span class="label">Kepadatan tampilan</span>${seg('density', [['comfortable', 'Nyaman', 'rows'], ['compact', 'Ringkas', 'list']], prefs.get('density', 'comfortable'))}<span class="hint">Ringkas menampilkan lebih banyak item di layar.</span></div>
          <div class="field"><span class="label">Tampilan file</span>${seg('layout', [['grid', 'Grid', 'layout-grid'], ['list', 'Daftar', 'list']], S.layout)}</div>
        </div>`;
        body.querySelectorAll('[data-pref]').forEach((g) => g.addEventListener('click', (e) => {
          const b = e.target.closest('[data-val]');
          if (!b) return;
          const key = g.dataset.pref;
          g.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
          if (key === 'layout') { S.layout = b.dataset.val; prefs.set('layout', S.layout); }
          else { prefs.set(key, b.dataset.val); applyTheme(); }
          renderAll();
        }));
      },
      async users() {
        body.innerHTML = `<div class="dlg-panel stack"><div class="row-actions"><div class="grow hint">Kelola akun yang dapat mengakses server ini.</div><button class="btn btn-primary btn-sm" data-add-user>${icon('user-plus', 'icon-sm')}Tambah pengguna</button></div><div id="userTable" class="hint">Memuat…</div></div>`;
        body.querySelector('[data-add-user]').addEventListener('click', () => openUserForm(() => panels.users()));
        try {
          const r = await api('GET', '/api/admin/users');
          body.querySelector('#userTable').outerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Pengguna</th><th>Peran</th><th>Penyimpanan</th><th>Status</th><th></th></tr></thead><tbody>
            ${r.users.map((u) => {
              const pct = u.quotaBytes ? Math.min(100, (u.usedBytes / u.quotaBytes) * 100) : 0;
              return `<tr><td><div style="font-weight:600">${esc(u.name)}${u.id === S.me.id ? ' <span class="badge">Anda</span>' : ''}</div><div class="hint">${esc(u.email)}</div></td>
                <td><span class="badge ${u.role === 'admin' ? 'primary' : ''}">${u.role === 'admin' ? 'Admin' : 'Pengguna'}</span></td>
                <td style="min-width:150px"><div class="meter" style="height:6px"><span class="fill" style="width:${Math.max(pct, 1)}%"></span></div><div class="hint">${fmtBytes(u.usedBytes)} / ${fmtBytes(u.quotaBytes)}</div></td>
                <td>${u.disabled ? '<span class="badge danger">Nonaktif</span>' : '<span class="badge success">Aktif</span>'}</td>
                <td><button class="btn-icon sm" data-user="${esc(u.id)}" aria-label="Aksi pengguna">${icon('more-vertical')}</button></td></tr>`;
            }).join('')}</tbody></table></div>`;
          body.querySelectorAll('[data-user]').forEach((b) => b.addEventListener('click', () => {
            const u = r.users.find((x) => x.id === b.dataset.user);
            const self = u.id === S.me.id;
            const patchU = async (p, msg) => { try { await api('PATCH', `/api/admin/users/${u.id}`, p); toast(msg, 'success'); panels.users(); } catch (err) { toast(err.message, 'error'); } };
            openMenu(b, [
              { icon: 'database', label: 'Ubah kuota…', run: async () => {
                const v = await promptDlg({ title: `Kuota untuk ${u.name}`, label: 'Kuota (GB)', value: String(Math.round((u.quotaBytes / 1073741824) * 100) / 100), okText: 'Simpan' });
                if (v == null) return;
                const gb = parseFloat(String(v).replace(',', '.'));
                if (!(gb > 0)) { toast('Masukkan angka yang valid', 'error'); return; }
                patchU({ quotaMb: Math.round(gb * 1024) }, 'Kuota diperbarui');
              } },
              !self && { icon: 'shield', label: u.role === 'admin' ? 'Jadikan pengguna biasa' : 'Jadikan admin', run: () => patchU({ role: u.role === 'admin' ? 'user' : 'admin' }, 'Peran diperbarui') },
              { icon: 'key', label: 'Atur ulang kata sandi…', run: async () => {
                const v = await promptDlg({ title: `Kata sandi baru untuk ${u.name}`, label: 'Kata sandi baru (min. 8 karakter)', value: '', okText: 'Simpan' });
                if (v) patchU({ password: v }, 'Kata sandi diatur ulang; sesi pengguna dikeluarkan');
              } },
              !self && { icon: u.disabled ? 'check-circle' : 'lock', label: u.disabled ? 'Aktifkan akun' : 'Nonaktifkan akun', run: () => patchU({ disabled: !u.disabled }, u.disabled ? 'Akun diaktifkan' : 'Akun dinonaktifkan') },
              !self && '-',
              !self && { icon: 'trash-2', label: 'Hapus pengguna & semua filenya', danger: true, run: async () => {
                const ok = await confirmDlg({ title: `Hapus ${u.name}?`, message: `Akun ${esc(u.email)} beserta <b>${fmtBytes(u.usedBytes)}</b> file miliknya akan dihapus permanen.`, okText: 'Hapus pengguna', danger: true });
                if (!ok) return;
                try { await api('DELETE', `/api/admin/users/${u.id}`); toast('Pengguna dihapus', 'success'); panels.users(); } catch (err) { toast(err.message, 'error'); }
              } }
            ]);
          }));
        } catch (err) { body.querySelector('#userTable').textContent = err.message; }
      },
      about() {
        const repo = 'https://github.com/adisaputra7/awandrive';
        const cmd = (title, c, note) => `<div class="stack" style="gap:6px"><div class="label">${title}</div><div class="code-box"><code>${esc(c)}</code><button class="btn btn-sm" data-copy-cmd="${esc(c)}">${icon('copy', 'icon-sm')}Salin</button></div>${note ? `<span class="hint">${note}</span>` : ''}</div>`;
        body.innerHTML = `<div class="dlg-panel stack" style="gap:20px">
          <div class="tile"><span class="brand-mark">${icon('cloud')}</span><div class="grow"><div class="tile-title" style="font-size:16px">AwanDrive ${esc((S.health && S.health.version) || '')}</div><div class="hint">Cloud drive pribadi · satu file biner · open source (MIT)</div></div><a class="btn btn-sm" href="${repo}" target="_blank" rel="noopener noreferrer">${icon('external-link', 'icon-sm')}GitHub</a></div>
          <div class="label" style="font-size:16px">Pasang di perangkat Anda sendiri</div>
          ${cmd('Server Linux / VPS (1 perintah, dengan HTTPS otomatis bila memakai domain)', 'curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash -s -- drive.domainanda.com')}
          ${cmd('Docker', 'git clone https://github.com/adisaputra7/awandrive.git && cd awandrive && docker compose up -d --build')}
          <div class="stack" style="gap:6px"><div class="label">PC / Laptop (Windows, macOS, Linux)</div><span class="hint">Unduh file untuk sistem operasi Anda di halaman <a href="${repo}/releases/latest" target="_blank" rel="noopener noreferrer">Releases</a>, jalankan <code>awandrive</code> (atau klik dua kali <code>awandrive.exe</code>), lalu buka http://localhost:3000.</span></div>
          <a class="btn" href="${repo}#readme" target="_blank" rel="noopener noreferrer">${icon('book-open')}Baca dokumentasi lengkap</a>
        </div>`;
        body.querySelectorAll('[data-copy-cmd]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copyCmd, 'Perintah disalin')));
      }
    };

    const show = (k) => {
      current = k;
      el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === k)));
      panels[k]();
    };
    el.querySelector('.dlg-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
    show(current);
    return d;
  }

  function openUserForm(done) {
    const d = dialog({
      title: 'Tambah pengguna',
      body: `<form class="stack" id="uf" autocomplete="off">
        <div class="field"><label class="label" for="ufName">Nama</label><input class="input" id="ufName" required maxlength="80"></div>
        <div class="field"><label class="label" for="ufEmail">Email</label><input class="input" id="ufEmail" type="email" required></div>
        <div class="field"><label class="label" for="ufPw">Kata sandi awal</label><input class="input" id="ufPw" type="text" minlength="8" required><span class="hint">Bagikan dengan aman. Pengguna dapat menggantinya di Setelan → Keamanan.</span></div>
        <div class="field"><label class="label" for="ufQuota">Kuota (GB)</label><input class="input" id="ufQuota" type="number" min="0.01" step="0.5" value="${Math.round((S.health && S.health.defaultQuotaMB ? S.health.defaultQuotaMB / 1024 : 5) * 100) / 100}"></div>
        <label class="switch"><input type="checkbox" id="ufAdmin"><span class="track"></span><span>Jadikan administrator</span></label>
        <div class="form-error" id="ufErr" hidden></div></form>`,
      foot: `<button class="btn" data-close>Batal</button><button class="btn btn-primary" data-ok>${icon('user-plus')}Buat akun</button>`,
      onOpen(el) {
        const pw = el.querySelector('#ufPw');
        const bytes = new Uint8Array(9); crypto.getRandomValues(bytes);
        pw.value = btoa(String.fromCharCode.apply(null, bytes)).replace(/[+/=]/g, 'x');
        el.querySelector('#ufName').focus();
        el.querySelector('[data-ok]').addEventListener('click', async () => {
          const err = el.querySelector('#ufErr');
          err.hidden = true;
          try {
            await api('POST', '/api/admin/users', {
              name: el.querySelector('#ufName').value, email: el.querySelector('#ufEmail').value, password: pw.value,
              role: el.querySelector('#ufAdmin').checked ? 'admin' : 'user',
              quotaMb: Math.round(parseFloat(el.querySelector('#ufQuota').value || '5') * 1024)
            });
            d.close(); toast('Pengguna dibuat', 'success'); done();
          } catch (ex) { err.textContent = ex.message; err.hidden = false; }
        });
      }
    });
  }

  function openStorage() {
    const cats = { folder: 0, document: 0, image: 0, media: 0, data: 0 };
    let trash = 0;
    const largest = [];
    S.items.forEach((it) => {
      if (it.type !== 'file') return;
      if (inTrash(it)) { trash += it.size; return; }
      cats[it.category] = (cats[it.category] || 0) + it.size;
      largest.push(it);
    });
    largest.sort((a, b) => b.size - a.size);
    const pct = S.quota ? Math.min(100, (S.used / S.quota) * 100) : 0;
    const bar = (cls, ic, label, val) => `<div class="cat-bar"><span class="type-icon ${cls}">${icon(ic)}</span><span>${label}</span><span class="hint">${fmtBytes(val)}</span><div class="meter"><span class="fill" style="width:${S.used ? Math.max((val / S.used) * 100, val ? 1 : 0) : 0}%"></span></div></div>`;
    const d = dialog({
      title: 'Penyimpanan',
      body: `<div class="stack"><div><span class="big-number">${fmtBytes(S.used)}</span> <span class="muted">dari ${fmtBytes(S.quota)}</span></div>
        <div class="meter ${pct >= 98 ? 'full' : pct >= 85 ? 'warn' : ''}"><span class="fill" style="width:${Math.max(pct, 1)}%"></span></div></div>
        <div class="cat-bars">${bar('document', 'file-text', 'Dokumen', cats.document)}${bar('image', 'image', 'Gambar', cats.image)}${bar('media', 'film', 'Audio & video', cats.media)}${bar('data', 'archive', 'Data & arsip', cats.data)}${bar('', 'trash-2', 'Di sampah', trash)}</div>
        ${largest.length ? `<div class="stack" style="gap:8px"><div class="label">File terbesar</div><ul class="list-plain">${largest.slice(0, 5).map((f) => `<li><button class="tile" style="width:100%" data-open="${esc(f.id)}">${typeIcon(f)}<span class="grow truncate" style="text-align:left">${esc(f.name)}</span><span class="hint">${fmtBytes(f.size)}</span></button></li>`).join('')}</ul></div>` : ''}`,
      foot: `${trash ? `<button class="btn btn-danger left" data-empty>${icon('trash-2')}Kosongkan sampah (${fmtBytes(trash)})</button>` : ''}<button class="btn btn-primary" data-close>Tutup</button>`,
      onOpen(el) {
        el.addEventListener('click', (e) => {
          const o = e.target.closest('[data-open]');
          if (o) { d.close(); openItem(get(o.dataset.open)); }
          if (e.target.closest('[data-empty]')) { d.close(); emptyTrash(); }
        });
      }
    });
  }

  function openShortcuts() {
    const rows = [
      [['/'], 'Cari'], [[MOD, 'K'], 'Cari'], [['U'], 'Unggah file'], [['⇧', 'N'], 'Folder baru'],
      [['Enter'], 'Buka item'], [['F2'], 'Ganti nama'], [['S'], 'Beri / hapus bintang'], [['Del'], 'Pindahkan ke sampah'],
      [['I'], 'Panel detail'], [[MOD, 'A'], 'Pilih semua'], [['⇧', 'Klik'], 'Pilih rentang'], [[MOD, 'Klik'], 'Tambah ke pilihan'],
      [['← → ↑ ↓'], 'Pindah fokus'], [['Esc'], 'Batalkan pilihan / tutup'], [[MOD, 'S'], 'Simpan dokumen'], [['?'], 'Bantuan ini']
    ];
    dialog({
      title: 'Pintasan keyboard',
      size: 'lg',
      body: `<div class="shortcuts">${rows.map(([keys, label]) => `<div><span>${label}</span><span class="keys">${keys.map((k) => `<span class="kbd">${esc(k)}</span>`).join('')}</span></div>`).join('')}</div>`,
      foot: '<button class="btn btn-primary" data-close>Mengerti</button>'
    });
  }

  // ===================================================================== toasts
  function toast(msg, type, actionLabel, action) {
    const host = $('toasts');
    const t = document.createElement('div');
    t.className = 'toast ' + (type || 'info');
    const ic = { success: 'check-circle', error: 'alert-circle', info: 'info' }[type || 'info'];
    t.innerHTML = `${icon(ic)}<span>${esc(msg)}</span>${actionLabel ? `<button type="button">${esc(actionLabel)}</button>` : ''}<button type="button" aria-label="Tutup notifikasi">${icon('x', 'icon-sm')}</button>`;
    const remove = () => { t.classList.add('leaving'); setTimeout(() => t.remove(), 200); };
    const btns = t.querySelectorAll('button');
    if (actionLabel) btns[0].addEventListener('click', () => { remove(); Promise.resolve(action()).catch((e) => toast(e.message, 'error')); });
    btns[btns.length - 1].addEventListener('click', remove);
    host.appendChild(t);
    while (host.children.length > 3) host.firstElementChild.remove();
    setTimeout(remove, type === 'error' ? 7000 : actionLabel ? 6500 : 3500);
  }

  // ===================================================================== thumbnails
  // Generated in the browser (canvas) and stored on the server, so the server never decodes
  // images and stays tiny. Jobs run one at a time to cap memory, from a freshly uploaded File or
  // from a full-size image that the grid already loaded (back-filling older uploads).
  const T = { queue: [], busy: false, failed: new Set() };
  const THUMB_PX = 480;
  function queueThumb(id, source) {
    if (T.failed.has(id) || T.queue.some((j) => j.id === id)) return;
    T.queue.push({ id, source });
    if (!T.busy) pumpThumbs();
  }
  const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 500 }) : setTimeout(r, 30)));
  async function pumpThumbs() {
    T.busy = true;
    while (T.queue.length) {
      const job = T.queue.shift();
      const it = get(job.id);
      if (!it || !wantsThumb(it)) continue;
      try {
        const blob = await makeThumb(job.source);
        if (!blob) { T.failed.add(job.id); continue; }
        const res = await fetch(thumbUrl(it), { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': blob.type }, body: blob });
        if (res.ok) { it.hasThumb = true; } else T.failed.add(job.id);
      } catch (_) { T.failed.add(job.id); }
      await idle();
    }
    T.busy = false;
  }
  function canvasBlob(canvas, type, q) { return new Promise((r) => canvas.toBlob(r, type, q)); }
  async function makeThumb(source) {
    let img = source, url = null;
    if (!(source instanceof HTMLImageElement)) {
      url = URL.createObjectURL(source);
      img = new Image();
      img.decoding = 'async';
      img.src = url;
      try { await img.decode(); } catch (_) { URL.revokeObjectURL(url); return null; } // e.g. HEIC outside Safari
    }
    try {
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) return null;
      const scale = Math.min(1, THUMB_PX / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      // Safari may silently return PNG for WebP: check the type and fall back to JPEG.
      let blob = await canvasBlob(canvas, 'image/webp', 0.8);
      if (!blob || blob.type !== 'image/webp') {
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        blob = await canvasBlob(canvas, 'image/jpeg', 0.82);
      }
      canvas.width = canvas.height = 0; // release the backing store right away (iOS keeps it otherwise)
      return blob && blob.size > 0 && blob.size <= 250 * 1024 ? blob : null;
    } finally {
      if (url) { URL.revokeObjectURL(url); img.removeAttribute('src'); }
    }
  }

  // ===================================================================== uploads
  const U = { tasks: [], active: 0, max: 3, collapsed: false, seq: 0, raf: 0 };

  function pickFiles(folder) { (folder ? $('folderInput') : $('fileInput')).click(); }

  function enqueue(fileList, parentId) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    // A new batch after everything finished starts with a clean list (finished tasks hold File refs).
    if (!U.tasks.some((t) => t.status === 'queued' || t.status === 'uploading')) U.tasks = U.tasks.filter((t) => t.status === 'error');
    const maxBytes = ((S.health && S.health.maxUploadMB) || 1024) * 1048576;
    let projected = S.used + U.tasks.filter((t) => t.status === 'queued' || t.status === 'uploading').reduce((a, t) => a + t.file.size, 0);
    files.forEach((file) => {
      const task = { id: ++U.seq, file, name: file.name, rel: file.webkitRelativePath || file._rel || '', parentId: parentId || null, status: 'queued', loaded: 0, error: '' };
      if (file.size > maxBytes) { task.status = 'error'; task.error = `Melebihi batas ${fmtBytes(maxBytes)}`; }
      else if (projected + file.size > S.quota) { task.status = 'error'; task.error = 'Kuota penyimpanan penuh'; }
      else projected += file.size;
      U.tasks.push(task);
    });
    U.collapsed = false;
    pump();
    renderUploads();
  }

  function pump() {
    while (U.active < U.max) {
      const t = U.tasks.find((x) => x.status === 'queued');
      if (!t) break;
      startUpload(t);
    }
  }

  function startUpload(t) {
    U.active++;
    t.status = 'uploading';
    const xhr = new XMLHttpRequest();
    t.xhr = xhr;
    xhr.open('POST', '/api/files/upload');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(t.name));
    if (t.parentId) xhr.setRequestHeader('X-Parent-Id', t.parentId);
    if (t.rel) xhr.setRequestHeader('X-Relative-Path', encodeURIComponent(t.rel));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) { t.loaded = e.loaded; scheduleUploadsRender(); } };
    const finish = () => { U.active--; t.xhr = null; pump(); renderUploads(); maybeDone(); };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch (_) { /* ignore */ }
      if (xhr.status === 201 && data && data.item) {
        t.status = 'done'; t.loaded = t.file.size; t.itemId = data.item.id;
        setItem(data.item);
        S.used = data.usedBytes;
        if (wantsThumb(data.item)) queueThumb(data.item.id, t.file);
        scheduleListRefresh();
      } else {
        t.status = 'error';
        t.error = (data && data.error) || (xhr.status === 401 ? 'Sesi berakhir' : `Gagal (${xhr.status})`);
        t.retry = xhr.status >= 500 || xhr.status === 408 || xhr.status === 0;
        if (xhr.status === 401) sessionExpired();
      }
      finish();
    };
    xhr.onerror = () => {
      // The server may refuse an over-quota upload before reading it all, which looks like a drop.
      t.status = 'error';
      t.error = !navigator.onLine ? 'Anda sedang offline' : S.used + t.file.size > S.quota ? 'Kuota penyimpanan penuh' : 'Koneksi terputus';
      t.retry = true;
      finish();
    };
    xhr.onabort = () => { t.status = 'cancelled'; finish(); };
    xhr.send(t.file);
  }

  const scheduleListRefresh = debounce(() => {
    // Folder uploads may create folders server-side; refresh once things settle.
    if (U.tasks.some((t) => t.rel)) refresh().then(renderAll); else renderAll();
  }, 400);

  function maybeDone() {
    if (U.tasks.some((t) => t.status === 'queued' || t.status === 'uploading')) return;
    const done = U.tasks.filter((t) => t.status === 'done').length;
    const failed = U.tasks.filter((t) => t.status === 'error').length;
    if (done) toast(`${plural(done, 'file')} berhasil diunggah${failed ? `, ${failed} gagal` : ''}`, failed ? 'error' : 'success');
    if (U.tasks.some((t) => t.rel)) refresh().then(renderAll);
  }

  function scheduleUploadsRender() {
    if (U.raf) return;
    U.raf = requestAnimationFrame(() => { U.raf = 0; renderUploads(true); });
  }

  const UPLOADS_SHOWN = 100;
  function uploadTotals() {
    let total = 0, loaded = 0;
    U.tasks.forEach((t) => { if (t.status === 'cancelled' || (t.status === 'error' && !t.loaded)) return; total += t.file.size; loaded += t.status === 'done' ? t.file.size : t.loaded; });
    return total ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
  }

  function renderUploads(progressOnly) {
    const host = $('uploads');
    if (!U.tasks.length) { host.innerHTML = ''; return; }
    if (progressOnly && host.firstElementChild) {
      // Only the (at most U.max) running uploads change between frames.
      U.tasks.forEach((t) => {
        if (t.status !== 'uploading') return;
        const row = host.querySelector(`[data-up="${t.id}"]`);
        if (!row) return;
        const pct = t.file.size ? Math.round((t.loaded / t.file.size) * 100) : 100;
        const bar = row.querySelector('.up-bar > span');
        if (bar) bar.style.width = pct + '%';
        const txt = row.querySelector('.up-pct');
        if (txt) txt.textContent = pct + '%';
      });
      const total = uploadTotals();
      const tb = host.querySelector('.uploads-progress > span');
      if (tb) tb.style.width = total + '%';
      const tt = host.querySelector('.up-total');
      if (tt) tt.textContent = total + '%';
      return;
    }
    const active = U.tasks.filter((t) => t.status === 'queued' || t.status === 'uploading').length;
    const done = U.tasks.filter((t) => t.status === 'done').length;
    const failed = U.tasks.filter((t) => t.status === 'error');
    const retryable = failed.filter((t) => t.retry).length;
    const title = active ? `Mengunggah ${plural(active, 'file')}…` : failed.length ? `${plural(done, 'file')} selesai, ${failed.length} gagal` : `${plural(done, 'unggahan')} selesai`;
    // Bounded DOM: running, waiting and failed tasks first, then the most recent finished ones.
    const rank = { uploading: 0, error: 1, queued: 2, done: 3, cancelled: 4 };
    const shown = U.tasks.slice().reverse().sort((a, b) => rank[a.status] - rank[b.status]).slice(0, UPLOADS_SHOWN);
    const total = uploadTotals();
    host.innerHTML = `<section class="uploads${U.collapsed ? ' collapsed' : ''}" aria-label="Antrean unggahan">
      <div class="uploads-head"><strong>${title}</strong>${active ? `<span class="up-total">${total}%</span>` : ''}
        ${!active && retryable ? `<button class="btn btn-sm btn-ghost" data-up-act="retry-all">${icon('rotate-ccw', 'icon-sm')}Coba lagi</button>` : ''}
        <button class="btn-icon sm" data-up-act="toggle" aria-label="${U.collapsed ? 'Perluas' : 'Ciutkan'}" aria-expanded="${!U.collapsed}">${icon(U.collapsed ? 'chevron-left' : 'chevron-down')}</button>
        <button class="btn-icon sm" data-up-act="close" aria-label="${active ? 'Batalkan semua' : 'Tutup'}">${icon('x')}</button></div>
      ${active ? `<div class="uploads-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${total}"><span style="width:${total}%"></span></div>` : ''}
      <div class="uploads-list">${shown.map((t) => {
        const pct = t.file.size ? Math.round((t.loaded / t.file.size) * 100) : 100;
        const sub = t.status === 'uploading' ? `<span class="up-bar"><span style="width:${pct}%"></span></span><span class="up-pct">${pct}%</span>`
          : t.status === 'queued' ? 'Menunggu…' : t.status === 'done' ? fmtBytes(t.file.size) : t.status === 'cancelled' ? 'Dibatalkan' : esc(t.error);
        const act = t.status === 'uploading' || t.status === 'queued'
          ? `<button class="btn-icon sm up-act" data-up-cancel="${t.id}" aria-label="Batalkan ${esc(t.name)}">${icon('x')}</button>`
          : t.status === 'done' ? `<span class="up-act">${icon('check-circle')}</span>`
            : t.status === 'error' && t.retry ? `<button class="btn-icon sm up-act up-retry" data-up-retry="${t.id}" aria-label="Coba unggah ulang ${esc(t.name)}" title="Coba lagi">${icon('rotate-ccw')}</button>`
              : t.status === 'error' ? `<span class="up-act" style="color:var(--danger)">${icon('alert-circle')}</span>` : '<span class="up-act"></span>';
        return `<div class="up-item ${t.status}" data-up="${t.id}">${typeIcon({ type: 'file', name: t.name, category: guessCategory(t.name) })}<div class="up-name truncate" title="${esc(t.rel || t.name)}">${esc(t.name)}</div>${act}<div class="up-sub">${sub}</div></div>`;
      }).join('')}${U.tasks.length > shown.length ? `<div class="uploads-more">dan ${plural(U.tasks.length - shown.length, 'file')} lainnya</div>` : ''}</div></section>`;
  }

  function retryUpload(t) {
    if (!t || t.status !== 'error' || !t.retry) return;
    t.status = 'queued'; t.error = ''; t.loaded = 0; t.retry = false;
    U.collapsed = false;
    pump();
    renderUploads();
  }

  // ===================================================================== keyboard
  function gridColumns(el) {
    const parent = el && el.parentElement;
    if (!parent || !parent.classList.contains('grid')) return 1;
    const kids = parent.children;
    if (!kids.length) return 1;
    const top = kids[0].offsetTop;
    let n = 0;
    for (const k of kids) { if (k.offsetTop !== top) break; n++; }
    return Math.max(1, n);
  }

  function onKey(e) {
    if ($('app').hidden) return;
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
    const mod = e.ctrlKey || e.metaKey;
    if (e.target.id === 'search' && e.key === 'Escape') { clearSearch(); e.target.blur(); return; }
    if (openDialogs.size || menuEl) return;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); $('search').focus(); $('search').select(); return; }
    if (typing) return;
    const key = e.key;
    const items = selectedItems();
    if (key === '/') { e.preventDefault(); $('search').focus(); return; }
    if (key === '?') { e.preventDefault(); openShortcuts(); return; }
    if (key === 'Escape') { if (S.sel.size) setSelection([]); else if ($('sidebar').classList.contains('open')) toggleSidebar(false); return; }
    if (mod && key.toLowerCase() === 'a') { e.preventDefault(); setSelection(S.visible.map((i) => i.id)); return; }
    if (key === 'u' && !mod) { e.preventDefault(); pickFiles(false); return; }
    if (key === 'N' && e.shiftKey) { e.preventDefault(); newFolder(S.nav === 'drive' ? S.folder : null); return; }
    if (key === 'i' && !mod) { S.detail = !S.detail; prefs.set('detail', S.detail); renderAll(); return; }
    if ((key === 'Delete' || key === 'Backspace') && items.length) {
      e.preventDefault();
      if (S.nav === 'trash') deleteForever(items); else trashItems(items);
      return;
    }
    if (key === 'Enter' && items.length === 1) { e.preventDefault(); openItem(items[0]); return; }
    if (key === 'F2' && items.length === 1) { e.preventDefault(); renameItem(items[0]); return; }
    if (key === 's' && !mod && items.length && S.nav !== 'trash') { e.preventDefault(); toggleStar(items); return; }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
      const list = S.visible.slice(0, S.limit);
      if (!list.length) return;
      e.preventDefault();
      let idx = list.findIndex((i) => i.id === S.focus);
      if (idx < 0) idx = 0;
      const el = document.querySelector(`#content [data-id="${CSS.escape(list[idx].id)}"]`);
      const cols = S.layout === 'grid' ? gridColumns(el) : 1;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[key];
      let next = key === 'Home' ? 0 : key === 'End' ? list.length - 1 : idx + step;
      next = Math.max(0, Math.min(list.length - 1, next));
      const id = list[next].id;
      if (e.shiftKey) {
        const a = list.findIndex((i) => i.id === (S.anchor || list[idx].id));
        const [lo, hi] = a < next ? [a, next] : [next, a];
        setSelection(list.slice(lo, hi + 1).map((i) => i.id));
      } else if (!mod) setSelection([id], id);
      setFocus(id, true);
    }
  }

  function clearSearch() {
    if (searchCtl) searchCtl.abort();
    S.q = ''; S.hits.clear();
    $('search').value = ''; $('searchClear').hidden = true; $('searchHint').hidden = false;
    renderAll();
  }

  // ===================================================================== bindings
  function itemFromEvent(e) { const el = e.target.closest('#content [data-id]'); return el ? get(el.dataset.id) : null; }

  function bindApp() {
    document.addEventListener('keydown', onKey);

    $('homeLink').addEventListener('click', (e) => { e.preventDefault(); navigate('drive', null); });
    $('menuBtn').addEventListener('click', () => toggleSidebar(true));
    $('sidebarBackdrop').addEventListener('click', () => toggleSidebar(false));
    $('nav').addEventListener('click', (e) => { const b = e.target.closest('[data-nav]'); if (b) navigate(b.dataset.nav, null); });
    $('newBtn').addEventListener('click', (e) => openMenu(e.currentTarget, newMenuEntries()));
    $('fab').addEventListener('click', (e) => openMenu(e.currentTarget, newMenuEntries()));
    $('uploadTop').addEventListener('click', () => pickFiles(false));
    $('storageBtn').addEventListener('click', openStorage);
    $('accountBtn').addEventListener('click', accountMenu);
    $('helpBtn').addEventListener('click', openShortcuts);
    $('themeBtn').addEventListener('click', () => {
      const order = ['system', 'light', 'dark'];
      const next = order[(order.indexOf(prefs.get('theme', 'system')) + 1) % 3];
      prefs.set('theme', next); applyTheme(); renderThemeButton();
      toast(`Tema: ${{ system: 'ikuti sistem', light: 'terang', dark: 'gelap' }[next]}`, 'info');
    });

    $('fileInput').addEventListener('change', (e) => { enqueue(e.target.files, S.nav === 'drive' ? S.folder : null); e.target.value = ''; });
    $('folderInput').addEventListener('change', (e) => { enqueue(e.target.files, S.nav === 'drive' ? S.folder : null); e.target.value = ''; });

    // search
    const search = $('search');
    // Only the latest query matters: earlier in-flight searches are aborted (the server stops too).
    const remote = debounce(async (q) => {
      if (searchCtl) searchCtl.abort();
      searchCtl = null;
      if (q.trim().length < 2) return;
      const ctl = (searchCtl = new AbortController());
      try { const r = await api('GET', '/api/search?q=' + encodeURIComponent(q.trim()), undefined, { signal: ctl.signal }); if (S.q === q) { S.hits = new Set(r.ids); renderAll(); } }
      catch (_) { /* aborted or offline: name matches are still shown */ }
    }, 300);
    search.addEventListener('input', () => {
      S.q = search.value; S.hits.clear(); S.sel.clear(); S.limit = 240;
      $('searchClear').hidden = !S.q; $('searchHint').hidden = !!S.q;
      renderAll();
      remote(S.q);
    });
    $('searchClear').addEventListener('click', () => { clearSearch(); search.focus(); });

    // toolbar
    $('sortSelect').addEventListener('change', (e) => { S.sort = e.target.value; S.dir = S.sort === 'name' || S.sort === 'type' ? 'asc' : 'desc'; prefs.set('sort', S.sort); prefs.set('dir', S.dir); renderAll(); });
    $('sortDirBtn').addEventListener('click', () => { S.dir = S.dir === 'asc' ? 'desc' : 'asc'; prefs.set('dir', S.dir); renderAll(); });
    $('layoutBtn').addEventListener('click', () => { S.layout = S.layout === 'grid' ? 'list' : 'grid'; prefs.set('layout', S.layout); renderAll(); });
    $('detailBtn').addEventListener('click', () => { S.detail = !S.detail; prefs.set('detail', S.detail); renderAll(); });
    $('chips').addEventListener('click', (e) => {
      const f = e.target.closest('[data-filter]');
      if (f) { S.filter = S.filter === f.dataset.filter && f.dataset.filter !== 'all' ? 'all' : f.dataset.filter; S.sel.clear(); renderAll(); }
      if (e.target.closest('[data-act="empty-trash"]')) emptyTrash();
    });
    $('crumbs').addEventListener('click', (e) => {
      const fm = e.target.closest('[data-folder-menu]');
      if (fm) { const f = get(fm.dataset.folderMenu); openMenu(fm, [{ icon: 'folder-plus', label: 'Folder baru di sini', run: () => newFolder(f.id) }, { icon: 'upload', label: 'Unggah file ke sini', run: () => pickFiles(false) }, '-', ...itemMenuEntries([f])]); return; }
      const c = e.target.closest('[data-crumb]');
      if (c) navigate('drive', c.dataset.crumb || null);
    });
    $('selectionBar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-sel]');
      if (!b) return;
      const items = selectedItems();
      const a = b.dataset.sel;
      if (a === 'clear') setSelection([]);
      else if (a === 'share') openShare(items[0]);
      else if (a === 'download') download(items);
      else if (a === 'move') openMovePicker(items);
      else if (a === 'star' || a === 'unstar') toggleStar(items);
      else if (a === 'rename') renameItem(items[0]);
      else if (a === 'trash') trashItems(items);
      else if (a === 'restore') restoreItems(items);
      else if (a === 'delete') deleteForever(items);
      else if (a === 'more') openMenu(b, itemMenuEntries(items));
    });

    // detail panel
    $('detail').addEventListener('click', (e) => {
      const b = e.target.closest('[data-detail]');
      if (!b) return;
      const items = selectedItems();
      const it = items.length === 1 ? items[0] : S.folder ? get(S.folder) : null;
      const a = b.dataset.detail;
      if (a === 'close') { S.detail = false; prefs.set('detail', false); renderAll(); }
      else if (a === 'open') openItem(it);
      else if (a === 'download') download([it]);
      else if (a === 'share') openShare(it);
    });
    $('detail').addEventListener('focusout', async (e) => {
      if (e.target.id !== 'descInput') return;
      const it = get(e.target.dataset.id);
      if (!it || (it.description || '') === e.target.value) return;
      try { await patchItem(it.id, { description: e.target.value }); toast('Deskripsi disimpan', 'success'); } catch (err) { toast(err.message, 'error'); }
    });

    // Back-fill thumbnails for older images once the grid has loaded them anyway.
    const backfill = (e) => {
      const img = e.target;
      if (img.tagName !== 'IMG' || !img.dataset.backfill) return;
      const id = img.dataset.backfill;
      delete img.dataset.backfill;
      queueThumb(id, img);
    };
    $('content').addEventListener('load', backfill, true);
    $('detail').addEventListener('load', backfill, true);

    // Connectivity: say so instead of failing silently, and catch up when back online.
    const net = () => {
      let b = $('netBanner');
      if (navigator.onLine) { if (b) { b.remove(); if (S.me) refresh().then(renderAll); } return; }
      if (b) return;
      b = document.createElement('div');
      b.id = 'netBanner'; b.className = 'net-banner'; b.setAttribute('role', 'status');
      b.innerHTML = `${icon('wifi-off', 'icon-sm')}<span>Anda sedang offline. Perubahan belum bisa disimpan.</span>`;
      document.body.appendChild(b);
    };
    window.addEventListener('online', net);
    window.addEventListener('offline', net);
    if (!navigator.onLine) net();

    // Other devices may have changed the drive while this tab was in the background.
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (S.me && !$('app').hidden && hiddenAt && Date.now() - hiddenAt > 60000 && !openDialogs.size && !U.active) refresh().then(renderAll);
    });

    // content interactions
    const content = $('content');
    content.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      const it = itemFromEvent(e);
      if (act) {
        const a = act.dataset.act;
        if (a === 'menu' && it) { e.stopPropagation(); if (!S.sel.has(it.id)) setSelection([it.id], it.id); openMenu(act, itemMenuEntries(selectedItems())); return; }
        if (a === 'check' && it) { e.stopPropagation(); const s = new Set(S.sel); s.has(it.id) ? s.delete(it.id) : s.add(it.id); setSelection(Array.from(s), it.id); setFocus(it.id); return; }
        if (a === 'upload') return pickFiles(false);
        if (a === 'new-folder') return newFolder(S.nav === 'drive' ? S.folder : null);
        if (a === 'clear-search') return clearSearch();
        if (a === 'clear-filter') { S.filter = 'all'; return renderAll(); }
        if (a === 'more') { S.limit += 240; return renderItems(); }
      }
      const sortBtn = e.target.closest('[data-sort]');
      if (sortBtn) { const k = sortBtn.dataset.sort; if (S.sort === k) S.dir = S.dir === 'asc' ? 'desc' : 'asc'; else { S.sort = k; S.dir = k === 'name' ? 'asc' : 'desc'; } prefs.set('sort', S.sort); prefs.set('dir', S.dir); renderAll(); return; }
      if (!it) { if (S.sel.size && !e.target.closest('.load-more')) setSelection([]); return; }
      if (coarse.matches && !S.sel.size) { openItem(it); return; }
      if (e.shiftKey && S.anchor) {
        const list = S.visible;
        const a = list.findIndex((i) => i.id === S.anchor);
        const b = list.findIndex((i) => i.id === it.id);
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelection(list.slice(lo, hi + 1).map((i) => i.id));
      } else if (e.ctrlKey || e.metaKey || (coarse.matches && S.sel.size)) {
        const s = new Set(S.sel); s.has(it.id) ? s.delete(it.id) : s.add(it.id); setSelection(Array.from(s), it.id);
      } else {
        setSelection([it.id], it.id);
      }
      setFocus(it.id);
    });
    content.addEventListener('dblclick', (e) => { const it = itemFromEvent(e); if (it && !e.target.closest('[data-act]')) { e.preventDefault(); openItem(it); } });
    content.addEventListener('contextmenu', (e) => {
      const it = itemFromEvent(e);
      e.preventDefault();
      if (!it) { if (S.nav === 'drive' && !S.q) openMenu({ x: e.clientX, y: e.clientY }, newMenuEntries()); return; }
      if (!S.sel.has(it.id)) setSelection([it.id], it.id);
      setFocus(it.id);
      openMenu({ x: e.clientX, y: e.clientY }, itemMenuEntries(selectedItems()));
    });

    // drag items to move
    const dropTargetOf = (e) => {
      const el = e.target.closest('#content [data-id], [data-crumb], .nav-item[data-nav="drive"]');
      if (!el) return null;
      if (el.dataset.id) { const it = get(el.dataset.id); return it && it.type === 'folder' && !it.trashed ? { el, id: it.id } : null; }
      if (el.dataset.crumb !== undefined) return { el, id: el.dataset.crumb || null };
      return { el, id: null };
    };
    let dragIds = null;
    let lastDrop = null;
    const clearDrop = () => { if (lastDrop) lastDrop.classList.remove('drop-target'); lastDrop = null; };
    document.addEventListener('dragstart', (e) => {
      const el = e.target.closest && e.target.closest('#content [data-id]');
      if (!el) return;
      const it = get(el.dataset.id);
      if (!S.sel.has(it.id)) setSelection([it.id], it.id);
      dragIds = Array.from(S.sel);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-awandrive', dragIds.join(','));
      document.querySelectorAll('#content [aria-selected="true"]').forEach((x) => x.classList.add('dragging'));
    });
    document.addEventListener('dragend', () => { dragIds = null; clearDrop(); document.querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging')); });

    // external files: upload (optionally into a hovered folder)
    const main = $('main');
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    document.addEventListener('dragover', (e) => {
      const t = dropTargetOf(e);
      if (dragIds) {
        if (t && !dragIds.includes(t.id)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (lastDrop !== t.el) { clearDrop(); lastDrop = t.el; t.el.classList.add('drop-target'); } }
        else clearDrop();
        return;
      }
      if (hasFiles(e)) {
        e.preventDefault();
        const folderTarget = t && t.el.dataset.id ? t : null;
        if (folderTarget) { if (lastDrop !== folderTarget.el) { clearDrop(); lastDrop = folderTarget.el; folderTarget.el.classList.add('drop-target'); } }
        else clearDrop();
        $('dropTarget').textContent = folderTarget ? `ke folder “${get(folderTarget.id).name}”` : `ke ${S.nav === 'drive' && S.folder ? '“' + get(S.folder).name + '”' : 'Drive Saya'}`;
      }
    });
    main.addEventListener('dragenter', (e) => { if (!dragIds && hasFiles(e)) { depth++; $('dropOverlay').hidden = false; } });
    main.addEventListener('dragleave', () => { if (!dragIds) { depth = Math.max(0, depth - 1); if (!depth) { $('dropOverlay').hidden = true; clearDrop(); } } });
    document.addEventListener('drop', async (e) => {
      const t = dropTargetOf(e);
      if (dragIds) {
        e.preventDefault();
        const ids = dragIds; dragIds = null; clearDrop();
        if (t && !ids.includes(t.id)) await moveItems(ids.map(get).filter(Boolean), t.id);
        return;
      }
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0; $('dropOverlay').hidden = true;
      const folderTarget = t && t.el.dataset.id ? t.id : null;
      clearDrop();
      const parent = folderTarget || (S.nav === 'drive' ? S.folder : null);
      const entries = await collectDropped(e.dataTransfer);
      enqueue(entries, parent);
    });

    $('uploads').addEventListener('click', (e) => {
      const c = e.target.closest('[data-up-cancel]');
      if (c) { const t = U.tasks.find((x) => x.id === Number(c.dataset.upCancel)); if (t) { if (t.xhr) t.xhr.abort(); else { t.status = 'cancelled'; renderUploads(); } } return; }
      const r = e.target.closest('[data-up-retry]');
      if (r) { retryUpload(U.tasks.find((x) => x.id === Number(r.dataset.upRetry))); return; }
      const a = e.target.closest('[data-up-act]');
      if (!a) return;
      if (a.dataset.upAct === 'retry-all') { U.tasks.filter((t) => t.status === 'error' && t.retry).forEach(retryUpload); return; }
      if (a.dataset.upAct === 'toggle') { U.collapsed = !U.collapsed; renderUploads(); }
      if (a.dataset.upAct === 'close') {
        U.tasks.forEach((t) => { if (t.xhr) t.xhr.abort(); else if (t.status === 'queued') t.status = 'cancelled'; });
        U.tasks = []; renderUploads();
      }
    });

    window.addEventListener('beforeunload', (e) => {
      if (U.tasks.some((t) => t.status === 'uploading' || t.status === 'queued')) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  // Reads dropped files including folders (keeps relative paths for folder structure).
  async function collectDropped(dt) {
    const items = Array.from(dt.items || []);
    const entries = items.map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
    if (!entries.length || !entries.some((en) => en.isDirectory)) return Array.from(dt.files || []);
    const out = [];
    const readDir = (dir) => new Promise((resolve) => {
      const reader = dir.createReader();
      const all = [];
      const next = () => reader.readEntries((batch) => { if (!batch.length) resolve(all); else { all.push(...batch); next(); } }, () => resolve(all));
      next();
    });
    const walk = async (entry, prefix) => {
      if (entry.isFile) {
        const file = await new Promise((res) => entry.file(res, () => res(null)));
        if (file) { file._rel = prefix + file.name; out.push(file); }
      } else if (entry.isDirectory) {
        for (const child of await readDir(entry)) await walk(child, prefix + entry.name + '/');
      }
    };
    for (const en of entries) await walk(en, '');
    return out;
  }
})();
