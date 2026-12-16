'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { loadConfig } = require('./config');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');
const { DriveDatabase } = require('./db');

function detectCategory(name, mime) {
  const lower = String(name || '').toLowerCase();
  const m = String(mime || '').toLowerCase();
  if (m.startsWith('image/') || /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/.test(lower)) return 'image';
  if (m.startsWith('video/') || m.startsWith('audio/') || /\.(mp4|webm|ogg|mp3|wav|m4a|flac)$/.test(lower)) return 'media';
  if (/\.(csv|json|xml|zip|rar|7z|tar|gz|sql|xlsx|xls)$/.test(lower) || m.includes('json') || m.includes('csv') || m.includes('zip')) return 'data';
  return 'document';
}

function isTextEditableName(name, mime) {
  const lower = String(name || '').toLowerCase();
  const m = String(mime || '').toLowerCase();
  if (m.startsWith('text/')) return true;
  return /\.(txt|md|markdown|csv|json|js|ts|html|css|xml|yml|yaml|py|sh|log|ini|conf)$/.test(lower);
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
  return `${i === 0 ? val : val.toFixed(val >= 10 ? 1 : 2)} ${units[i]}`;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function streamDiskFile(req, res, filePath, mimeType, downloadName, asAttachment) {
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { error: 'File fisik tidak ditemukan di disk server.' });
    return;
  }
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const safeName = encodeURIComponent(downloadName || 'file').replace(/['()]/g, escape);
  const disposition = `${asAttachment ? 'attachment' : 'inline'}; filename*=UTF-8''${safeName}`;
  const range = req.headers.range;

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const start = match[1] ? parseInt(match[1], 10) : 0;
    const end = match[2] ? parseInt(match[2], 10) : total - 1;
    if (start >= total || end >= total || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': mimeType || 'application/octet-stream',
      'Content-Disposition': disposition,
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Accept-Ranges': 'bytes',
    'Content-Length': total,
    'Content-Type': mimeType || 'application/octet-stream',
    'Content-Disposition': disposition,
    'X-Content-Type-Options': 'nosniff'
  });
  fs.createReadStream(filePath).pipe(res);
}

function sanitizeUser(u) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    quotaBytes: u.quotaBytes,
    createdAt: u.createdAt
  };
}

