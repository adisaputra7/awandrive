'use strict';

// Black-box integration tests for the AwanDrive server binary.
// Usage: cargo build --release && node --test tests/
//        (override binary with AWANDRIVE_BIN=/path/to/awandrive)

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const ROOT = path.resolve(__dirname, '..');
const EXE = process.platform === 'win32' ? 'awandrive.exe' : 'awandrive';
const BIN = process.env.AWANDRIVE_BIN
  || [path.join(ROOT, 'target', 'release', EXE), path.join(ROOT, 'target', 'debug', EXE)].find((p) => fs.existsSync(p));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}

async function startServer(extraEnv = {}, dataDir) {
  if (!BIN) throw new Error('Binary not found. Run `cargo build --release` first or set AWANDRIVE_BIN.');
  const port = await freePort();
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'awandrive-test-'));
  const child = spawn(BIN, [], {
    cwd: dir,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, DEFAULT_QUOTA_MB: '50', MAX_UPLOAD_MB: '10', ...extraEnv },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let log = '';
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    base, dir, child, log: () => log,
    stop: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); })
  };
}

function client(base) {
  let cookie = '';
  const origin = base;
  async function req(method, p, body, extra = {}) {
    const headers = { Origin: origin, ...(extra.headers || {}) };
    if (cookie && !extra.noCookie) headers.Cookie = cookie;
    let payload = body;
    if (body !== undefined && !(body instanceof Buffer) && typeof body !== 'string') {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + p, { method, headers, body: payload, redirect: 'manual' });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return res;
  }
  return {
    req,
    get cookie() { return cookie; },
    set cookie(v) { cookie = v; },
    async json(method, p, body, extra) { const r = await req(method, p, body, extra); return { status: r.status, headers: r.headers, data: await r.json().catch(() => null) }; },
    upload(name, content, extraHeaders = {}) {
      return req('POST', '/api/files/upload', Buffer.from(content), { headers: { 'X-File-Name': encodeURIComponent(name), 'Content-Type': 'application/octet-stream', ...extraHeaders } });
    }
  };
}

