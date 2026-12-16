(function () {
      'use strict';

      // True only when served by AwanDrive Node.js VPS server (src/server.js)
      const IS_SERVER_MODE = Boolean(window.AWANDRIVE_SERVER_MODE);
      const DEFAULT_BROWSER_QUOTA = 100 * 1024 * 1024; // 100 MB browser mode
      const DB_NAME = 'AwanDriveCloudDB_v1';
      const STORE_NAME = 'drive_items';

      const STARTER_ITEMS = [];

      const state = {
        items: [],
        currentNav: 'my-drive',
        currentFolderId: null,
        searchQuery: '',
        categoryFilter: 'all',
        sortBy: 'date-desc',
        viewMode: 'grid',
        selectedId: null,
        showDetail: false,
        darkMode: false,
        quotaBytes: DEFAULT_BROWSER_QUOTA,
        authToken: '',
        currentUser: null,
        authMode: 'login',
        db: null
      };

      function loadPref(key, fallback) {
        try {
          const val = window.localStorage.getItem('awandrive_' + key);
          return val !== null ? JSON.parse(val) : fallback;
        } catch (e) {
          return fallback;
        }
      }

      function savePref(key, value) {
        try {
          window.localStorage.setItem('awandrive_' + key, JSON.stringify(value));
        } catch (e) {}
      }

      // VPS REST API Wrapper (Only called when IS_SERVER_MODE === true)
      async function apiFetch(endpoint, options = {}) {
        const headers = Object.assign({}, options.headers || {});
        if (state.authToken) {
          headers.Authorization = 'Bearer ' + state.authToken;
        }
        if (options.jsonBody !== undefined) {
          headers['Content-Type'] = 'application/json';
        }
        const res = await window.fetch(endpoint, {
          method: options.method || 'GET',
          headers,
          body: options.jsonBody !== undefined ? JSON.stringify(options.jsonBody) : options.body
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (res.status === 401 && state.authToken) {
            handleLogout();
          }
          throw new Error(data.error || 'Permintaan ke server gagal.');
        }
        return data;
      }

      function getServerFileUrl(item, download) {
        const q = '?token=' + encodeURIComponent(state.authToken) + (download ? '&download=1' : '');
        return '/api/files/' + encodeURIComponent(item.id) + '/content' + q;
      }

      // IndexedDB Helpers (Used in Browser Demo / Canvas mode)
      function openDatabase() {
        return new Promise((resolve) => {
          try {
            if (!window.indexedDB) {
              resolve(null);
              return;
            }
            const req = window.indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = function (ev) {
              const db = ev.target.result;
              if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'id' });
              }
            };
            req.onsuccess = (ev) => resolve(ev.target.result);
            req.onerror = () => resolve(null);
          } catch (e) {
            resolve(null);
          }
        });
      }

      function dbGetAll(db) {
        return new Promise((resolve) => {
          if (!db) {
            resolve(null);
            return;
          }
          try {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => resolve(null);
          } catch (e) {
            resolve(null);
          }
        });
      }

      function dbPutItem(item) {
        if (IS_SERVER_MODE || !state.db) return;
        try {
          const tx = state.db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(item);
        } catch (e) {}
      }

      function dbDeleteItem(id) {
        if (IS_SERVER_MODE || !state.db) return;
        try {
          const tx = state.db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(id);
        } catch (e) {}
      }

      // Utilities
      function uid(prefix) {
        return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
      }

      function escapeHtml(str) {
        return String(str == null ? '' : str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function formatBytes(bytes) {
        const b = Number(bytes) || 0;
        if (b === 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), units.length - 1);
        const val = b / Math.pow(1024, i);
        return (i === 0 ? val : val.toFixed(val >= 10 ? 1 : 2)) + ' ' + units[i];
      }

      function formatDate(ts) {
        if (!ts) return '-';
        try {
          const d = new Date(ts);
          return d.toLocaleDateString('id-ID', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          });
        } catch (e) {
          return '-';
        }
      }

      function detectCategory(name, mime) {
        const lower = (name || '').toLowerCase();
        const m = (mime || '').toLowerCase();
        if (m.startsWith('image/') || /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/.test(lower)) return 'image';
        if (m.startsWith('video/') || m.startsWith('audio/') || /\.(mp4|webm|ogg|mp3|wav|m4a|flac)$/.test(lower)) return 'media';
        if (/\.(csv|json|xml|zip|rar|7z|tar|gz|sql|xlsx|xls)$/.test(lower) || m.includes('json') || m.includes('csv') || m.includes('zip')) return 'data';
        return 'document';
      }

      function isTextEditable(item) {
        if (!item || item.type === 'folder') return false;
        if (typeof item.textContent === 'string' && !(item.mimeType || '').startsWith('image/')) return true;
        const lower = item.name.toLowerCase();
        return /\.(txt|md|markdown|csv|json|js|ts|html|css|xml|yml|yaml|log|py|sh)$/.test(lower);
      }

      function getCategoryVisual(item) {
        if (item.type === 'folder') {
          return { icon: 'folder', color: 'text-amber-500', bg: 'bg-amber-500/10', label: 'Folder' };
        }
        switch (item.category) {
          case 'image':
            return { icon: 'image', color: 'text-emerald-500', bg: 'bg-emerald-500/10', label: 'Gambar' };
          case 'media':
            return { icon: 'film', color: 'text-purple-500', bg: 'bg-purple-500/10', label: 'Audio/Video' };
          case 'data':
            return { icon: 'file-spreadsheet', color: 'text-cyan-600 dark:text-cyan-400', bg: 'bg-cyan-500/10', label: 'Data & Arsip' };
          default:
            return { icon: 'file-text', color: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-500/10', label: 'Dokumen' };
        }
      }

      function getItemById(id) {
        return state.items.find((it) => it.id === id) || null;
      }

      function getFolderSize(folderId) {
        let total = 0;
        for (const item of state.items) {
          if (item.trashed) continue;
          if (item.parentId === folderId) {
            total += item.type === 'folder' ? getFolderSize(item.id) : (Number(item.size) || 0);
          }
        }
        return total;
      }

      function getFolderChildCount(folderId) {
        return state.items.filter((it) => !it.trashed && it.parentId === folderId).length;
      }

      function isDescendantFolder(candidateId, targetFolderId) {
        let curr = targetFolderId;
        while (curr) {
          if (curr === candidateId) return true;
          const folder = getItemById(curr);
          curr = folder ? folder.parentId : null;
        }
        return false;
      }

      function getBreadcrumbPath(folderId) {
        const trail = [];
        let currId = folderId;
        let guard = 0;
        while (currId && guard < 30) {
          const folder = getItemById(currId);
          if (!folder) break;
          trail.unshift(folder);
          currId = folder.parentId;
          guard++;
        }
        return trail;
      }

      function getTotalUsedBytes() {
        return state.items.reduce((acc, it) => acc + (it.type === 'file' ? (Number(it.size) || 0) : 0), 0);
      }

      function showToast(message, type, actionLabel, actionFn) {
        const container = document.getElementById('toastContainer');
        const toast = document.createElement('div');
        const colorClasses = type === 'error'
          ? 'bg-rose-600 text-white'
          : 'bg-slate-900 dark:bg-slate-800 text-white border border-slate-700/80';
        toast.className = `pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 rounded-2xl shadow-xl text-xs sm:text-sm font-medium transition-all duration-200 ${colorClasses}`;

        const textSpan = document.createElement('span');
        textSpan.textContent = message;
        toast.appendChild(textSpan);

        if (actionLabel && typeof actionFn === 'function') {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'px-2.5 py-1 rounded-lg bg-blue-500 hover:bg-blue-400 text-white text-xs font-semibold shrink-0 transition';
          btn.textContent = actionLabel;
          btn.addEventListener('click', function () {
            actionFn();
            toast.remove();
          });
          toast.appendChild(btn);
        }

        container.appendChild(toast);
        setTimeout(function () {
          if (toast.parentNode) {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 200);
          }
        }, 4200);
      }

      function copyTextToClipboard(text, customMsg) {
        const msg = customMsg || 'Berhasil disalin ke clipboard';
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(() => showToast(msg)).catch(() => fallbackCopy(text, msg));
        } else {
          fallbackCopy(text, msg);
        }
      }

      function fallbackCopy(text, msg) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
          showToast(msg);
        } catch (e) {
          showToast('Gagal menyalin teks secara otomatis', 'error');
        }
        ta.remove();
      }

      function getVisibleItems() {
        const q = state.searchQuery.trim().toLowerCase();
        const list = state.items.filter(function (item) {
          if (state.currentNav === 'trash') {
            if (!item.trashed) return false;
          } else {
            if (item.trashed) return false;
            if (state.currentNav === 'my-drive') {
              if (!q && item.parentId !== state.currentFolderId) return false;
            } else if (state.currentNav === 'starred') {
              if (!item.starred) return false;
            } else if (state.currentNav === 'shared') {
              if (!item.shared) return false;
            } else if (state.currentNav === 'recent') {
              if (item.type === 'folder') return false;
            }
          }

          if (state.categoryFilter !== 'all') {
            if (state.categoryFilter === 'folder' && item.type !== 'folder') return false;
            if (state.categoryFilter !== 'folder' && (item.type === 'folder' || item.category !== state.categoryFilter)) return false;
          }

          if (q) {
            const hay = (item.name + ' ' + (item.description || '') + ' ' + (item.textContent || '')).toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        list.sort(function (a, b) {
          if (state.currentNav !== 'recent' && a.type !== b.type) {
            return a.type === 'folder' ? -1 : 1;
          }
          if (state.currentNav === 'recent') {
            return (b.updatedAt || 0) - (a.updatedAt || 0);
          }
          if (state.sortBy === 'name-asc') {
            return a.name.localeCompare(b.name, 'id');
          }
          if (state.sortBy === 'size-desc') {
            const sizeA = a.type === 'folder' ? getFolderSize(a.id) : (a.size || 0);
            const sizeB = b.type === 'folder' ? getFolderSize(b.id) : (b.size || 0);
            return sizeB - sizeA;
          }
          return (b.updatedAt || 0) - (a.updatedAt || 0);
        });

        return list;
      }

      function renderAll() {
        renderTheme();

        if (IS_SERVER_MODE && !state.currentUser) {
          document.getElementById('authScreen').classList.remove('hidden');
          document.getElementById('appRoot').classList.add('hidden');
          if (window.lucide) window.lucide.createIcons();
          return;
        }

        document.getElementById('authScreen').classList.add('hidden');
        document.getElementById('appRoot').classList.remove('hidden');

        renderHeaderAccount();
        renderSidebarState();
        renderBreadcrumbs();
        renderFilterChips();
        renderFilesArea();
        renderDetailPanel();
        if (window.lucide) {
          window.lucide.createIcons();
        }
      }

      function renderTheme() {
        const htmlEl = document.documentElement;
        if (state.darkMode) htmlEl.classList.add('dark');
        else htmlEl.classList.remove('dark');
        const iconEl = document.getElementById('themeIcon');
        if (iconEl) iconEl.setAttribute('data-lucide', state.darkMode ? 'sun' : 'moon');
      }

      function renderHeaderAccount() {
        const modeBadge = document.getElementById('modeBadge');
        const logoutBtn = document.getElementById('logoutBtn');
        const userCard = document.getElementById('userAccountCard');

        if (IS_SERVER_MODE && state.currentUser) {
          modeBadge.textContent = 'VPS Live';
          logoutBtn.classList.remove('hidden');
          userCard.classList.remove('hidden');
          document.getElementById('userAccountName').textContent = `${state.currentUser.name} (${state.currentUser.role})`;
          document.getElementById('userAccountEmail').textContent = state.currentUser.email;
        } else {
          modeBadge.textContent = 'Open Source';
          logoutBtn.classList.add('hidden');
          userCard.classList.add('hidden');
        }
      }

      function renderSidebarState() {
        document.querySelectorAll('.nav-btn').forEach(function (btn) {
          const nav = btn.getAttribute('data-nav');
          const active = nav === state.currentNav;
          btn.className = 'nav-btn w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition ' +
            (active
              ? 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 font-semibold'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70');
        });

        const activeItems = state.items.filter((i) => !i.trashed);
        document.getElementById('badgeMyDrive').textContent = activeItems.length;
        document.getElementById('badgeStarred').textContent = activeItems.filter((i) => i.starred).length;
        document.getElementById('badgeShared').textContent = activeItems.filter((i) => i.shared).length;
        document.getElementById('badgeTrash').textContent = state.items.filter((i) => i.trashed).length;

        const used = getTotalUsedBytes();
        const quota = state.quotaBytes || DEFAULT_BROWSER_QUOTA;
        const pctRaw = (used / quota) * 100;
        const pctDisplay = used > 0 && pctRaw < 1 ? '< 1%' : Math.min(100, Math.round(pctRaw)) + '%';
        document.getElementById('storagePercentLabel').textContent = pctDisplay;
        document.getElementById('storageProgressBar').style.width = Math.max(2, Math.min(100, pctRaw)) + '%';
        document.getElementById('storageTextSummary').textContent = `${formatBytes(used)} dari ${formatBytes(quota)} terpakai`;

        const gridBtn = document.getElementById('viewGridBtn');
        const listBtn = document.getElementById('viewListBtn');
        gridBtn.className = 'p-1.5 rounded-lg transition ' + (state.viewMode === 'grid'
          ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-xs'
          : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200');
        listBtn.className = 'p-1.5 rounded-lg transition ' + (state.viewMode === 'list'
          ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-xs'
          : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200');

        const detailBtn = document.getElementById('toggleDetailBtn');
        detailBtn.className = 'p-1.5 rounded-xl border transition ' + (state.showDetail
          ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-300'
          : 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300');

        const emptyTrashBtn = document.getElementById('emptyTrashBtn');
        const trashCount = state.items.filter((i) => i.trashed).length;
        if (state.currentNav === 'trash' && trashCount > 0) {
          emptyTrashBtn.classList.remove('hidden');
          emptyTrashBtn.classList.add('inline-flex');
        } else {
          emptyTrashBtn.classList.add('hidden');
          emptyTrashBtn.classList.remove('inline-flex');
        }
      }

      function renderBreadcrumbs() {
        const bar = document.getElementById('breadcrumbBar');
        bar.innerHTML = '';

        if (state.searchQuery.trim()) {
          const span = document.createElement('span');
          span.className = 'text-sm font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2';
          span.innerHTML = `<i data-lucide="search" class="w-4 h-4 text-blue-600"></i> Hasil pencarian untuk "${escapeHtml(state.searchQuery.trim())}"`;
          bar.appendChild(span);
          return;
        }

        const titles = {
          'recent': { label: 'File Terbaru', icon: 'clock' },
          'starred': { label: 'Berbintang', icon: 'star' },
          'shared': { label: 'Dibagikan dengan Link', icon: 'users' },
          'trash': { label: 'Sampah', icon: 'trash-2' }
        };

        if (state.currentNav !== 'my-drive') {
          const info = titles[state.currentNav];
          const span = document.createElement('span');
          span.className = 'text-base font-bold text-slate-900 dark:text-white flex items-center gap-2';
          span.innerHTML = `<i data-lucide="${info.icon}" class="w-4 h-4 text-blue-600 dark:text-blue-400"></i><span>${info.label}</span>`;
          bar.appendChild(span);
          return;
        }

        const rootBtn = document.createElement('button');
        rootBtn.type = 'button';
        rootBtn.className = 'px-2.5 py-1 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5 transition';
        rootBtn.innerHTML = `<i data-lucide="hard-drive" class="w-4 h-4 text-blue-600 dark:text-blue-400"></i><span>Drive Saya</span>`;
        rootBtn.addEventListener('click', function () {
          state.currentFolderId = null;
          state.selectedId = null;
          renderAll();
        });
        bar.appendChild(rootBtn);

        const trail = getBreadcrumbPath(state.currentFolderId);
        trail.forEach(function (folder, idx) {
          const sep = document.createElement('span');
          sep.className = 'text-slate-400';
          sep.innerHTML = '<i data-lucide="chevron-right" class="w-4 h-4"></i>';
          bar.appendChild(sep);

          const btn = document.createElement('button');
          btn.type = 'button';
          const isLast = idx === trail.length - 1;
          btn.className = 'px-2.5 py-1 rounded-lg truncate max-w-[180px] transition ' +
            (isLast
              ? 'font-bold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/50'
              : 'hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300');
          btn.textContent = folder.name;
          btn.addEventListener('click', function () {
            state.currentFolderId = folder.id;
            state.selectedId = null;
            renderAll();
          });
          bar.appendChild(btn);
        });
      }

      function renderFilterChips() {
        document.querySelectorAll('.filter-chip').forEach(function (chip) {
          const f = chip.getAttribute('data-filter');
          const active = f === state.categoryFilter;
          chip.className = 'filter-chip px-3 py-1 rounded-full text-xs font-medium transition whitespace-nowrap ' +
            (active
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700');
        });
      }

      function renderFilesArea() {
        const container = document.getElementById('filesContainer');
        const items = getVisibleItems();
        document.getElementById('itemCountLabel').textContent = items.length + ' item';

        if (items.length === 0) {
          container.innerHTML = renderEmptyStateHtml();
          bindEmptyStateButtons();
          return;
        }

        if (state.viewMode === 'grid') {
          const folders = items.filter((i) => i.type === 'folder');
          const files = items.filter((i) => i.type !== 'folder');
          let html = '';

          if (folders.length > 0) {
            html += `<div class="mb-6">
              <h2 class="text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-3">Folder (${folders.length})</h2>
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5">
                ${folders.map(renderFolderCardHtml).join('')}
              </div>
            </div>`;
          }

          if (files.length > 0) {
            html += `<div>
              <h2 class="text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-3">File (${files.length})</h2>
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4">
                ${files.map(renderFileCardHtml).join('')}
              </div>
            </div>`;
          }

          container.innerHTML = html;
        } else {
          container.innerHTML = renderListViewHtml(items);
        }

        bindItemCardEvents(container);
      }

      function renderEmptyStateHtml() {
        if (state.currentNav === 'trash') {
          return `<div class="h-full min-h-[280px] flex flex-col items-center justify-center text-center p-6">
            <div class="w-16 h-16 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mb-4">
              <i data-lucide="trash-2" class="w-8 h-8"></i>
            </div>
            <h3 class="text-base font-bold text-slate-800 dark:text-slate-100">Sampah Kosong</h3>
            <p class="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-sm mt-1">Item yang Anda hapus akan muncul di sini sebelum dihapus secara permanen.</p>
          </div>`;
        }

        if (state.searchQuery.trim() || state.categoryFilter !== 'all') {
          return `<div class="h-full min-h-[280px] flex flex-col items-center justify-center text-center p-6">
            <div class="w-16 h-16 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mb-4">
              <i data-lucide="search-x" class="w-8 h-8"></i>
            </div>
            <h3 class="text-base font-bold text-slate-800 dark:text-slate-100">Tidak Ada Item yang Cocok</h3>
            <p class="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-sm mt-1">Coba ubah kata kunci pencarian atau reset filter kategori.</p>
            <button id="emptyResetFilterBtn" type="button" class="mt-4 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition">Reset Filter</button>
          </div>`;
        }

        return `<div class="h-full min-h-[300px] flex flex-col items-center justify-center text-center p-6 border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-3xl">
          <div class="w-16 h-16 rounded-2xl bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-4">
            <i data-lucide="cloud-upload" class="w-8 h-8"></i>
          </div>
          <h3 class="text-base font-bold text-slate-800 dark:text-slate-100">Folder Ini Masih Kosong</h3>
          <p class="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mt-1">Seret & lepaskan file ke area ini, unggah dari perangkat, atau buat dokumen teks baru.</p>
          <div class="flex flex-wrap items-center justify-center gap-2.5 mt-5">
            <button id="emptyUploadBtn" type="button" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 transition">
              <i data-lucide="upload" class="w-4 h-4"></i>
              <span>Unggah File</span>
            </button>
            <button id="emptyNewFolderBtn" type="button" class="px-4 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition">
              <i data-lucide="folder-plus" class="w-4 h-4 text-amber-500"></i>
              <span>Folder Baru</span>
            </button>
          </div>
        </div>`;
      }

      function bindEmptyStateButtons() {
        const resetBtn = document.getElementById('emptyResetFilterBtn');
        if (resetBtn) {
          resetBtn.addEventListener('click', function () {
            state.searchQuery = '';
            state.categoryFilter = 'all';
            document.getElementById('searchInput').value = '';
            document.getElementById('clearSearchBtn').classList.add('hidden');
            renderAll();
          });
        }
        const upBtn = document.getElementById('emptyUploadBtn');
        if (upBtn) upBtn.addEventListener('click', () => document.getElementById('fileUploadInput').click());
        const fldBtn = document.getElementById('emptyNewFolderBtn');
        if (fldBtn) fldBtn.addEventListener('click', openNewFolderModal);
      }

      function renderFolderCardHtml(folder) {
        const selected = state.selectedId === folder.id;
        const count = getFolderChildCount(folder.id);
        const fSize = getFolderSize(folder.id);
        return `<div data-item-id="${folder.id}" class="drive-card group relative rounded-2xl bg-white dark:bg-slate-900 border ${selected ? 'border-blue-500 ring-2 ring-blue-500/20' : 'border-slate-200/90 dark:border-slate-800 hover:border-blue-300 dark:hover:border-slate-700'} p-3.5 flex items-center justify-between gap-3 cursor-pointer shadow-2xs hover:shadow-md transition">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-500 flex items-center justify-center shrink-0">
              <i data-lucide="folder" class="w-5 h-5 fill-amber-500/20"></i>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <p class="font-semibold text-sm text-slate-800 dark:text-slate-100 truncate">${escapeHtml(folder.name)}</p>
                ${folder.shared ? '<i data-lucide="users" class="w-3.5 h-3.5 text-blue-500 shrink-0" title="Dibagikan"></i>' : ''}
              </div>
              <p class="text-xs text-slate-400 dark:text-slate-500 truncate">${count} item • ${formatBytes(fSize)}</p>
            </div>
          </div>
          <div class="flex items-center gap-0.5 shrink-0">
            ${!folder.trashed ? `<button type="button" data-action="star" data-id="${folder.id}" title="${folder.starred ? 'Hapus Bintang' : 'Beri Bintang'}" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 ${folder.starred ? 'text-amber-400' : 'text-slate-400 opacity-70 group-hover:opacity-100'} transition">
              <i data-lucide="star" class="w-4 h-4 ${folder.starred ? 'fill-amber-400' : ''}"></i>
            </button>` : ''}
            <button type="button" data-action="menu" data-id="${folder.id}" title="Aksi Lainnya" class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition">
              <i data-lucide="more-vertical" class="w-4 h-4"></i>
            </button>
          </div>
        </div>`;
      }

      function getImagePreviewSrc(file) {
        if (file.dataUrl) return file.dataUrl;
        if (IS_SERVER_MODE && file.category === 'image') return getServerFileUrl(file, false);
        return null;
      }

      function renderFileCardHtml(file) {
        const selected = state.selectedId === file.id;
        const vis = getCategoryVisual(file);
        const imgSrc = getImagePreviewSrc(file);
        let previewArea = '';

        if (file.category === 'image' && imgSrc) {
          previewArea = `<div class="h-32 w-full rounded-xl bg-slate-100 dark:bg-slate-800 overflow-hidden flex items-center justify-center">
            <img src="${imgSrc}" alt="${escapeHtml(file.name)}" class="w-full h-full object-cover max-w-full">
          </div>`;
        } else if (typeof file.textContent === 'string' && file.textContent.trim().length > 0) {
          const snippet = escapeHtml(file.textContent.slice(0, 140));
          previewArea = `<div class="h-32 w-full rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800 p-3 overflow-hidden relative">
            <pre class="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 whitespace-pre-wrap font-mono break-words">${snippet}</pre>
            <div class="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-slate-50 dark:from-slate-800/90 to-transparent"></div>
          </div>`;
        } else {
          previewArea = `<div class="h-32 w-full rounded-xl ${vis.bg} flex flex-col items-center justify-center gap-1.5">
            <i data-lucide="${vis.icon}" class="w-9 h-9 ${vis.color}"></i>
            <span class="text-[11px] font-medium text-slate-500 dark:text-slate-400 uppercase">${escapeHtml((file.name.split('.').pop() || vis.label).slice(0, 8))}</span>
          </div>`;
        }

        return `<div data-item-id="${file.id}" class="drive-card group rounded-2xl bg-white dark:bg-slate-900 border ${selected ? 'border-blue-500 ring-2 ring-blue-500/20' : 'border-slate-200/90 dark:border-slate-800 hover:border-blue-300 dark:hover:border-slate-700'} p-3 flex flex-col justify-between gap-3 cursor-pointer shadow-2xs hover:shadow-md transition">
          ${previewArea}
          <div class="flex items-start justify-between gap-2">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-8 h-8 rounded-lg ${vis.bg} ${vis.color} flex items-center justify-center shrink-0">
                <i data-lucide="${vis.icon}" class="w-4 h-4"></i>
              </div>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <p class="font-semibold text-xs sm:text-sm text-slate-800 dark:text-slate-100 truncate" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</p>
                  ${file.shared ? '<i data-lucide="link-2" class="w-3.5 h-3.5 text-blue-500 shrink-0" title="Link Dibagikan"></i>' : ''}
                </div>
                <p class="text-[11px] text-slate-400 dark:text-slate-500 truncate">${formatBytes(file.size)} • ${formatDate(file.updatedAt)}</p>
              </div>
            </div>
            <div class="flex items-center shrink-0">
              ${!file.trashed ? `<button type="button" data-action="star" data-id="${file.id}" title="${file.starred ? 'Hapus Bintang' : 'Beri Bintang'}" class="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 ${file.starred ? 'text-amber-400' : 'text-slate-400'} transition">
                <i data-lucide="star" class="w-4 h-4 ${file.starred ? 'fill-amber-400' : ''}"></i>
              </button>` : ''}
              <button type="button" data-action="menu" data-id="${file.id}" title="Menu Aksi" class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition">
                <i data-lucide="more-vertical" class="w-4 h-4"></i>
              </button>
            </div>
          </div>
        </div>`;
      }

      function renderListViewHtml(items) {
        const rows = items.map(function (item) {
          const vis = getCategoryVisual(item);
          const selected = state.selectedId === item.id;
          const sizeText = item.type === 'folder' ? formatBytes(getFolderSize(item.id)) : formatBytes(item.size);
          const parentFolder = item.parentId ? getItemById(item.parentId) : null;
          const locName = parentFolder ? parentFolder.name : 'Drive Saya';

          return `<tr data-item-id="${item.id}" class="drive-card border-b border-slate-100 dark:border-slate-800/80 ${selected ? 'bg-blue-50/70 dark:bg-blue-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'} cursor-pointer transition">
            <td class="py-3 px-4">
              <div class="flex items-center gap-3 min-w-0">
                <div class="w-8 h-8 rounded-lg ${vis.bg} ${vis.color} flex items-center justify-center shrink-0">
                  <i data-lucide="${vis.icon}" class="w-4 h-4"></i>
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="font-medium text-sm text-slate-800 dark:text-slate-100 truncate max-w-[200px] sm:max-w-xs">${escapeHtml(item.name)}</span>
                    ${item.shared ? '<span class="px-1.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950 text-blue-600 dark:text-blue-400 text-[10px] font-semibold">Dibagikan</span>' : ''}
                  </div>
                  <span class="text-xs text-slate-400 sm:hidden">${sizeText} • ${formatDate(item.updatedAt)}</span>
                </div>
              </div>
            </td>
            <td class="py-3 px-3 text-xs text-slate-500 dark:text-slate-400 hidden md:table-cell">${escapeHtml(locName)}</td>
            <td class="py-3 px-3 text-xs text-slate-500 dark:text-slate-400 hidden sm:table-cell">${formatDate(item.updatedAt)}</td>
            <td class="py-3 px-3 text-xs text-slate-500 dark:text-slate-400 hidden sm:table-cell">${sizeText}</td>
            <td class="py-3 px-3 text-right">
              <div class="inline-flex items-center gap-1">
                ${!item.trashed ? `<button type="button" data-action="star" data-id="${item.id}" title="Bintang" class="p-1.5 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-700 ${item.starred ? 'text-amber-400' : 'text-slate-400'}">
                  <i data-lucide="star" class="w-4 h-4 ${item.starred ? 'fill-amber-400' : ''}"></i>
                </button>` : ''}
                ${!item.trashed ? `<button type="button" data-action="share" data-id="${item.id}" title="Bagikan" class="p-1.5 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400">
                  <i data-lucide="share-2" class="w-4 h-4"></i>
                </button>` : ''}
                <button type="button" data-action="menu" data-id="${item.id}" title="Aksi Lainnya" class="p-1.5 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400">
                  <i data-lucide="more-horizontal" class="w-4 h-4"></i>
                </button>
              </div>
            </td>
          </tr>`;
        }).join('');

        return `<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-2xs">
          <table class="w-full text-left border-collapse">
            <thead>
              <tr class="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 bg-slate-50/70 dark:bg-slate-900/50">
                <th class="py-2.5 px-4">Nama</th>
                <th class="py-2.5 px-3 hidden md:table-cell">Lokasi</th>
                <th class="py-2.5 px-3 hidden sm:table-cell">Terakhir Diubah</th>
                <th class="py-2.5 px-3 hidden sm:table-cell">Ukuran</th>
                <th class="py-2.5 px-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`;
      }

      function bindItemCardEvents(container) {
        container.querySelectorAll('button[data-action]').forEach(function (btn) {
          btn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            const action = btn.getAttribute('data-action');
            const id = btn.getAttribute('data-id');
            const item = getItemById(id);
            if (!item) return;

            if (action === 'star') toggleStarItem(item);
            else if (action === 'share') openShareModal(item);
            else if (action === 'menu') openItemActionsModal(item);
          });
        });

        container.querySelectorAll('.drive-card').forEach(function (card) {
          card.addEventListener('click', function () {
            const id = card.getAttribute('data-item-id');
            const item = getItemById(id);
            if (!item) return;

            state.selectedId = id;
            if (item.trashed) {
              openItemActionsModal(item);
              renderAll();
              return;
            }

            if (item.type === 'folder') {
              state.currentNav = 'my-drive';
              state.currentFolderId = item.id;
              state.searchQuery = '';
              document.getElementById('searchInput').value = '';
              document.getElementById('clearSearchBtn').classList.add('hidden');
              state.selectedId = null;
              renderAll();
            } else {
              renderAll();
              openFilePreviewModal(item);
            }
          });
        });
      }

      function renderDetailPanel() {
        const drawer = document.getElementById('detailDrawer');
        const content = document.getElementById('detailContent');
        if (!state.showDetail) {
          drawer.classList.add('hidden');
          drawer.classList.remove('flex');
          return;
        }
        drawer.classList.remove('hidden');
        drawer.classList.add('flex');

        const item = state.selectedId ? getItemById(state.selectedId) : null;
        if (!item) {
          const used = getTotalUsedBytes();
          const currentFolder = state.currentFolderId ? getItemById(state.currentFolderId) : null;
          content.innerHTML = `
            <div class="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 class="font-bold text-sm text-slate-900 dark:text-white">${currentFolder ? escapeHtml(currentFolder.name) : 'Drive Saya'}</h3>
              <button id="closeDetailInnerBtn" type="button" class="p-1 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <div class="py-8 text-center">
              <div class="w-14 h-14 mx-auto rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-3">
                <i data-lucide="cloud" class="w-7 h-7"></i>
              </div>
              <p class="text-xs font-medium text-slate-600 dark:text-slate-300">Pilih file atau klik menu titik tiga pada item untuk melihat detail lengkapnya.</p>
              <div class="mt-6 p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 text-left space-y-1.5 text-xs">
                <div class="flex justify-between"><span class="text-slate-400">Mode Penyimpanan</span><span class="font-semibold">${IS_SERVER_MODE ? 'Disk VPS Server' : 'Browser Cloud'}</span></div>
                <div class="flex justify-between"><span class="text-slate-400">Total Item Aktif</span><span class="font-semibold">${state.items.filter((i) => !i.trashed).length}</span></div>
                <div class="flex justify-between"><span class="text-slate-400">Total Terpakai</span><span class="font-semibold">${formatBytes(used)}</span></div>
                <div class="flex justify-between"><span class="text-slate-400">Kuota Cloud</span><span class="font-semibold">${formatBytes(state.quotaBytes)}</span></div>
              </div>
            </div>
          `;
          document.getElementById('closeDetailInnerBtn').addEventListener('click', function () {
            state.showDetail = false;
            renderAll();
          });
          return;
        }

        const vis = getCategoryVisual(item);
        const parent = item.parentId ? getItemById(item.parentId) : null;
        const sizeVal = item.type === 'folder' ? formatBytes(getFolderSize(item.id)) : formatBytes(item.size);

        content.innerHTML = `
          <div class="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <h3 class="font-bold text-sm text-slate-900 dark:text-white truncate pr-2">Detail Item</h3>
            <button id="closeDetailInnerBtn" type="button" class="p-1 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
              <i data-lucide="x" class="w-4 h-4"></i>
            </button>
          </div>
          <div class="py-4 space-y-4">
            <div class="p-4 rounded-2xl ${vis.bg} flex flex-col items-center text-center">
              <i data-lucide="${vis.icon}" class="w-10 h-10 ${vis.color} mb-2"></i>
              <p class="font-bold text-sm text-slate-900 dark:text-white break-all">${escapeHtml(item.name)}</p>
              <span class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">${vis.label} • ${sizeVal}</span>
            </div>

            <div class="grid grid-cols-2 gap-2">
              ${!item.trashed && item.type === 'file' ? `<button id="detailPreviewBtn" type="button" class="py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition">
                <i data-lucide="eye" class="w-3.5 h-3.5"></i><span>Buka</span>
              </button>
              <button id="detailDownloadBtn" type="button" class="py-2 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition">
                <i data-lucide="download" class="w-3.5 h-3.5"></i><span>Unduh</span>
              </button>` : ''}
            </div>

            <div class="space-y-2.5 text-xs border-t border-slate-100 dark:border-slate-800 pt-3">
              <div class="flex justify-between gap-2">
                <span class="text-slate-400">Lokasi</span>
                <span class="font-medium text-right">${parent ? escapeHtml(parent.name) : 'Drive Saya'}</span>
              </div>
              <div class="flex justify-between gap-2">
                <span class="text-slate-400">Akses Berbagi</span>
                <span class="font-medium text-right">${item.shared ? 'Publik (Link Aktif)' : 'Pribadi'}</span>
              </div>
              <div class="flex justify-between gap-2">
                <span class="text-slate-400">Diubah</span>
                <span class="font-medium text-right">${formatDate(item.updatedAt)}</span>
              </div>
              <div class="flex justify-between gap-2">
                <span class="text-slate-400">Dibuat</span>
                <span class="font-medium text-right">${formatDate(item.createdAt)}</span>
              </div>
            </div>

            <div class="border-t border-slate-100 dark:border-slate-800 pt-3">
              <label for="detailDescInput" class="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">Deskripsi / Catatan</label>
              <textarea id="detailDescInput" rows="3" placeholder="Tambahkan keterangan file..." class="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2.5 text-xs focus:outline-none focus:border-blue-500">${escapeHtml(item.description || '')}</textarea>
              <button id="saveDetailDescBtn" type="button" class="mt-2 w-full py-1.5 rounded-xl bg-slate-900 dark:bg-blue-600 text-white text-xs font-semibold hover:opacity-90 transition">Simpan Deskripsi</button>
            </div>
          </div>
        `;

        document.getElementById('closeDetailInnerBtn').addEventListener('click', function () {
          state.showDetail = false;
          renderAll();
        });
        const prevBtn = document.getElementById('detailPreviewBtn');
        if (prevBtn) prevBtn.addEventListener('click', () => openFilePreviewModal(item));
        const dlBtn = document.getElementById('detailDownloadBtn');
        if (dlBtn) dlBtn.addEventListener('click', () => downloadFileItem(item));
        document.getElementById('saveDetailDescBtn').addEventListener('click', async function () {
          const nextDesc = document.getElementById('detailDescInput').value.trim();
          await patchItemState(item, { description: nextDesc });
          showToast('Deskripsi berhasil disimpan');
        });
      }

      // Unified Mutations (Server API or Browser IndexedDB)
      async function patchItemState(item, patch) {
        if (IS_SERVER_MODE) {
          try {
            const res = await apiFetch('/api/items/' + encodeURIComponent(item.id), {
              method: 'PATCH',
              jsonBody: patch
            });
            Object.assign(item, res.item);
            renderAll();
            return item;
          } catch (err) {
            showToast(err.message, 'error');
            throw err;
          }
        } else {
          Object.assign(item, patch, { updatedAt: Date.now() });
          dbPutItem(item);
          renderAll();
          return item;
        }
      }

      async function toggleStarItem(item) {
        await patchItemState(item, { starred: !item.starred });
        showToast(item.starred ? `"${item.name}" ditambahkan ke Berbintang` : `"${item.name}" dihapus dari Berbintang`);
      }

      async function moveToTrash(item) {
        closeModal();
        await patchItemState(item, { trashed: true });
        showToast(`"${item.name}" dipindahkan ke Sampah`, 'info', 'Urungkan', function () {
          patchItemState(item, { trashed: false });
        });
      }

      async function restoreFromTrash(item) {
        closeModal();
        if (!IS_SERVER_MODE && item.parentId) {
          const parent = getItemById(item.parentId);
          if (!parent || parent.trashed) item.parentId = null;
        }
        await patchItemState(item, { trashed: false, parentId: item.parentId });
        showToast(`"${item.name}" berhasil dipulihkan`);
      }

      async function deletePermanently(item) {
        closeModal();
        if (IS_SERVER_MODE) {
          try {
            await apiFetch('/api/items/' + encodeURIComponent(item.id), { method: 'DELETE' });
            await refreshServerItems();
            showToast(`"${item.name}" dihapus secara permanen`);
          } catch (err) {
            showToast(err.message, 'error');
          }
          return;
        }

        const toRemove = [item.id];
        if (item.type === 'folder') {
          const collectChildren = function (pid) {
            state.items.forEach(function (ch) {
              if (ch.parentId === pid) {
                toRemove.push(ch.id);
                if (ch.type === 'folder') collectChildren(ch.id);
              }
            });
          };
          collectChildren(item.id);
        }
        state.items = state.items.filter((it) => !toRemove.includes(it.id));
        toRemove.forEach(dbDeleteItem);
        if (toRemove.includes(state.selectedId)) state.selectedId = null;
        showToast(`"${item.name}" dihapus secara permanen`);
        renderAll();
      }

      function downloadFileItem(item) {
        if (item.type === 'folder') {
          const children = state.items.filter((i) => !i.trashed && i.parentId === item.id);
          const blob = new Blob([JSON.stringify({ folder: item.name, exportedAt: new Date().toISOString(), items: children.map((c) => ({ name: c.name, type: c.type, size: c.size })) }, null, 2)], { type: 'application/json' });
          triggerBlobDownload(blob, item.name + '_daftar_isi.json');
          return;
        }

        if (IS_SERVER_MODE) {
          const a = document.createElement('a');
          a.href = getServerFileUrl(item, true);
          a.download = item.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          showToast(`Mengunduh "${item.name}" dari VPS`);
          return;
        }

        if (item.dataUrl) {
          const a = document.createElement('a');
          a.href = item.dataUrl;
          a.download = item.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          showToast(`Mengunduh "${item.name}"`);
          return;
        }

        const blob = new Blob([item.textContent || ''], { type: item.mimeType || 'text/plain;charset=utf-8' });
        triggerBlobDownload(blob, item.name);
      }

      function triggerBlobDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToast(`Mengunduh "${filename}"`);
      }

      // Upload Handler (Streaming XHR in VPS Mode, FileReader in Browser Mode)
      async function handleUploadedFiles(fileList) {
        if (!fileList || fileList.length === 0) return;
        const filesArr = Array.from(fileList);
        const currentUsed = getTotalUsedBytes();
        const incomingBytes = filesArr.reduce((acc, f) => acc + (f.size || 0), 0);

        if (currentUsed + incomingBytes > state.quotaBytes) {
          showToast('Penyimpanan tidak cukup! Hapus beberapa file terlebih dahulu.', 'error');
          return;
        }

        const baseParentId = state.currentNav === 'my-drive' ? state.currentFolderId : null;

        if (IS_SERVER_MODE) {
          const wrap = document.getElementById('uploadProgressBarWrap');
          const lbl = document.getElementById('uploadProgressLabel');
          const pctEl = document.getElementById('uploadProgressPct');
          wrap.classList.remove('hidden');

          let uploadedCount = 0;
          for (let i = 0; i < filesArr.length; i++) {
            const file = filesArr[i];
            lbl.textContent = `Mengunggah (${i + 1}/${filesArr.length}): ${file.name}`;
            pctEl.textContent = '0%';

            try {
              await new Promise((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open('POST', '/api/files/upload', true);
                xhr.setRequestHeader('Authorization', 'Bearer ' + state.authToken);
                xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
                xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
                if (baseParentId) xhr.setRequestHeader('X-Parent-Id', baseParentId);
                if (file.webkitRelativePath) {
                  xhr.setRequestHeader('X-Relative-Path', encodeURIComponent(file.webkitRelativePath));
                }
                xhr.upload.onprogress = function (ev) {
                  if (ev.lengthComputable) {
                    pctEl.textContent = Math.round((ev.loaded / ev.total) * 100) + '%';
                  }
                };
                xhr.onload = function () {
                  if (xhr.status >= 200 && xhr.status < 300) resolve();
                  else {
                    let msg = 'Gagal mengunggah file';
                    try { msg = JSON.parse(xhr.responseText).error || msg; } catch (e) {}
                    reject(new Error(msg));
                  }
                };
                xhr.onerror = () => reject(new Error('Koneksi jaringan terputus saat mengunggah.'));
                xhr.send(file);
              });
              uploadedCount++;
            } catch (err) {
              showToast(err.message, 'error');
            }
          }

          wrap.classList.add('hidden');
          await refreshServerItems();
          if (uploadedCount > 0) {
            state.currentNav = 'my-drive';
            showToast(`${uploadedCount} file berhasil disimpan ke disk VPS`);
            renderAll();
          }
          return;
        }

        // Browser / Canvas Mode Upload
        const folderPathCache = {};
        function ensureRelativeFolders(relPath) {
          if (!relPath || !relPath.includes('/')) return baseParentId;
          const parts = relPath.split('/');
          parts.pop();
          let parentId = baseParentId;
          let pathKey = '';

          for (const folderName of parts) {
            if (!folderName) continue;
            pathKey += '/' + folderName;
            if (folderPathCache[pathKey]) {
              parentId = folderPathCache[pathKey];
              continue;
            }
            const existing = state.items.find((it) => !it.trashed && it.type === 'folder' && it.parentId === parentId && it.name === folderName);
            if (existing) {
              parentId = existing.id;
              folderPathCache[pathKey] = existing.id;
            } else {
              const newFld = {
                id: uid('fld'),
                name: folderName,
                type: 'folder',
                category: 'folder',
                mimeType: 'inode/directory',
                parentId: parentId,
                size: 0,
                starred: false,
                shared: false,
                shareAccess: 'restricted',
                shareRole: 'viewer',
                collaborators: [],
                trashed: false,
                description: 'Folder diunggah dari perangkat',
                createdAt: Date.now(),
                updatedAt: Date.now()
              };
              state.items.push(newFld);
              dbPutItem(newFld);
              parentId = newFld.id;
              folderPathCache[pathKey] = newFld.id;
            }
          }
          return parentId;
        }

        let processed = 0;
        filesArr.forEach(function (file) {
          const targetParentId = ensureRelativeFolders(file.webkitRelativePath || '');
          const category = detectCategory(file.name, file.type);
          const isTextLike = file.type.startsWith('text/') || /\.(md|markdown|txt|csv|json|js|ts|html|css|xml|yml|yaml|py|log)$/i.test(file.name);

          const reader = new FileReader();
          reader.onload = function (ev) {
            const result = ev.target.result;
            const newItem = {
              id: uid('fil'),
              name: file.name,
              type: 'file',
              category: category,
              mimeType: file.type || 'application/octet-stream',
              parentId: targetParentId,
              textContent: isTextLike && typeof result === 'string' ? result : null,
              dataUrl: !isTextLike && typeof result === 'string' ? result : null,
              size: file.size || (typeof result === 'string' ? result.length : 0),
              starred: false,
              shared: false,
              shareAccess: 'restricted',
              shareRole: 'viewer',
              collaborators: [],
              trashed: false,
              description: '',
              createdAt: Date.now(),
              updatedAt: Date.now()
            };

            if (/\.svg$/i.test(file.name) && typeof result === 'string') {
              if (result.startsWith('data:')) {
                newItem.dataUrl = result;
              } else {
                newItem.textContent = result;
                newItem.dataUrl = 'data:image/svg+xml;utf8,' + encodeURIComponent(result);
              }
            }

            state.items.push(newItem);
            dbPutItem(newItem);
            processed++;
            if (processed === filesArr.length) {
              state.currentNav = 'my-drive';
              showToast(`${processed} file berhasil diunggah ke AwanDrive`);
              renderAll();
            }
          };

          if (isTextLike) reader.readAsText(file);
          else reader.readAsDataURL(file);
        });
      }

      function openModal(htmlContent) {
        const backdrop = document.getElementById('modalBackdrop');
        const box = document.getElementById('modalBox');
        box.innerHTML = htmlContent;
        backdrop.classList.remove('hidden');
        if (window.lucide) window.lucide.createIcons();
      }

      function closeModal() {
        document.getElementById('modalBackdrop').classList.add('hidden');
        document.getElementById('modalBox').innerHTML = '';
      }

      function closePreviewModal() {
        document.getElementById('previewBackdrop').classList.add('hidden');
        document.getElementById('previewBox').innerHTML = '';
      }

      // Self-Hosted Installation Guide Modal (PC / Laptop, Docker, VPS)
      const REPO_URL = 'https://github.com/adisaputra7/awandrive';
      const INSTALL_GUIDES = {
        pc: {
          label: 'PC / Laptop',
          icon: 'laptop',
          intro: 'Jalankan AwanDrive di komputer Windows, macOS, atau Linux Anda sendiri. Cukup Node.js 18+ — tanpa npm install.',
          steps: [
            { title: '1. Pasang Node.js 18+ (LTS)', cmd: 'node -v' , note: 'Unduh dari nodejs.org bila perintah ini belum menampilkan versi v18 atau lebih baru.' },
            { title: '2. Unduh kode sumber', cmd: 'git clone https://github.com/adisaputra7/awandrive.git && cd awandrive' },
            { title: '3. Jalankan server', cmd: 'npm start', note: 'Buka http://localhost:3000 di browser. Akun pertama yang mendaftar otomatis menjadi admin.' }
          ],
          doc: 'docs/INSTALL-PC.md'
        },
        docker: {
          label: 'Docker',
          icon: 'container',
          intro: 'Cara tercepat untuk PC maupun server. Data tersimpan persisten di folder ./data.',
          steps: [
            { title: '1. Unduh kode & salin konfigurasi', cmd: 'git clone https://github.com/adisaputra7/awandrive.git && cd awandrive && cp .env.example .env' },
            { title: '2. Bangun & jalankan container', cmd: 'docker compose up -d --build', note: 'Akses di http://IP-ANDA:3000. Cek log dengan: docker compose logs -f' }
          ],
          doc: 'docs/INSTALL-SERVER.md#opsi-a--docker-compose-direkomendasikan'
        },
        vps: {
          label: 'Server / VPS',
          icon: 'server',
          intro: 'Installer otomatis Ubuntu/Debian: Node.js 20, user sistem, layanan systemd, dan Nginx reverse proxy.',
          steps: [
            { title: '1. Unduh kode di VPS', cmd: 'git clone https://github.com/adisaputra7/awandrive.git && cd awandrive' },
            { title: '2. Jalankan installer (dengan domain)', cmd: 'sudo bash deploy/install-vps.sh drive.domainanda.com' },
            { title: '3. Aktifkan HTTPS gratis', cmd: 'sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx -d drive.domainanda.com' }
          ],
          doc: 'docs/INSTALL-SERVER.md'
        }
      };

      function openDeployGuideModal(activeKey) {
        const key = INSTALL_GUIDES[activeKey] ? activeKey : 'pc';
        const guide = INSTALL_GUIDES[key];
        const tabs = Object.keys(INSTALL_GUIDES).map(function (k) {
          const g = INSTALL_GUIDES[k];
          const active = k === key;
          return `<button type="button" data-guide-tab="${k}" class="flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-bold transition ${active ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}">
            <i data-lucide="${g.icon}" class="w-3.5 h-3.5"></i><span>${escapeHtml(g.label)}</span>
          </button>`;
        }).join('');
        const steps = guide.steps.map(function (st) {
          return `
            <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-bold text-slate-800 dark:text-slate-100">${escapeHtml(st.title)}</span>
                <button type="button" data-copy-cmd="${escapeHtml(st.cmd)}" class="shrink-0 inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 font-semibold hover:underline">
                  <i data-lucide="copy" class="w-3 h-3"></i><span>Salin</span>
                </button>
              </div>
              <code class="block font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all bg-white/70 dark:bg-slate-900/60 rounded-lg px-2.5 py-1.5">${escapeHtml(st.cmd)}</code>
              ${st.note ? `<p class="text-[11px] text-slate-500 dark:text-slate-400">${escapeHtml(st.note)}</p>` : ''}
            </div>`;
        }).join('');

        openModal(`
          <div class="p-6 space-y-4 max-h-[85vh] overflow-y-auto custom-scroll">
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <i data-lucide="rocket" class="w-5 h-5 text-blue-600"></i>
                <span>Pasang AwanDrive Sendiri</span>
              </h3>
              <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>

            <div class="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-slate-800">${tabs}</div>

            <p class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">${escapeHtml(guide.intro)}</p>

            <div class="space-y-3 text-xs">${steps}</div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <a href="${REPO_URL}/blob/main/${guide.doc}" target="_blank" rel="noopener" class="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline">
                <i data-lucide="book-open" class="w-3.5 h-3.5"></i><span>Dokumentasi lengkap di GitHub</span>
              </a>
              <button id="modalDoneBtn" type="button" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">Tutup</button>
            </div>
          </div>
        `);

        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
        document.getElementById('modalDoneBtn').addEventListener('click', closeModal);
        document.querySelectorAll('button[data-guide-tab]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            openDeployGuideModal(btn.getAttribute('data-guide-tab'));
          });
        });
        document.querySelectorAll('button[data-copy-cmd]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            copyTextToClipboard(btn.getAttribute('data-copy-cmd'), 'Perintah berhasil disalin');
          });
        });
      }

      function openNewFolderModal() {
        openModal(`
          <div class="p-6">
            <div class="flex items-center justify-between mb-4">
              <h3 class="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <i data-lucide="folder-plus" class="w-5 h-5 text-amber-500"></i>
                <span>Buat Folder Baru</span>
              </h3>
              <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <form id="newFolderForm" class="space-y-4">
              <div>
                <label for="folderNameInput" class="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">Nama Folder</label>
                <input id="folderNameInput" type="text" required maxlength="100" value="Folder Tanpa Judul" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:border-blue-500">
              </div>
              <div class="flex items-center justify-end gap-2 pt-2">
                <button id="modalCancelBtn" type="button" class="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>
                <button type="submit" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">Buat Folder</button>
              </div>
            </form>
          </div>
        `);

        const input = document.getElementById('folderNameInput');
        input.focus();
        input.select();

        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
        document.getElementById('modalCancelBtn').addEventListener('click', closeModal);
        document.getElementById('newFolderForm').addEventListener('submit', async function (ev) {
          ev.preventDefault();
          const name = input.value.trim();
          if (!name) return;
          const parentId = state.currentNav === 'my-drive' ? state.currentFolderId : null;

          if (IS_SERVER_MODE) {
            try {
              const res = await apiFetch('/api/folders', {
                method: 'POST',
                jsonBody: { name, parentId }
              });
              state.items.push(res.item);
              state.currentNav = 'my-drive';
              closeModal();
              showToast(`Folder "${name}" berhasil dibuat`);
              renderAll();
            } catch (err) {
              showToast(err.message, 'error');
            }
            return;
          }

          const folder = {
            id: uid('fld'),
            name,
            type: 'folder',
            category: 'folder',
            mimeType: 'inode/directory',
            parentId,
            size: 0,
            starred: false,
            shared: false,
            shareAccess: 'restricted',
            shareRole: 'viewer',
            collaborators: [],
            trashed: false,
            description: '',
            createdAt: Date.now(),
            updatedAt: Date.now()
          };
          state.items.push(folder);
          dbPutItem(folder);
          state.currentNav = 'my-drive';
          closeModal();
          showToast(`Folder "${name}" berhasil dibuat`);
          renderAll();
        });
      }

      function openNewDocModal() {
        openModal(`
          <div class="p-6">
            <div class="flex items-center justify-between mb-4">
              <h3 class="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <i data-lucide="file-plus-2" class="w-5 h-5 text-blue-600"></i>
                <span>Dokumen Cloud Baru</span>
              </h3>
              <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <form id="newDocForm" class="space-y-3.5">
              <div>
                <label for="docNameInput" class="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Nama File</label>
                <input id="docNameInput" type="text" required value="Catatan_Baru.md" class="w-full px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:border-blue-500">
              </div>
              <div>
                <label for="docBodyInput" class="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Isi Dokumen</label>
                <textarea id="docBodyInput" rows="7" placeholder="Tulis catatan, kode, atau daftar tugas Anda di sini..." class="w-full px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-mono focus:outline-none focus:border-blue-500"></textarea>
              </div>
              <div class="flex items-center justify-end gap-2 pt-1">
                <button id="modalCancelBtn" type="button" class="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>
                <button type="submit" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">Simpan ke Cloud</button>
              </div>
            </form>
          </div>
        `);

        document.getElementById('docNameInput').focus();
        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
        document.getElementById('modalCancelBtn').addEventListener('click', closeModal);
        document.getElementById('newDocForm').addEventListener('submit', async function (ev) {
          ev.preventDefault();
          let name = document.getElementById('docNameInput').value.trim();
          if (!name) return;
          if (!name.includes('.')) name += '.txt';
          const body = document.getElementById('docBodyInput').value;
          const parentId = state.currentNav === 'my-drive' ? state.currentFolderId : null;

          if (IS_SERVER_MODE) {
            try {
              const res = await apiFetch('/api/docs', {
                method: 'POST',
                jsonBody: { name, content: body, parentId }
              });
              state.items.push(res.item);
              state.currentNav = 'my-drive';
              closeModal();
              showToast(`Dokumen "${name}" disimpan ke VPS`);
              renderAll();
            } catch (err) {
              showToast(err.message, 'error');
            }
            return;
          }

          const docItem = {
            id: uid('fil'),
            name,
            type: 'file',
            category: detectCategory(name, 'text/plain'),
            mimeType: name.endsWith('.md') ? 'text/markdown' : 'text/plain',
            parentId,
            textContent: body,
            dataUrl: null,
            size: new Blob([body]).size,
            starred: false,
            shared: false,
            shareAccess: 'restricted',
            shareRole: 'viewer',
            collaborators: [],
            trashed: false,
            description: '',
            createdAt: Date.now(),
            updatedAt: Date.now()
          };
          state.items.push(docItem);
          dbPutItem(docItem);
          state.currentNav = 'my-drive';
          closeModal();
          showToast(`Dokumen "${name}" disimpan ke AwanDrive`);
          renderAll();
        });
      }

      function openItemActionsModal(item) {
        const vis = getCategoryVisual(item);
        state.selectedId = item.id;

        if (item.trashed) {
          openModal(`
            <div class="p-6">
              <div class="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 mb-4">
                <div class="flex items-center gap-2.5 min-w-0">
                  <div class="w-9 h-9 rounded-xl ${vis.bg} ${vis.color} flex items-center justify-center shrink-0">
                    <i data-lucide="${vis.icon}" class="w-4 h-4"></i>
                  </div>
                  <div class="min-w-0">
                    <p class="font-bold text-sm text-slate-900 dark:text-white truncate">${escapeHtml(item.name)}</p>
                    <p class="text-xs text-rose-500">Berada di Sampah</p>
                  </div>
                </div>
                <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                  <i data-lucide="x" class="w-4 h-4"></i>
                </button>
              </div>
              <div class="space-y-1.5">
                <button id="actRestoreBtn" type="button" class="w-full px-4 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-3 text-emerald-600 dark:text-emerald-400">
                  <i data-lucide="rotate-ccw" class="w-4 h-4"></i>
                  <span>Pulihkan Item</span>
                </button>
                <button id="actDeletePermBtn" type="button" class="w-full px-4 py-2.5 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/60 text-sm font-medium flex items-center gap-3 text-rose-600 dark:text-rose-400">
                  <i data-lucide="trash-2" class="w-4 h-4"></i>
                  <span>Hapus Permanen</span>
                </button>
              </div>
            </div>
          `);
          document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
          document.getElementById('actRestoreBtn').addEventListener('click', () => restoreFromTrash(item));
          document.getElementById('actDeletePermBtn').addEventListener('click', () => deletePermanently(item));
          return;
        }

        openModal(`
          <div class="p-5">
            <div class="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 mb-3">
              <div class="flex items-center gap-2.5 min-w-0">
                <div class="w-9 h-9 rounded-xl ${vis.bg} ${vis.color} flex items-center justify-center shrink-0">
                  <i data-lucide="${vis.icon}" class="w-4 h-4"></i>
                </div>
                <div class="min-w-0">
                  <p class="font-bold text-sm text-slate-900 dark:text-white truncate">${escapeHtml(item.name)}</p>
                  <p class="text-xs text-slate-400">${item.type === 'folder' ? formatBytes(getFolderSize(item.id)) : formatBytes(item.size)} • ${formatDate(item.updatedAt)}</p>
                </div>
              </div>
              <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <div class="grid grid-cols-1 gap-1">
              <button id="actOpenBtn" type="button" class="w-full px-3.5 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-3">
                <i data-lucide="${item.type === 'folder' ? 'folder-open' : 'eye'}" class="w-4 h-4 text-blue-500"></i>
                <span>${item.type === 'folder' ? 'Buka Folder' : 'Pratinjau / Edit'}</span>
              </button>
              <button id="actShareBtn" type="button" class="w-full px-3.5 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-3">
                <i data-lucide="share-2" class="w-4 h-4 text-indigo-500"></i>
                <span>Bagikan & Kelola Link</span>
              </button>
              <button id="actStarBtn" type="button" class="w-full px-3.5 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-3">
                <i data-lucide="star" class="w-4 h-4 text-amber-500"></i>
                <span>${item.starred ? 'Hapus dari Berbintang' : 'Tambahkan ke Berbintang'}</span>
              </button>
              <button id="actRenameBtn" type="button" class="w-full px-3.5 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-3">
                <i data-lucide="pencil" class="w-4 h-4 text-slate-500"></i>
                <span>Ganti Nama</span>
              </button>
              <button id="actMoveBtn" type="button" class="w-full px-3.5 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-3">
                <i data-lucide="folder-input" class="w-4 h-4 text-emerald-500"></i>
                <span>Pindahkan ke Folder Lain</span>
              </button>
              <button id="actInfoBtn" type="button" class="w-full px-3.5 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-3">
                <i data-lucide="info" class="w-4 h-4 text-cyan-500"></i>
                <span>Lihat Detail & Catatan</span>
              </button>
              <button id="actDownloadBtn" type="button" class="w-full px-3.5 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-3">
                <i data-lucide="download" class="w-4 h-4 text-slate-500"></i>
                <span>${item.type === 'folder' ? 'Ekspor Daftar Isi (JSON)' : 'Unduh File'}</span>
              </button>
              <div class="my-1 border-t border-slate-100 dark:border-slate-800"></div>
              <button id="actTrashBtn" type="button" class="w-full px-3.5 py-2.5 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 text-sm font-medium flex items-center gap-3">
                <i data-lucide="trash-2" class="w-4 h-4"></i>
                <span>Pindahkan ke Sampah</span>
              </button>
            </div>
          </div>
        `);

        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
        document.getElementById('actOpenBtn').addEventListener('click', function () {
          closeModal();
          if (item.type === 'folder') {
            state.currentNav = 'my-drive';
            state.currentFolderId = item.id;
            renderAll();
          } else {
            openFilePreviewModal(item);
          }
        });
        document.getElementById('actShareBtn').addEventListener('click', () => openShareModal(item));
        document.getElementById('actStarBtn').addEventListener('click', function () {
          closeModal();
          toggleStarItem(item);
        });
        document.getElementById('actRenameBtn').addEventListener('click', () => openRenameModal(item));
        document.getElementById('actMoveBtn').addEventListener('click', () => openMoveModal(item));
        document.getElementById('actInfoBtn').addEventListener('click', function () {
          closeModal();
          state.selectedId = item.id;
          state.showDetail = true;
          renderAll();
        });
        document.getElementById('actDownloadBtn').addEventListener('click', function () {
          closeModal();
          downloadFileItem(item);
        });
        document.getElementById('actTrashBtn').addEventListener('click', () => moveToTrash(item));
      }

      function openRenameModal(item) {
        openModal(`
          <div class="p-6">
            <div class="flex items-center justify-between mb-4">
              <h3 class="text-base font-bold text-slate-900 dark:text-white">Ganti Nama</h3>
              <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <form id="renameForm" class="space-y-4">
              <input id="renameInput" type="text" required maxlength="140" value="${escapeHtml(item.name)}" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:border-blue-500">
              <div class="flex justify-end gap-2">
                <button id="modalCancelBtn" type="button" class="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>
                <button type="submit" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">Simpan</button>
              </div>
            </form>
          </div>
        `);

        const input = document.getElementById('renameInput');
        input.focus();
        input.select();

        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
        document.getElementById('modalCancelBtn').addEventListener('click', closeModal);
        document.getElementById('renameForm').addEventListener('submit', async function (ev) {
          ev.preventDefault();
          const val = input.value.trim();
          if (!val) return;
          const cat = item.type === 'file' ? detectCategory(val, item.mimeType) : 'folder';
          await patchItemState(item, { name: val, category: cat });
          closeModal();
          showToast('Nama berhasil diperbarui');
        });
      }

      function openMoveModal(item) {
        const validFolders = state.items.filter(function (f) {
          if (f.trashed || f.type !== 'folder') return false;
          if (item.type === 'folder' && isDescendantFolder(item.id, f.id)) return false;
          return true;
        });

        const optionsHtml = [
          `<label class="flex items-center gap-3 p-3 rounded-xl border ${item.parentId === null ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/40' : 'border-slate-200 dark:border-slate-800'} cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60">
            <input type="radio" name="targetFolder" value="__root__" ${item.parentId === null ? 'checked' : ''} class="accent-blue-600">
            <i data-lucide="hard-drive" class="w-4 h-4 text-blue-600"></i>
            <span class="text-sm font-medium">Drive Saya (Folder Utama)</span>
          </label>`
        ].concat(validFolders.map(function (fld) {
          const checked = item.parentId === fld.id;
          return `<label class="flex items-center gap-3 p-3 rounded-xl border ${checked ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/40' : 'border-slate-200 dark:border-slate-800'} cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60">
            <input type="radio" name="targetFolder" value="${fld.id}" ${checked ? 'checked' : ''} class="accent-blue-600">
            <i data-lucide="folder" class="w-4 h-4 text-amber-500"></i>
            <span class="text-sm font-medium truncate">${escapeHtml(fld.name)}</span>
          </label>`;
        })).join('');

        openModal(`
          <div class="p-6">
            <div class="flex items-center justify-between mb-3">
              <h3 class="text-base font-bold text-slate-900 dark:text-white">Pindahkan "${escapeHtml(item.name)}"</h3>
              <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <p class="text-xs text-slate-500 dark:text-slate-400 mb-3">Pilih folder tujuan penyimpanan:</p>
            <form id="moveForm" class="space-y-3">
              <div class="max-h-60 overflow-y-auto space-y-2 pr-1 custom-scroll">${optionsHtml}</div>
              <div class="flex justify-end gap-2 pt-2">
                <button id="modalCancelBtn" type="button" class="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>
                <button type="submit" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">Pindahkan Di Sini</button>
              </div>
            </form>
          </div>
        `);

        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
        document.getElementById('modalCancelBtn').addEventListener('click', closeModal);
        document.getElementById('moveForm').addEventListener('submit', async function (ev) {
          ev.preventDefault();
          const selected = document.querySelector('input[name="targetFolder"]:checked');
          if (!selected) return;
          const val = selected.value === '__root__' ? null : selected.value;
          await patchItemState(item, { parentId: val });
          const destFolder = val ? getItemById(val) : null;
          closeModal();
          showToast(`Dipindahkan ke "${destFolder ? destFolder.name : 'Drive Saya'}"`);
        });
      }

      function computeShareUrl(item) {
        if (IS_SERVER_MODE && item.shareToken) {
          return window.location.origin + '/s/' + item.shareToken;
        }
        return 'https://awandrive.cloud/s/' + item.id + '?role=' + (item.shareRole || 'viewer');
      }

      function openShareModal(item) {
        const collabs = Array.isArray(item.collaborators) ? item.collaborators : [];

        openModal(`
          <div class="p-6 space-y-4">
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2 truncate pr-2">
                <i data-lucide="share-2" class="w-5 h-5 text-blue-600 shrink-0"></i>
                <span class="truncate">Bagikan "${escapeHtml(item.name)}"</span>
              </h3>
              <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>

            <form id="addCollabForm" class="flex gap-2">
              <input id="collabEmailInput" type="email" placeholder="Tambahkan email rekan..." class="flex-1 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm focus:outline-none focus:border-blue-500">
              <button type="submit" class="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-blue-600 text-white text-xs font-semibold shrink-0 hover:opacity-90 transition">Undang</button>
            </form>

            <div id="collabListContainer" class="space-y-1.5 max-h-28 overflow-y-auto custom-scroll">
              ${collabs.length === 0
                ? '<p class="text-xs text-slate-400">Belum ada kolaborator khusus yang diundang.</p>'
                : collabs.map((em, i) => `
                  <div class="flex items-center justify-between px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 text-xs">
                    <span class="font-medium truncate">${escapeHtml(em)}</span>
                    <button type="button" data-remove-collab="${i}" class="text-rose-500 hover:underline ml-2">Hapus</button>
                  </div>
                `).join('')}
            </div>

            <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 space-y-3">
              <div class="flex items-center justify-between gap-2">
                <div>
                  <p class="text-xs font-bold text-slate-800 dark:text-slate-100">Akses Link Umum</p>
                  <p class="text-[11px] text-slate-500 dark:text-slate-400">${item.shared ? 'Siapa saja yang memiliki link dapat mengakses' : 'Hanya orang yang diundang yang dapat membuka'}</p>
                </div>
                <select id="shareAccessSelect" class="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold">
                  <option value="restricted" ${!item.shared ? 'selected' : ''}>Dibatasi</option>
                  <option value="anyone" ${item.shared ? 'selected' : ''}>Publik (Link)</option>
                </select>
              </div>

              ${item.shared ? `
              <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700">
                <span class="text-xs text-slate-500 dark:text-slate-400">Peran penerima link:</span>
                <select id="shareRoleSelect" class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium">
                  <option value="viewer" ${item.shareRole !== 'editor' ? 'selected' : ''}>Pelihat (Viewer)</option>
                  <option value="editor" ${item.shareRole === 'editor' ? 'selected' : ''}>Pengedit (Editor)</option>
                </select>
              </div>` : ''}
            </div>

            <div class="flex items-center justify-between gap-2 pt-1">
              <button id="copyShareLinkBtn" type="button" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-100 transition">
                <i data-lucide="copy" class="w-3.5 h-3.5"></i>
                <span>Salin Link</span>
              </button>
              <button id="doneShareBtn" type="button" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition">Selesai</button>
            </div>
          </div>
        `);

        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
        document.getElementById('doneShareBtn').addEventListener('click', closeModal);

        document.getElementById('addCollabForm').addEventListener('submit', async function (ev) {
          ev.preventDefault();
          const email = document.getElementById('collabEmailInput').value.trim();
          if (!email) return;
          const next = Array.isArray(item.collaborators) ? item.collaborators.slice() : [];
          if (!next.includes(email)) {
            next.push(email);
            await patchItemState(item, { collaborators: next, shared: true });
            openShareModal(item);
            showToast(`${email} ditambahkan sebagai kolaborator`);
          }
        });

        document.querySelectorAll('button[data-remove-collab]').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            const idx = Number(btn.getAttribute('data-remove-collab'));
            const next = (item.collaborators || []).slice();
            next.splice(idx, 1);
            await patchItemState(item, { collaborators: next });
            openShareModal(item);
          });
        });

        document.getElementById('shareAccessSelect').addEventListener('change', async function (ev) {
          const isPublic = ev.target.value === 'anyone';
          await patchItemState(item, { shared: isPublic });
          openShareModal(item);
        });

        const roleSel = document.getElementById('shareRoleSelect');
        if (roleSel) {
          roleSel.addEventListener('change', async function (ev) {
            await patchItemState(item, { shareRole: ev.target.value });
          });
        }

        document.getElementById('copyShareLinkBtn').addEventListener('click', async function () {
          if (!item.shared) {
            await patchItemState(item, { shared: true });
          }
          copyTextToClipboard(computeShareUrl(item), 'Link berbagi berhasil disalin ke clipboard');
        });
      }

      function openStorageBreakdownModal() {
        const totals = { document: 0, image: 0, media: 0, data: 0 };
        let trashBytes = 0;

        state.items.forEach(function (it) {
          if (it.type !== 'file') return;
          const sz = Number(it.size) || 0;
          if (it.trashed) trashBytes += sz;
          else totals[it.category] = (totals[it.category] || 0) + sz;
        });

        const used = getTotalUsedBytes();
        const quota = state.quotaBytes || DEFAULT_BROWSER_QUOTA;
        const rows = [
          { label: 'Dokumen & Catatan', bytes: totals.document, color: 'bg-blue-500' },
          { label: 'Gambar & Desain', bytes: totals.image, color: 'bg-emerald-500' },
          { label: 'Audio & Video', bytes: totals.media, color: 'bg-purple-500' },
          { label: 'Data, CSV & Arsip', bytes: totals.data, color: 'bg-cyan-500' },
          { label: 'File di Sampah', bytes: trashBytes, color: 'bg-rose-500' }
        ];

        openModal(`
          <div class="p-6 space-y-4">
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <i data-lucide="pie-chart" class="w-5 h-5 text-blue-600"></i>
                <span>Rincian Penyimpanan Cloud</span>
              </h3>
              <button id="modalCloseBtn" type="button" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">
                <i data-lucide="x" class="w-4 h-4"></i>
              </button>
            </div>
            <div class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700">
              <div class="flex items-baseline justify-between mb-2">
                <span class="text-xl font-extrabold text-slate-900 dark:text-white">${formatBytes(used)}</span>
                <span class="text-xs text-slate-500">dari kuota ${formatBytes(quota)}</span>
              </div>
              <div class="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <div class="h-full bg-blue-600 rounded-full" style="width: ${Math.max(2, Math.min(100, (used / quota) * 100))}%"></div>
              </div>
            </div>
            <div class="space-y-2.5">
              ${rows.map((r) => `
                <div class="flex items-center justify-between text-xs sm:text-sm">
                  <span class="flex items-center gap-2.5 text-slate-700 dark:text-slate-200">
                    <span class="w-3 h-3 rounded-full ${r.color}"></span>
                    <span>${r.label}</span>
                  </span>
                  <span class="font-semibold text-slate-900 dark:text-white">${formatBytes(r.bytes)}</span>
                </div>
              `).join('')}
            </div>
            <div class="flex justify-end pt-2">
              <button id="modalDoneBtn" type="button" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">Tutup</button>
            </div>
          </div>
        `);

        document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
        document.getElementById('modalDoneBtn').addEventListener('click', closeModal);
      }

      function openEmptyTrashModal() {
        const trashedCount = state.items.filter((i) => i.trashed).length;
        if (trashedCount === 0) return;

        openModal(`
          <div class="p-6 space-y-4">
            <div class="flex items-center gap-3 text-rose-600 dark:text-rose-400">
              <div class="w-10 h-10 rounded-2xl bg-rose-100 dark:bg-rose-950 flex items-center justify-center shrink-0">
                <i data-lucide="alert-triangle" class="w-5 h-5"></i>
              </div>
              <div>
                <h3 class="text-base font-bold text-slate-900 dark:text-white">Kosongkan Sampah?</h3>
                <p class="text-xs text-slate-500 dark:text-slate-400">${trashedCount} item di Sampah akan dihapus selamanya.</p>
              </div>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button id="modalCancelBtn" type="button" class="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>
              <button id="confirmEmptyTrashBtn" type="button" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold">Hapus Selamanya</button>
            </div>
          </div>
        `);

        document.getElementById('modalCancelBtn').addEventListener('click', closeModal);
        document.getElementById('confirmEmptyTrashBtn').addEventListener('click', async function () {
          if (IS_SERVER_MODE) {
            try {
              await apiFetch('/api/trash', { method: 'DELETE' });
              await refreshServerItems();
              state.selectedId = null;
              closeModal();
              showToast('Sampah di server VPS berhasil dikosongkan');
              renderAll();
            } catch (err) {
              showToast(err.message, 'error');
            }
            return;
          }

          const trashedIds = state.items.filter((i) => i.trashed).map((i) => i.id);
          state.items = state.items.filter((i) => !i.trashed);
          trashedIds.forEach(dbDeleteItem);
          state.selectedId = null;
          closeModal();
          showToast('Sampah berhasil dikosongkan');
          renderAll();
        });
      }

      async function openFilePreviewModal(item) {
        const backdrop = document.getElementById('previewBackdrop');
        const box = document.getElementById('previewBox');
        const vis = getCategoryVisual(item);
        const editable = isTextEditable(item);
        const mediaUrl = item.dataUrl || (IS_SERVER_MODE ? getServerFileUrl(item, false) : null);

        if (IS_SERVER_MODE && editable && item.textContent == null) {
          try {
            const rawRes = await window.fetch(getServerFileUrl(item, false));
            if (rawRes.ok) item.textContent = await rawRes.text();
          } catch (e) {}
        }

        let bodyHtml = '';
        if (item.category === 'image' && mediaUrl) {
          bodyHtml = `<div class="flex-1 bg-slate-100 dark:bg-slate-950 p-4 flex items-center justify-center overflow-auto min-h-[300px]">
            <img src="${mediaUrl}" alt="${escapeHtml(item.name)}" class="max-h-[68vh] max-w-full h-auto rounded-xl shadow-md object-contain">
          </div>`;
        } else if (item.category === 'media' && mediaUrl) {
          if ((item.mimeType || '').startsWith('audio/')) {
            bodyHtml = `<div class="flex-1 p-10 flex flex-col items-center justify-center gap-4 bg-slate-50 dark:bg-slate-950">
              <div class="w-16 h-16 rounded-2xl bg-purple-500/10 text-purple-500 flex items-center justify-center"><i data-lucide="music" class="w-8 h-8"></i></div>
              <audio controls src="${mediaUrl}" class="w-full max-w-md"></audio>
            </div>`;
          } else {
            bodyHtml = `<div class="flex-1 p-4 flex items-center justify-center bg-black">
              <video controls src="${mediaUrl}" class="max-h-[68vh] max-w-full rounded-xl"></video>
            </div>`;
          }
        } else if (editable) {
          bodyHtml = `<div class="flex-1 flex flex-col min-h-[340px] p-4 bg-slate-50 dark:bg-slate-950">
            <div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-2">
              <span>Mode Editor Cloud Aktif — Anda dapat mengubah isi file secara langsung</span>
              <span id="editorCharCount">${(item.textContent || '').length} karakter</span>
            </div>
            <textarea id="previewTextEditor" class="flex-1 w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 text-xs sm:text-sm font-mono leading-relaxed text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500 resize-none custom-scroll">${escapeHtml(item.textContent || '')}</textarea>
          </div>`;
        } else {
          bodyHtml = `<div class="flex-1 p-10 flex flex-col items-center justify-center text-center min-h-[280px]">
            <div class="w-16 h-16 rounded-2xl ${vis.bg} ${vis.color} flex items-center justify-center mb-3">
              <i data-lucide="${vis.icon}" class="w-8 h-8"></i>
            </div>
            <p class="font-bold text-base text-slate-900 dark:text-white">${escapeHtml(item.name)}</p>
            <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">${escapeHtml(item.mimeType || 'File Biner')} • ${formatBytes(item.size)}</p>
            <p class="text-xs text-slate-400 max-w-sm mt-3">File ini siap diunduh atau dibagikan menggunakan tautan cloud AwanDrive.</p>
          </div>`;
        }

        box.innerHTML = `
          <div class="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-8 h-8 rounded-lg ${vis.bg} ${vis.color} flex items-center justify-center shrink-0">
                <i data-lucide="${vis.icon}" class="w-4 h-4"></i>
              </div>
              <div class="min-w-0">
                <h3 class="font-bold text-sm text-slate-900 dark:text-white truncate max-w-[220px] sm:max-w-md">${escapeHtml(item.name)}</h3>
                <p class="text-[11px] text-slate-400">${formatBytes(item.size)} • Diubah ${formatDate(item.updatedAt)}</p>
              </div>
            </div>
            <div class="flex items-center gap-1.5">
              ${editable ? `<button id="saveEditorChangesBtn" type="button" class="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 transition">
                <i data-lucide="save" class="w-3.5 h-3.5"></i>
                <span>Simpan Perubahan</span>
              </button>` : ''}
              <button id="previewShareBtn" type="button" class="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300" title="Bagikan">
                <i data-lucide="share-2" class="w-4 h-4"></i>
              </button>
              <button id="previewDownloadBtn" type="button" class="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300" title="Unduh">
                <i data-lucide="download" class="w-4 h-4"></i>
              </button>
              <button id="closePreviewBtn" type="button" class="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500">
                <i data-lucide="x" class="w-5 h-5"></i>
              </button>
            </div>
          </div>
          ${bodyHtml}
        `;

        backdrop.classList.remove('hidden');
        if (window.lucide) window.lucide.createIcons();

        document.getElementById('closePreviewBtn').addEventListener('click', closePreviewModal);
        document.getElementById('previewDownloadBtn').addEventListener('click', () => downloadFileItem(item));
        document.getElementById('previewShareBtn').addEventListener('click', function () {
          closePreviewModal();
          openShareModal(item);
        });

        const editor = document.getElementById('previewTextEditor');
        if (editor) {
          editor.addEventListener('input', function () {
            document.getElementById('editorCharCount').textContent = editor.value.length + ' karakter';
          });
        }

        const saveBtn = document.getElementById('saveEditorChangesBtn');
        if (saveBtn && editor) {
          saveBtn.addEventListener('click', async function () {
            if (IS_SERVER_MODE) {
              try {
                const res = await apiFetch('/api/files/' + encodeURIComponent(item.id) + '/content', {
                  method: 'PUT',
                  jsonBody: { content: editor.value }
                });
                Object.assign(item, res.item);
                showToast(`Perubahan pada "${item.name}" disimpan ke VPS`);
                renderAll();
              } catch (err) {
                showToast(err.message, 'error');
              }
              return;
            }

            item.textContent = editor.value;
            item.size = new Blob([editor.value]).size;
            if (/\.svg$/i.test(item.name)) {
              item.dataUrl = 'data:image/svg+xml;utf8,' + encodeURIComponent(editor.value);
            }
            item.updatedAt = Date.now();
            dbPutItem(item);
            showToast(`Perubahan pada "${item.name}" berhasil disimpan`);
            renderAll();
          });
        }
      }

      function toggleMobileSidebar(forceOpen) {
        const panel = document.getElementById('sidebarPanel');
        const backdrop = document.getElementById('sidebarBackdrop');
        const isOpen = !panel.classList.contains('-translate-x-full');
        const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : !isOpen;

        if (nextOpen) {
          panel.classList.remove('-translate-x-full');
          backdrop.classList.remove('hidden');
        } else {
          panel.classList.add('-translate-x-full');
          backdrop.classList.add('hidden');
        }
      }

      // VPS Auth Flows
      function setAuthTab(mode) {
        state.authMode = mode;
        const loginTab = document.getElementById('tabLoginBtn');
        const regTab = document.getElementById('tabRegisterBtn');
        const nameField = document.getElementById('authNameField');
        const submitBtn = document.getElementById('authSubmitBtn');
        document.getElementById('authErrorBox').classList.add('hidden');

        if (mode === 'register') {
          regTab.className = 'py-2 rounded-xl text-xs font-bold transition bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-2xs';
          loginTab.className = 'py-2 rounded-xl text-xs font-bold transition text-slate-500 dark:text-slate-400';
          nameField.classList.remove('hidden');
          submitBtn.textContent = 'Buat Akun & Masuk';
        } else {
          loginTab.className = 'py-2 rounded-xl text-xs font-bold transition bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-2xs';
          regTab.className = 'py-2 rounded-xl text-xs font-bold transition text-slate-500 dark:text-slate-400';
          nameField.classList.add('hidden');
          submitBtn.textContent = 'Masuk ke Server Cloud';
        }
      }

      function handleLogout() {
        state.authToken = '';
        state.currentUser = null;
        state.items = [];
        savePref('authToken', '');
        renderAll();
      }

      async function refreshServerItems() {
        const data = await apiFetch('/api/items');
        state.items = data.items || [];
        if (data.quotaBytes) state.quotaBytes = data.quotaBytes;
      }

      function bindGlobalControls() {
        document.getElementById('tabLoginBtn').addEventListener('click', () => setAuthTab('login'));
        document.getElementById('tabRegisterBtn').addEventListener('click', () => setAuthTab('register'));

        document.getElementById('authForm').addEventListener('submit', async function (ev) {
          ev.preventDefault();
          if (!IS_SERVER_MODE) return;
          const errBox = document.getElementById('authErrorBox');
          errBox.classList.add('hidden');

          const name = document.getElementById('authNameInput').value.trim();
          const email = document.getElementById('authEmailInput').value.trim();
          const password = document.getElementById('authPasswordInput').value;
          const endpoint = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';

          try {
            const data = await apiFetch(endpoint, {
              method: 'POST',
              jsonBody: state.authMode === 'register' ? { name, email, password } : { email, password }
            });
            state.authToken = data.token;
            state.currentUser = data.user;
            state.quotaBytes = data.quotaBytes || state.quotaBytes;
            savePref('authToken', data.token);
            await refreshServerItems();
            renderAll();
            showToast(`Selamat datang, ${data.user.name}!`);
          } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
          }
        });

        document.getElementById('logoutBtn').addEventListener('click', handleLogout);
        document.getElementById('openDeployGuideBtn').addEventListener('click', function () { openDeployGuideModal('pc'); });

        document.getElementById('mobileMenuBtn').addEventListener('click', () => toggleMobileSidebar(true));
        document.getElementById('closeSidebarBtn').addEventListener('click', () => toggleMobileSidebar(false));
        document.getElementById('sidebarBackdrop').addEventListener('click', () => toggleMobileSidebar(false));

        document.getElementById('logoHomeBtn').addEventListener('click', function () {
          state.currentNav = 'my-drive';
          state.currentFolderId = null;
          state.searchQuery = '';
          document.getElementById('searchInput').value = '';
          document.getElementById('clearSearchBtn').classList.add('hidden');
          renderAll();
        });

        const newBtn = document.getElementById('newActionBtn');
        const newMenu = document.getElementById('newActionMenu');
        newBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          newMenu.classList.toggle('hidden');
        });
        document.addEventListener('click', function () {
          newMenu.classList.add('hidden');
        });

        document.getElementById('menuNewFolderBtn').addEventListener('click', function () {
          toggleMobileSidebar(false);
          openNewFolderModal();
        });
        document.getElementById('menuNewDocBtn').addEventListener('click', function () {
          toggleMobileSidebar(false);
          openNewDocModal();
        });
        document.getElementById('menuUploadFileBtn').addEventListener('click', function () {
          toggleMobileSidebar(false);
          document.getElementById('fileUploadInput').click();
        });
        document.getElementById('menuUploadFolderBtn').addEventListener('click', function () {
          toggleMobileSidebar(false);
          document.getElementById('folderUploadInput').click();
        });
        document.getElementById('quickUploadTopBtn').addEventListener('click', function () {
          document.getElementById('fileUploadInput').click();
        });

        document.getElementById('fileUploadInput').addEventListener('change', function (ev) {
          handleUploadedFiles(ev.target.files);
          ev.target.value = '';
        });
        document.getElementById('folderUploadInput').addEventListener('change', function (ev) {
          handleUploadedFiles(ev.target.files);
          ev.target.value = '';
        });

        document.querySelectorAll('.nav-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            const target = btn.getAttribute('data-nav');
            state.currentNav = target;
            if (target === 'my-drive') state.currentFolderId = null;
            state.selectedId = null;
            toggleMobileSidebar(false);
            renderAll();
          });
        });

        const searchInput = document.getElementById('searchInput');
        const clearSearchBtn = document.getElementById('clearSearchBtn');
        searchInput.addEventListener('input', function () {
          state.searchQuery = searchInput.value;
          clearSearchBtn.classList.toggle('hidden', !searchInput.value);
          renderAll();
        });
        clearSearchBtn.addEventListener('click', function () {
          state.searchQuery = '';
          searchInput.value = '';
          clearSearchBtn.classList.add('hidden');
          renderAll();
        });

        document.querySelectorAll('.filter-chip').forEach(function (chip) {
          chip.addEventListener('click', function () {
            state.categoryFilter = chip.getAttribute('data-filter');
            renderAll();
          });
        });

        document.getElementById('sortSelect').addEventListener('change', function (ev) {
          state.sortBy = ev.target.value;
          renderAll();
        });

        document.getElementById('viewGridBtn').addEventListener('click', function () {
          state.viewMode = 'grid';
          savePref('viewMode', 'grid');
          renderAll();
        });
        document.getElementById('viewListBtn').addEventListener('click', function () {
          state.viewMode = 'list';
          savePref('viewMode', 'list');
          renderAll();
        });

        document.getElementById('toggleDetailBtn').addEventListener('click', function () {
          state.showDetail = !state.showDetail;
          renderAll();
        });

        document.getElementById('themeToggleBtn').addEventListener('click', function () {
          state.darkMode = !state.darkMode;
          savePref('darkMode', state.darkMode);
          renderAll();
        });

        document.getElementById('openStorageModalBtn').addEventListener('click', openStorageBreakdownModal);
        document.getElementById('storageInfoTopBtn').addEventListener('click', openStorageBreakdownModal);
        document.getElementById('emptyTrashBtn').addEventListener('click', openEmptyTrashModal);

        document.getElementById('modalBackdrop').addEventListener('click', function (ev) {
          if (ev.target.id === 'modalBackdrop') closeModal();
        });
        document.getElementById('previewBackdrop').addEventListener('click', function (ev) {
          if (ev.target.id === 'previewBackdrop') closePreviewModal();
        });

        document.addEventListener('keydown', function (ev) {
          if (ev.key === 'Escape') {
            closePreviewModal();
            closeModal();
            newMenu.classList.add('hidden');
          }
        });

        const dropZone = document.getElementById('dropZoneMain');
        const dragOverlay = document.getElementById('dragOverlay');
        let dragDepth = 0;

        dropZone.addEventListener('dragenter', function (ev) {
          ev.preventDefault();
          dragDepth++;
          dragOverlay.classList.remove('hidden');
        });
        dropZone.addEventListener('dragover', function (ev) {
          ev.preventDefault();
        });
        dropZone.addEventListener('dragleave', function (ev) {
          ev.preventDefault();
          dragDepth = Math.max(0, dragDepth - 1);
          if (dragDepth === 0) dragOverlay.classList.add('hidden');
        });
        dropZone.addEventListener('drop', function (ev) {
          ev.preventDefault();
          dragDepth = 0;
          dragOverlay.classList.add('hidden');
          if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length > 0) {
            handleUploadedFiles(ev.dataTransfer.files);
          }
        });
      }

      async function init() {
        state.darkMode = loadPref('darkMode', false);
        state.viewMode = loadPref('viewMode', 'grid');
        bindGlobalControls();

        if (IS_SERVER_MODE) {
          const savedToken = loadPref('authToken', '');
          if (savedToken) {
            state.authToken = savedToken;
            try {
              const me = await apiFetch('/api/auth/me');
              state.currentUser = me.user;
              state.quotaBytes = me.quotaBytes || state.quotaBytes;
              await refreshServerItems();
            } catch (e) {
              state.authToken = '';
              state.currentUser = null;
            }
          }
          renderAll();
          return;
        }

        state.db = await openDatabase();
        const stored = await dbGetAll(state.db);
        if (stored && stored.length > 0) {
          state.items = stored;
        } else {
          state.items = STARTER_ITEMS.map((item) => Object.assign({}, item));
          state.items.forEach(dbPutItem);
        }
        renderAll();
      }

      init();
    })();