function createAppServer(customOverrides = {}) {
  const config = loadConfig(customOverrides);
  const db = new DriveDatabase(config);
  const publicHtmlPath = path.resolve(__dirname, '..', 'public', 'index.html');

  function authenticate(req, urlObj) {
    let token = null;
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else if (urlObj && urlObj.searchParams.get('token')) {
      token = urlObj.searchParams.get('token');
    }
    if (!token) return null;
    const payload = verifyToken(token, config.jwtSecret);
    if (!payload || !payload.sub) return null;
    return db.findUserById(payload.sub);
  }

  function serializeItemForClient(item) {
    const out = { ...item };
    delete out.diskFilename;
    if (item.type === 'file' && item.diskFilename && isTextEditableName(item.name, item.mimeType) && item.size <= 256 * 1024) {
      const fp = path.join(config.uploadsDir, path.basename(item.diskFilename));
      if (fs.existsSync(fp)) {
        try {
          out.textContent = fs.readFileSync(fp, 'utf8');
        } catch {
          out.textContent = null;
        }
      }
    }
    return out;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = urlObj.pathname;
      const method = req.method || 'GET';

      // 1. Healthcheck
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          mode: 'vps',
          allowRegistration: config.allowRegistration || db.getUserCount() === 0,
          maxUploadMB: config.maxUploadMB
        });
      }

      // 2. Auth: Register
      if (method === 'POST' && pathname === '/api/auth/register') {
        if (!config.allowRegistration && db.getUserCount() > 0) {
          return sendJson(res, 403, { error: 'Pendaftaran pengguna baru telah dinonaktifkan oleh administrator VPS.' });
        }
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!name || !email || !email.includes('@')) {
          return sendJson(res, 400, { error: 'Nama lengkap dan alamat email valid wajib diisi.' });
        }
        if (password.length < 6) {
          return sendJson(res, 400, { error: 'Kata sandi minimal 6 karakter.' });
        }
        if (db.findUserByEmail(email)) {
          return sendJson(res, 409, { error: 'Email tersebut sudah terdaftar.' });
        }

        const user = db.createUser({
          name,
          email,
          passwordHash: hashPassword(password)
        });
        const token = signToken({ sub: user.id, role: user.role }, config.jwtSecret);
        return sendJson(res, 201, {
          token,
          user: sanitizeUser(user),
          usedBytes: db.getUserUsedBytes(user.id),
          quotaBytes: user.quotaBytes
        });
      }

      // 3. Auth: Login
      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const user = db.findUserByEmail(email);

        if (!user || !verifyPassword(password, user.passwordHash)) {
          return sendJson(res, 401, { error: 'Email atau kata sandi salah.' });
        }
        const token = signToken({ sub: user.id, role: user.role }, config.jwtSecret);
        return sendJson(res, 200, {
          token,
          user: sanitizeUser(user),
          usedBytes: db.getUserUsedBytes(user.id),
          quotaBytes: user.quotaBytes
        });
      }

      // 4. Public Share Landing Page & Download (/s/:token)
      const shareMatch = /^\/s\/([A-Za-z0-9_-]+)(\/download)?$/.exec(pathname);
      if (method === 'GET' && shareMatch) {
        const shareToken = shareMatch[1];
        const isDownload = Boolean(shareMatch[2]);
        const sharedItem = db.findSharedItemByToken(shareToken);

        if (!sharedItem) {
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end('<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tautan Tidak Ditemukan — AwanDrive</title><script src="https://cdn.tailwindcss.com/3.4.17"></script></head><body class="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6"><div class="max-w-md text-center space-y-3"><h1 class="text-2xl font-bold">Tautan Tidak Aktif</h1><p class="text-sm text-slate-400">File ini mungkin telah dihapus atau akses tautan publiknya telah ditutup oleh pemilik.</p></div></body></html>');
        }

        if (sharedItem.type === 'folder') {
          const children = db.data.items.filter((i) => i.ownerId === sharedItem.ownerId && !i.trashed && i.parentId === sharedItem.id);
          if (isDownload) {
            return sendJson(res, 200, {
              folder: sharedItem.name,
              items: children.map((c) => ({ name: c.name, type: c.type, size: c.size }))
            });
          }
          const rows = children.map((c) => `<li class="py-2.5 px-3 rounded-xl bg-slate-800/70 flex justify-between text-sm"><span>${escapeHtml(c.name)}</span><span class="text-slate-400">${formatBytes(c.size)}</span></li>`).join('') || '<li class="text-slate-400 text-sm">Folder kosong</li>';
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(`<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(sharedItem.name)} — AwanDrive</title><script src="https://cdn.tailwindcss.com/3.4.17"></script></head><body class="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6"><div class="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl p-6 space-y-4"><h1 class="text-lg font-bold">Folder Dibagikan: ${escapeHtml(sharedItem.name)}</h1><ul class="space-y-2">${rows}</ul></div></body></html>`);
        }

        const diskPath = path.join(config.uploadsDir, path.basename(sharedItem.diskFilename || ''));
        if (isDownload || urlObj.searchParams.get('raw') === '1') {
          return streamDiskFile(req, res, diskPath, sharedItem.mimeType, sharedItem.name, isDownload);
        }

        let previewBlock = '';
        if (sharedItem.category === 'image') {
          previewBlock = `<div class="rounded-2xl bg-slate-950 p-3 flex justify-center"><img src="/s/${encodeURIComponent(shareToken)}?raw=1" alt="${escapeHtml(sharedItem.name)}" class="max-h-96 rounded-xl object-contain"></div>`;
        } else if (isTextEditableName(sharedItem.name, sharedItem.mimeType) && sharedItem.size <= 256 * 1024 && fs.existsSync(diskPath)) {
          const textPreview = escapeHtml(fs.readFileSync(diskPath, 'utf8').slice(0, 4000));
          previewBlock = `<pre class="rounded-2xl bg-slate-950 border border-slate-800 p-4 text-xs font-mono text-slate-300 max-h-80 overflow-auto whitespace-pre-wrap">${textPreview}</pre>`;
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(sharedItem.name)} — Dibagikan melalui AwanDrive</title>
  <script src="https://cdn.tailwindcss.com/3.4.17"></script>
</head>
<body class="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
  <div class="w-full max-w-xl bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-5">
    <div class="flex items-center justify-between border-b border-slate-800 pb-4">
      <div>
        <span class="text-xs font-semibold text-blue-400 uppercase tracking-wider">AwanDrive Self-Hosted Share</span>
        <h1 class="text-lg font-bold text-white break-all mt-0.5">${escapeHtml(sharedItem.name)}</h1>
        <p class="text-xs text-slate-400 mt-0.5">${formatBytes(sharedItem.size)} • ${escapeHtml(sharedItem.mimeType)}</p>
      </div>
    </div>
    ${previewBlock}
    <div class="flex justify-end">
      <a href="/s/${encodeURIComponent(shareToken)}/download" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition">Unduh File</a>
    </div>
  </div>
</body>
</html>`);
      }

      // 5. Protected API Routes (/api/*)
      if (pathname.startsWith('/api/')) {
        const user = authenticate(req, urlObj);
        if (!user) {
          return sendJson(res, 401, { error: 'Sesi login tidak valid atau telah berakhir.' });
        }

        if (method === 'GET' && pathname === '/api/auth/me') {
          return sendJson(res, 200, {
            user: sanitizeUser(user),
            usedBytes: db.getUserUsedBytes(user.id),
            quotaBytes: user.quotaBytes
          });
        }

        if (method === 'GET' && pathname === '/api/items') {
          const items = db.listUserItems(user.id).map(serializeItemForClient);
          return sendJson(res, 200, {
            items,
            usedBytes: db.getUserUsedBytes(user.id),
            quotaBytes: user.quotaBytes
          });
        }

        if (method === 'POST' && pathname === '/api/folders') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim().slice(0, 140);
          if (!name) return sendJson(res, 400, { error: 'Nama folder wajib diisi.' });
          const parentId = body.parentId || null;
          if (parentId && !db.getItemForUser(parentId, user.id)) {
            return sendJson(res, 404, { error: 'Folder induk tidak ditemukan.' });
          }
          const folder = db.createItem({
            ownerId: user.id,
            name,
            type: 'folder',
            category: 'folder',
            mimeType: 'inode/directory',
            parentId
          });
          return sendJson(res, 201, { item: serializeItemForClient(folder) });
        }

        if (method === 'POST' && pathname === '/api/docs') {
          const body = await readJsonBody(req);
          let name = String(body.name || '').trim().slice(0, 140);
          if (!name) return sendJson(res, 400, { error: 'Nama dokumen wajib diisi.' });
          if (!name.includes('.')) name += '.txt';
          const content = String(body.content || '');
          const byteLen = Buffer.byteLength(content, 'utf8');

          const used = db.getUserUsedBytes(user.id);
          if (used + byteLen > user.quotaBytes) {
            return sendJson(res, 413, { error: 'Kuota penyimpanan akun Anda tidak mencukupi.' });
          }

          const ext = path.extname(name).slice(0, 12) || '.txt';
          const diskFilename = `${db.uid('blob')}${ext}`;
          fs.writeFileSync(path.join(config.uploadsDir, diskFilename), content, 'utf8');

          const mimeType = name.toLowerCase().endsWith('.md') ? 'text/markdown' : 'text/plain';
          const doc = db.createItem({
            ownerId: user.id,
            name,
            type: 'file',
            category: detectCategory(name, mimeType),
            mimeType,
            parentId: body.parentId || null,
            diskFilename,
            size: byteLen
          });
          return sendJson(res, 201, {
            item: serializeItemForClient(doc),
            usedBytes: db.getUserUsedBytes(user.id)
          });
        }

        if (method === 'POST' && pathname === '/api/files/upload') {
          const rawName = decodeURIComponent(String(req.headers['x-file-name'] || 'file_unggahan.bin'));
          const cleanName = path.basename(rawName).trim().slice(0, 180) || 'file_unggahan.bin';
          const baseParentId = req.headers['x-parent-id'] ? String(req.headers['x-parent-id']) : null;
          const relativePath = req.headers['x-relative-path']
            ? decodeURIComponent(String(req.headers['x-relative-path']))
            : '';
          const mimeType = String(req.headers['content-type'] || 'application/octet-stream');

          const usedBefore = db.getUserUsedBytes(user.id);
          const ext = path.extname(cleanName).slice(0, 15);
          const diskFilename = `${db.uid('blob')}${ext}`;
          const destPath = path.join(config.uploadsDir, diskFilename);

          let received = 0;
          let abortedError = null;
          const outStream = fs.createWriteStream(destPath);

          await new Promise((resolve, reject) => {
            req.on('data', (chunk) => {
              received += chunk.length;
              if (received > config.maxUploadBytes) {
                abortedError = { code: 413, msg: `Ukuran file melebihi batas unggah maksimum (${config.maxUploadMB} MB).` };
                req.destroy();
                outStream.destroy();
                return;
              }
              if (usedBefore + received > user.quotaBytes) {
                abortedError = { code: 413, msg: 'Kuota penyimpanan akun Anda tidak mencukupi.' };
                req.destroy();
                outStream.destroy();
                return;
              }
              if (!outStream.write(chunk)) {
                req.pause();
                outStream.once('drain', () => req.resume());
              }
            });
            req.on('end', () => {
              outStream.end(() => resolve());
            });
            req.on('error', (err) => {
              outStream.destroy();
              if (abortedError) resolve();
              else reject(err);
            });
            outStream.on('error', (err) => {
              if (abortedError) resolve();
              else reject(err);
            });
          });

          if (abortedError) {
            try {
              if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            } catch {}
            return sendJson(res, abortedError.code, { error: abortedError.msg });
          }

          const resolvedParentId = db.ensureFolderHierarchy(user.id, baseParentId, relativePath);
          const newItem = db.createItem({
            ownerId: user.id,
            name: cleanName,
            type: 'file',
            category: detectCategory(cleanName, mimeType),
            mimeType,
            parentId: resolvedParentId,
            diskFilename,
            size: received
          });

          return sendJson(res, 201, {
            item: serializeItemForClient(newItem),
            usedBytes: db.getUserUsedBytes(user.id)
          });
        }

        // File content download / stream / edit: /api/files/:id/content
        const contentMatch = /^\/api\/files\/([A-Za-z0-9_-]+)\/content$/.exec(pathname);
        if (contentMatch) {
          const item = db.getItemForUser(contentMatch[1], user.id);
          if (!item || item.type !== 'file') {
            return sendJson(res, 404, { error: 'File tidak ditemukan.' });
          }
          const diskPath = path.join(config.uploadsDir, path.basename(item.diskFilename || ''));

          if (method === 'GET') {
            const asDownload = urlObj.searchParams.get('download') === '1';
            return streamDiskFile(req, res, diskPath, item.mimeType, item.name, asDownload);
          }

          if (method === 'PUT') {
            const body = await readJsonBody(req, 10 * 1024 * 1024);
            const content = String(body.content ?? '');
            const newSize = Buffer.byteLength(content, 'utf8');
            const usedOther = db.getUserUsedBytes(user.id) - (item.size || 0);
            if (usedOther + newSize > user.quotaBytes) {
              return sendJson(res, 413, { error: 'Kuota penyimpanan tidak mencukupi.' });
            }
            fs.writeFileSync(diskPath, content, 'utf8');
            db.updateItem(item, { size: newSize });
            return sendJson(res, 200, {
              item: serializeItemForClient(item),
              usedBytes: db.getUserUsedBytes(user.id)
            });
          }
        }

        // Item update & delete: /api/items/:id
        const itemMatch = /^\/api\/items\/([A-Za-z0-9_-]+)$/.exec(pathname);
        if (itemMatch) {
          const item = db.getItemForUser(itemMatch[1], user.id);
          if (!item) return sendJson(res, 404, { error: 'Item tidak ditemukan.' });

          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const patch = {};

            if (typeof body.name === 'string' && body.name.trim()) {
              patch.name = body.name.trim().slice(0, 160);
              if (item.type === 'file') {
                patch.category = detectCategory(patch.name, item.mimeType);
              }
            }
            if (body.parentId !== undefined) {
              const nextParent = body.parentId || null;
              if (nextParent) {
                const targetFld = db.getItemForUser(nextParent, user.id);
                if (!targetFld || targetFld.type !== 'folder') {
                  return sendJson(res, 400, { error: 'Folder tujuan tidak valid.' });
                }
                if (item.type === 'folder' && db.isDescendantFolder(user.id, item.id, nextParent)) {
                  return sendJson(res, 400, { error: 'Tidak dapat memindahkan folder ke dalam dirinya sendiri.' });
                }
              }
              patch.parentId = nextParent;
            }
            if (typeof body.starred === 'boolean') patch.starred = body.starred;
            if (typeof body.trashed === 'boolean') {
              patch.trashed = body.trashed;
              if (!body.trashed && item.parentId) {
                const parent = db.getItemForUser(item.parentId, user.id);
                if (!parent || parent.trashed) patch.parentId = null;
              }
            }
            if (typeof body.description === 'string') patch.description = body.description.slice(0, 1000);
            if (typeof body.shared === 'boolean') {
              patch.shared = body.shared;
              if (body.shared && !item.shareToken) {
                patch.shareToken = db.generateShareToken();
              }
            }
            if (typeof body.shareRole === 'string') patch.shareRole = body.shareRole === 'editor' ? 'editor' : 'viewer';
            if (Array.isArray(body.collaborators)) {
              patch.collaborators = body.collaborators.map((e) => String(e).trim()).filter(Boolean);
            }

            db.updateItem(item, patch);
            return sendJson(res, 200, { item: serializeItemForClient(item) });
          }

          if (method === 'DELETE') {
            const removed = db.deleteItemPermanently(user.id, item.id);
            return sendJson(res, 200, {
              removed,
              usedBytes: db.getUserUsedBytes(user.id)
            });
          }
        }

        if (method === 'DELETE' && pathname === '/api/trash') {
          const removed = db.emptyUserTrash(user.id);
          return sendJson(res, 200, {
            removed,
            usedBytes: db.getUserUsedBytes(user.id)
          });
        }

        return sendJson(res, 404, { error: 'Endpoint API tidak ditemukan.' });
      }

      // 6. Serve SPA Frontend Static Assets (index.html & app.js)
      if (method === 'GET' && pathname === '/app.js') {
        const jsPath = path.resolve(__dirname, '..', 'public', 'app.js');
        if (fs.existsSync(jsPath)) {
          const js = fs.readFileSync(jsPath, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'X-Content-Type-Options': 'nosniff'
          });
          return res.end(js);
        }
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        let html = fs.readFileSync(publicHtmlPath, 'utf8');
        if (!html.includes('AWANDRIVE_SERVER_MODE')) {
          html = html.replace(
            '</head>',
            '  <script>window.AWANDRIVE_SERVER_MODE = true;</script>\n</head>'
          );
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(html);
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    } catch (err) {
      if (err && err.message === 'INVALID_JSON') {
        return sendJson(res, 400, { error: 'Format JSON tidak valid.' });
      }
      if (err && err.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { error: 'Ukuran request terlalu besar.' });
      }
      console.error('[AwanDrive Error]', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Terjadi kesalahan internal pada server.' });
      }
    }
  });

  return { server, config, db };
}

if (require.main === module) {
  const { server, config } = createAppServer();
  server.listen(config.port, config.host, () => {
    console.log(`====================================================`);
    console.log(` AwanDrive Self-Hosted Cloud Server Aktif!`);
    console.log(` URL Lokal : http://${config.host}:${config.port}`);
    console.log(` Data Dir  : ${config.dataDir}`);
    console.log(`====================================================`);
  });
}

module.exports = { createAppServer };