test('AwanDrive v2 server', async (t) => {
  const srv = await startServer();
  t.after(async () => { await srv.stop(); fs.rmSync(srv.dir, { recursive: true, force: true }); });
  const admin = client(srv.base);
  let folderId, fileId, shareToken;

  await t.test('health reports setup required and security headers', async () => {
    const res = await fetch(srv.base + '/api/health');
    const h = await res.json();
    assert.equal(h.ok, true);
    assert.equal(h.setupRequired, true);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });

  await t.test('frontend is embedded, gzip-served and has no external scripts', async () => {
    const res = await fetch(srv.base + '/', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /assets\/app\.js\?v=/);
    assert.doesNotMatch(html, /https?:\/\/(cdn|unpkg)/);
    const css = await fetch(srv.base + '/assets/app.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('cache-control'), /immutable/);
  });

  await t.test('first registration becomes admin, sets HttpOnly cookie, rejects weak passwords', async () => {
    const weak = await admin.json('POST', '/api/auth/register', { name: 'Budi', email: 'budi@contoh.id', password: '123' });
    assert.equal(weak.status, 400);
    const r = await admin.json('POST', '/api/auth/register', { name: 'Budi Santoso', email: 'Budi@Contoh.id', password: 'passwordAman123' });
    assert.equal(r.status, 201);
    assert.equal(r.data.user.role, 'admin');
    assert.equal(r.data.user.email, 'budi@contoh.id');
    assert.equal(r.data.token, undefined, 'token must not be exposed to browser JS by default');
    assert.equal(r.data.user.passwordHash, undefined);
    const sc = r.headers.get('set-cookie');
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Strict/);
  });

  await t.test('cross-site requests with a session cookie are rejected (CSRF)', async () => {
    const r = await admin.json('POST', '/api/folders', { name: 'x' }, { headers: { Origin: 'https://evil.example' } });
    assert.equal(r.status, 403);
    const r2 = await admin.json('POST', '/api/folders', { name: 'x' }, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(r2.status, 403);
  });

  await t.test('folders, streaming upload and lightweight listing', async () => {
    const f = await admin.json('POST', '/api/folders', { name: 'Laporan' });
    assert.equal(f.status, 201);
    folderId = f.data.item.id;
    const up = await admin.upload('catatan.txt', 'Halo dari AwanDrive! Baris kedua.', { 'X-Parent-Id': folderId });
    assert.equal(up.status, 201);
    const upData = await up.json();
    fileId = upData.item.id;
    assert.equal(upData.item.parentId, folderId);
    assert.equal(upData.item.mimeType, 'text/plain; charset=utf-8');
    const list = await admin.json('GET', '/api/items');
    const item = list.data.items.find((i) => i.id === fileId);
    assert.equal(item.textContent, undefined, 'listing must not inline file contents');
    assert.equal(item.diskFilename, undefined);
    assert.match(item.preview, /Halo dari AwanDrive/);
  });

  await t.test('folder upload with relative path creates nested folders', async () => {
    const up = await admin.upload('a.txt', 'nested', { 'X-Relative-Path': encodeURIComponent('Proyek/src/a.txt') });
    assert.equal(up.status, 201);
    const { data } = await admin.json('GET', '/api/items');
    const proyek = data.items.find((i) => i.name === 'Proyek' && i.type === 'folder');
    const src = data.items.find((i) => i.name === 'src' && i.parentId === proyek.id);
    const file = data.items.find((i) => i.name === 'a.txt');
    assert.equal(file.parentId, src.id);
  });

  await t.test('path traversal in file names is neutralised', async () => {
    const up = await admin.upload('../../etc/passwd', 'x');
    const d = await up.json();
    assert.equal(d.item.name, 'passwd');
    assert.ok(fs.readdirSync(path.join(srv.dir, 'uploads')).length > 0);
    assert.ok(!fs.existsSync(path.join(srv.dir, '..', 'etc', 'passwd')));
  });

  await t.test('download supports ranges (incl. suffix), ETag and 304', async () => {
    const full = await admin.req('GET', `/api/files/${fileId}/content`);
    assert.equal(full.status, 200);
    assert.equal(await full.text(), 'Halo dari AwanDrive! Baris kedua.');
    const etag = full.headers.get('etag');
    const r1 = await admin.req('GET', `/api/files/${fileId}/content`, undefined, { headers: { Range: 'bytes=0-3' } });
    assert.equal(r1.status, 206);
    assert.equal(await r1.text(), 'Halo');
    const r2 = await admin.req('GET', `/api/files/${fileId}/content`, undefined, { headers: { Range: 'bytes=-6' } });
    assert.equal(r2.status, 206);
    assert.equal(await r2.text(), 'kedua.');
    const r3 = await admin.req('GET', `/api/files/${fileId}/content`, undefined, { headers: { Range: 'bytes=999-' } });
    assert.equal(r3.status, 416);
    const r4 = await admin.req('GET', `/api/files/${fileId}/content`, undefined, { headers: { 'If-None-Match': etag } });
    assert.equal(r4.status, 304);
    const dl = await admin.req('GET', `/api/files/${fileId}/content?download=1`);
    assert.match(dl.headers.get('content-disposition'), /^attachment/);
  });

  await t.test('uploaded HTML/SVG can never execute in the app origin (stored XSS)', async () => {
    const up = await admin.upload('evil.html', '<script>alert(document.cookie)</script>', { 'Content-Type': 'text/html' });
    const { item } = await up.json();
    assert.equal(item.mimeType, 'text/plain; charset=utf-8');
    const res = await admin.req('GET', `/api/files/${item.id}/content`);
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    const svg = await (await admin.upload('x.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')).json();
    const sres = await admin.req('GET', `/api/files/${svg.item.id}/content`);
    assert.match(sres.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
    const exe = await (await admin.upload('tool.exe', 'MZ')).json();
    const eres = await admin.req('GET', `/api/files/${exe.item.id}/content`);
    assert.equal(eres.headers.get('content-type'), 'application/octet-stream');
    assert.match(eres.headers.get('content-disposition'), /^attachment/);
  });

  await t.test('edit text content and server-side full-text search', async () => {
    const put = await admin.json('PUT', `/api/files/${fileId}/content`, { content: 'Isi baru: anggaran rahasia kuartal empat' });
    assert.equal(put.status, 200);
    assert.match(put.data.item.preview, /anggaran rahasia/);
    const s = await admin.json('GET', '/api/search?q=' + encodeURIComponent('KUARTAL EMPAT'));
    assert.deepEqual(s.data.ids, [fileId]);
  });

  await t.test('public share link with expiry, raw preview and folder child download', async () => {
    const p = await admin.json('PATCH', `/api/items/${fileId}`, { shared: true });
    shareToken = p.data.item.shareToken;
    assert.ok(shareToken && shareToken.length >= 20);
    const page = await fetch(`${srv.base}/s/${shareToken}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /catatan\.txt/);
    const dl = await fetch(`${srv.base}/s/${shareToken}/download`);
    assert.equal(await dl.text(), 'Isi baru: anggaran rahasia kuartal empat');
    const legacy = await fetch(`${srv.base}/s/${shareToken}?raw=1`);
    assert.equal(legacy.status, 200);

    const fp = await admin.json('PATCH', `/api/items/${folderId}`, { shared: true, shareExpiresDays: 7 });
    assert.ok(fp.data.item.shareExpiresAt > Date.now());
    const fpage = await (await fetch(`${srv.base}/s/${fp.data.item.shareToken}`)).text();
    assert.match(fpage, new RegExp(`/f/${fileId}`));
    const child = await fetch(`${srv.base}/s/${fp.data.item.shareToken}/f/${fileId}`);
    assert.equal(child.status, 200);

    const rot = await admin.json('PATCH', `/api/items/${fileId}`, { rotateShareToken: true });
    assert.notEqual(rot.data.item.shareToken, shareToken);
    assert.equal((await fetch(`${srv.base}/s/${shareToken}`)).status, 404);
    await admin.json('PATCH', `/api/items/${fileId}`, { shared: false });
    assert.equal((await fetch(`${srv.base}/s/${rot.data.item.shareToken}/download`)).status, 404);
  });

  await t.test('bulk move, star, trash, restore and permanent delete remove disk files', async () => {
    const a = await (await admin.upload('satu.bin', Buffer.alloc(1000))).json();
    const b = await (await admin.upload('dua.bin', Buffer.alloc(2000))).json();
    const ids = [a.item.id, b.item.id];
    assert.equal((await admin.json('POST', '/api/items/bulk', { ids, action: 'move', parentId: folderId })).status, 200);
    const starred = await admin.json('POST', '/api/items/bulk', { ids, action: 'star' });
    assert.equal(starred.status, 200);
    // the response carries the changed rows so clients can update locally without a full reload
    assert.equal(starred.data.changed, 2);
    assert.deepEqual(starred.data.items.map((i) => i.id).sort(), [...ids].sort());
    assert.ok(starred.data.items.every((i) => i.starred));
    assert.deepEqual(starred.data.removed, []);
    let { data } = await admin.json('GET', '/api/items');
    assert.ok(data.items.filter((i) => ids.includes(i.id)).every((i) => i.parentId === folderId && i.starred));
    const cyc = await admin.json('PATCH', `/api/items/${folderId}`, { parentId: folderId });
    assert.equal(cyc.status, 400, 'folder cannot be moved into itself');
    await admin.json('POST', '/api/items/bulk', { ids, action: 'trash' });
    await admin.json('POST', '/api/items/bulk', { ids: [a.item.id], action: 'restore' });
    const before = fs.readdirSync(path.join(srv.dir, 'uploads')).length;
    const empty = await admin.json('DELETE', '/api/trash');
    assert.equal(empty.data.removed, 1);
    assert.equal(fs.readdirSync(path.join(srv.dir, 'uploads')).length, before - 1);
    ({ data } = await admin.json('GET', '/api/items'));
    assert.ok(data.items.some((i) => i.id === a.item.id));
    assert.ok(!data.items.some((i) => i.id === b.item.id));
  });

  await t.test('quota and max upload size are enforced', async () => {
    let status;
    try { status = (await admin.upload('besar.bin', Buffer.alloc(11 * 1024 * 1024))).status; }
    catch { status = 413; /* server may close the socket before the body is fully sent */ }
    assert.equal(status, 413);
    const { data } = await admin.json('GET', '/api/items');
    assert.ok(!data.items.some((i) => i.name === 'besar.bin'));
    const tmp = fs.readdirSync(path.join(srv.dir, 'uploads')).filter((f) => f.startsWith('.tmp-'));
    assert.equal(tmp.length, 0, 'aborted uploads leave no temp files');
  });

  await t.test('login rate limiting kicks in after repeated failures', async () => {
    const c = client(srv.base);
    let last;
    for (let i = 0; i < 9; i++) last = await c.json('POST', '/api/auth/login', { email: 'penyerang@contoh.id', password: 'salah-' + i });
    assert.equal(last.status, 429);
    assert.ok(last.headers.get('retry-after'));
  });

  await t.test('admin can create users; regular users cannot use admin API', async () => {
    const r = await admin.json('POST', '/api/admin/users', { name: 'Siti', email: 'siti@contoh.id', password: 'sitiAman123', quotaMb: 20 });
    assert.equal(r.status, 201);
    const siti = client(srv.base);
    const login = await siti.json('POST', '/api/auth/login', { email: 'siti@contoh.id', password: 'sitiAman123', issueToken: true });
    assert.equal(login.status, 200);
    assert.ok(login.data.token, 'API clients can request a bearer token');
    assert.equal(login.data.quotaBytes, 20 * 1024 * 1024);
    assert.equal((await siti.json('GET', '/api/admin/users')).status, 403);
    // Bearer token works without cookie and is not subject to Origin checks.
    const bearer = await fetch(srv.base + '/api/items', { headers: { Authorization: 'Bearer ' + login.data.token } });
    assert.equal(bearer.status, 200);
    // Users cannot see each other's files.
    assert.equal((await siti.json('GET', `/api/files/${fileId}/content`)).status, 404);
    assert.equal((await siti.json('PATCH', `/api/items/${fileId}`, { name: 'hack' })).status, 404);
    // Disable account revokes sessions.
    await admin.json('PATCH', `/api/admin/users/${r.data.user.id}`, { disabled: true });
    assert.equal((await siti.json('GET', '/api/auth/me')).status, 401);
    assert.equal((await client(srv.base).json('POST', '/api/auth/login', { email: 'siti@contoh.id', password: 'sitiAman123' })).status, 403);
  });

  await t.test('password change revokes other sessions; logout revokes current', async () => {
    const other = client(srv.base);
    await other.json('POST', '/api/auth/login', { email: 'budi@contoh.id', password: 'passwordAman123' });
    assert.equal((await other.json('GET', '/api/auth/me')).status, 200);
    const ch = await admin.json('POST', '/api/auth/password', { currentPassword: 'passwordAman123', newPassword: 'kataSandiBaru456' });
    assert.equal(ch.status, 200);
    assert.equal((await other.json('GET', '/api/auth/me')).status, 401);
    assert.equal((await admin.json('GET', '/api/auth/me')).status, 200);
    const saved = admin.cookie;
    await admin.json('POST', '/api/auth/logout');
    admin.cookie = saved;
    assert.equal((await admin.json('GET', '/api/auth/me')).status, 401, 'logged-out session cookie is useless');
  });
});

test('v1 data (db.json + Node.js scrypt hashes) is imported automatically', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awandrive-legacy-'));
  fs.mkdirSync(path.join(dir, 'uploads'));
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = `${salt}:${crypto.scryptSync('passwordLama1', salt, 64).toString('hex')}`;
  fs.writeFileSync(path.join(dir, 'uploads', 'blob_1.md'), '# Catatan lama');
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
    users: [{ id: 'usr_old_1', name: 'Pengguna Lama', email: 'lama@contoh.id', passwordHash: hash, role: 'admin', quotaBytes: 1073741824, createdAt: Date.now() }],
    items: [{ id: 'fil_old_1', ownerId: 'usr_old_1', name: 'lama.md', type: 'file', category: 'document', mimeType: 'text/markdown', parentId: null, diskFilename: 'blob_1.md', size: 14, starred: true, shared: true, shareToken: 'tokenLamaYangPanjang123', trashed: false, description: '', createdAt: Date.now(), updatedAt: Date.now() }]
  }));
  const srv = await startServer({}, dir);
  t.after(async () => { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.ok(fs.existsSync(path.join(dir, 'db.json.v1-imported')));
  const c = client(srv.base);
  const login = await c.json('POST', '/api/auth/login', { email: 'lama@contoh.id', password: 'passwordLama1' });
  assert.equal(login.status, 200, srv.log());
  const { data } = await c.json('GET', '/api/items');
  assert.equal(data.items[0].name, 'lama.md');
  assert.equal(data.items[0].preview, '# Catatan lama');
  assert.equal((await fetch(`${srv.base}/s/tokenLamaYangPanjang123/download`)).status, 200, 'old share links keep working');
  // Second login works with the transparently upgraded Argon2 hash.
  assert.equal((await client(srv.base).json('POST', '/api/auth/login', { email: 'lama@contoh.id', password: 'passwordLama1' })).status, 200);
});

// ---------------------------------------------------------------------------------------------
// 2.1 hardening: proxy-aware rate limiting, share liveness, quota races, edit conflicts, thumbnails
// ---------------------------------------------------------------------------------------------
test('AwanDrive 2.1 hardening', async (t) => {
  const srv = await startServer({ TRUST_PROXY: 'true', DEFAULT_QUOTA_MB: '10' });
  t.after(async () => { await srv.stop(); fs.rmSync(srv.dir, { recursive: true, force: true }); });
  const owner = client(srv.base);
  const reg = await owner.json('POST', '/api/auth/register', { name: 'Dewi', email: 'dewi@contoh.id', password: 'passwordAman123' });
  assert.equal(reg.status, 201);
  const upload = async (c, name, body, headers = {}) => (await c.upload(name, body, headers)).json();
  const mkdir = async (name, parentId) => (await owner.json('POST', '/api/folders', { name, parentId })).data.item;

  await t.test('rate limiter keys on the right-most X-Forwarded-For entry (spoofed headers ignored)', async () => {
    const c = client(srv.base);
    let last;
    for (let i = 0; i < 31; i++) {
      last = await c.json('POST', '/api/auth/login', { email: `acak${i}@contoh.id`, password: 'salah-salah' }, {
        headers: { 'X-Real-IP': `10.9.0.${i}`, 'X-Forwarded-For': `172.16.0.${i}, 203.0.113.50` }
      });
    }
    assert.equal(last.status, 429, 'forged X-Real-IP / left-most XFF must not reset the limit');
    const other = await c.json('POST', '/api/auth/login', { email: 'acak@contoh.id', password: 'salah-salah' }, { headers: { 'X-Forwarded-For': '203.0.113.51' } });
    assert.equal(other.status, 401, 'a different client address is unaffected');
  });

  await t.test('HSTS is sent only when the trusted proxy reports HTTPS', async () => {
    const plain = await fetch(srv.base + '/api/health');
    assert.equal(plain.headers.get('strict-transport-security'), null);
    const tls = await fetch(srv.base + '/api/health', { headers: { 'X-Forwarded-Proto': 'https' } });
    assert.match(tls.headers.get('strict-transport-security'), /max-age=\d+/);
  });

  await t.test('share links die when a parent folder is trashed and come back on restore', async () => {
    const box = await mkdir('Pribadi');
    const inner = await mkdir('Dalam', box.id);
    const f = await upload(owner, 'gaji.txt', 'rahasia', { 'X-Parent-Id': inner.id });
    const token = (await owner.json('PATCH', `/api/items/${f.item.id}`, { shared: true })).data.item.shareToken;
    assert.equal((await fetch(`${srv.base}/s/${token}/download`)).status, 200);
    await owner.json('PATCH', `/api/items/${box.id}`, { trashed: true });
    for (const p of ['', '/raw', '/download']) assert.equal((await fetch(`${srv.base}/s/${token}${p}`)).status, 404, `/s/<token>${p}`);
    await owner.json('PATCH', `/api/items/${box.id}`, { trashed: false });
    assert.equal((await fetch(`${srv.base}/s/${token}/download`)).status, 200);
  });

  await t.test('restoring an item whose grand-parent is still trashed moves it to the root', async () => {
    const a = await mkdir('A');
    const b = await mkdir('B', a.id);
    const f = await upload(owner, 'x.txt', 'x', { 'X-Parent-Id': b.id });
    await owner.json('POST', '/api/items/bulk', { ids: [f.item.id], action: 'trash' });
    await owner.json('PATCH', `/api/items/${a.id}`, { trashed: true });
    const r = await owner.json('PATCH', `/api/items/${f.item.id}`, { trashed: false });
    assert.equal(r.data.item.parentId, null);
    const into = await owner.json('PATCH', `/api/items/${f.item.id}`, { parentId: b.id });
    assert.equal(into.status, 400, 'cannot move into a folder that sits inside the trash');
  });

  await t.test('shared folders can be browsed into subfolders, but never outside the share', async () => {
    const root = await mkdir('Publik');
    const sub = await mkdir('Foto', root.id);
    const deep = await upload(owner, 'pantai.txt', 'ombak', { 'X-Parent-Id': sub.id });
    const outside = await upload(owner, 'luar.txt', 'jangan');
    const token = (await owner.json('PATCH', `/api/items/${root.id}`, { shared: true })).data.item.shareToken;
    const rootPage = await (await fetch(`${srv.base}/s/${token}`)).text();
    assert.match(rootPage, new RegExp(`/s/${token}/d/${sub.id}`));
    const subPage = await fetch(`${srv.base}/s/${token}/d/${sub.id}`);
    assert.equal(subPage.status, 200);
    const html = await subPage.text();
    assert.match(html, /pantai\.txt/);
    assert.match(html, /share-crumbs/);
    const dl = await fetch(`${srv.base}/s/${token}/f/${deep.item.id}`);
    assert.equal(await dl.text(), 'ombak');
    assert.match(dl.headers.get('content-disposition'), /^attachment/);
    const view = await fetch(`${srv.base}/s/${token}/f/${deep.item.id}?view=1`);
    assert.match(view.headers.get('content-disposition'), /^inline/);
    assert.match(view.headers.get('content-security-policy'), /sandbox/);
    assert.equal((await fetch(`${srv.base}/s/${token}/f/${outside.item.id}`)).status, 404, 'files outside the shared folder');
    assert.equal((await fetch(`${srv.base}/s/${token}/d/${root.id}`)).status, 404);
    await owner.json('PATCH', `/api/items/${sub.id}`, { trashed: true });
    assert.equal((await fetch(`${srv.base}/s/${token}/f/${deep.item.id}`)).status, 404, 'behind a trashed subfolder');
    assert.equal((await fetch(`${srv.base}/s/${token}/d/${sub.id}`)).status, 404);
  });

  await t.test('disabling an account also disables its public links', async () => {
    const adminMade = await owner.json('POST', '/api/admin/users', { name: 'Rudi', email: 'rudi@contoh.id', password: 'rudiAman1234' });
    const rudi = client(srv.base);
    await rudi.json('POST', '/api/auth/login', { email: 'rudi@contoh.id', password: 'rudiAman1234' });
    const f = await upload(rudi, 'pengumuman.txt', 'halo');
    const token = (await rudi.json('PATCH', `/api/items/${f.item.id}`, { shared: true })).data.item.shareToken;
    assert.equal((await fetch(`${srv.base}/s/${token}`)).status, 200);
    await owner.json('PATCH', `/api/admin/users/${adminMade.data.user.id}`, { disabled: true });
    assert.equal((await fetch(`${srv.base}/s/${token}/download`)).status, 404);
    await owner.json('PATCH', `/api/admin/users/${adminMade.data.user.id}`, { disabled: false });
    assert.equal((await fetch(`${srv.base}/s/${token}/download`)).status, 200);
  });

  await t.test('parallel uploads can never jointly exceed the quota', async () => {
    const c = client(srv.base);
    await owner.json('POST', '/api/admin/users', { name: 'Kuota', email: 'kuota@contoh.id', password: 'kuotaAman123', quotaMb: 10 });
    await c.json('POST', '/api/auth/login', { email: 'kuota@contoh.id', password: 'kuotaAman123' });
    const chunk = Buffer.alloc(3 * 1024 * 1024, 7);
    const statuses = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => c.upload(`p${i}.bin`, chunk).then((r) => r.status, () => 'reset')));
    assert.ok(statuses.filter((s) => s === 201).length <= 3, `statuses: ${statuses}`);
    const me = await c.json('GET', '/api/auth/me');
    assert.ok(me.data.usedBytes <= me.data.quotaBytes, `used ${me.data.usedBytes} > quota ${me.data.quotaBytes}`);
  });

  await t.test('editor refuses to overwrite a newer version (409) and stars do not bump "modified"', async () => {
    const f = await upload(owner, 'rapat.md', '# Rapat');
    const base = f.item.updatedAt;
    const starred = await owner.json('PATCH', `/api/items/${f.item.id}`, { starred: true, description: 'catatan' });
    assert.equal(starred.data.item.updatedAt, base, 'metadata changes keep updatedAt');
    const first = await owner.json('PUT', `/api/files/${f.item.id}/content`, { content: '# Rapat\n\nversi A', baseUpdatedAt: base });
    assert.equal(first.status, 200);
    assert.ok(first.data.item.updatedAt > base);
    const stale = await owner.json('PUT', `/api/files/${f.item.id}/content`, { content: '# Rapat\n\nversi B', baseUpdatedAt: base });
    assert.equal(stale.status, 409);
    assert.equal(await (await owner.req('GET', `/api/files/${f.item.id}/content`)).text(), '# Rapat\n\nversi A');
    const forced = await owner.json('PUT', `/api/files/${f.item.id}/content`, { content: 'versi B' });
    assert.equal(forced.status, 200, 'omitting baseUpdatedAt overwrites deliberately');
    const tmp = fs.readdirSync(path.join(srv.dir, 'uploads')).filter((n) => n.startsWith('.tmp-'));
    assert.deepEqual(tmp, [], 'no temp files left behind');
  });

  await t.test('browser-generated thumbnails are validated, served sandboxed and deleted with the file', async () => {
    const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf00000301010018dd8db40000000049454e44ae426082', 'hex');
    const img = await upload(owner, 'foto.png', PNG);
    const txt = await upload(owner, 'bukan-gambar.txt', 'teks');
    const put = (id, body) => owner.req('PUT', `/api/files/${id}/thumb`, body, { headers: { 'Content-Type': 'application/octet-stream' } });
    assert.equal((await put(img.item.id, Buffer.from('<svg onload="alert(1)"/>'))).status, 400, 'non-image bytes are rejected');
    assert.equal((await put(txt.item.id, PNG)).status, 400, 'only image items get thumbnails');
    assert.equal((await put(img.item.id, Buffer.concat([PNG, Buffer.alloc(300 * 1024)]))).status, 413);
    assert.equal((await owner.req('GET', `/api/files/${img.item.id}/thumb`)).status, 404);
    assert.equal((await put(img.item.id, PNG)).status, 200);
    const list = await owner.json('GET', '/api/items');
    assert.equal(list.data.items.find((i) => i.id === img.item.id).hasThumb, true);
    const th = await owner.req('GET', `/api/files/${img.item.id}/thumb`);
    assert.equal(th.status, 200);
    assert.equal(th.headers.get('content-type'), 'image/png');
    assert.match(th.headers.get('content-security-policy'), /sandbox/);
    assert.equal((await owner.req('GET', `/api/files/${img.item.id}/thumb`, undefined, { headers: { 'If-None-Match': th.headers.get('etag') } })).status, 304);
    const stranger = client(srv.base);
    await stranger.json('POST', '/api/auth/login', { email: 'rudi@contoh.id', password: 'rudiAman1234' });
    assert.equal((await stranger.req('GET', `/api/files/${img.item.id}/thumb`)).status, 404, 'thumbnails are private');
    const thumbs = () => fs.readdirSync(path.join(srv.dir, 'uploads')).filter((n) => n.endsWith('.thumb'));
    assert.equal(thumbs().length, 1);
    await owner.json('DELETE', `/api/items/${img.item.id}`);
    assert.equal(thumbs().length, 0);
  });

  await t.test('item listing is gzip-compressed for clients that accept it', async () => {
    const res = await owner.req('GET', '/api/items', undefined, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const data = await res.json();
    assert.ok(Array.isArray(data.items) && data.items.length > 0);
    assert.equal(typeof data.usedBytes, 'number');
    const plain = await owner.req('GET', '/api/items', undefined, { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(plain.headers.get('content-encoding'), null);
  });
});
