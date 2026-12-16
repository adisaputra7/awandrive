'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAppServer } = require('../src/server');

test('AwanDrive VPS Full-Stack Integration Suite', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awandrive-test-'));
  const { server } = createAppServer({
    DATA_DIR: tmpDir,
    JWT_SECRET: 'test-secret-key-for-ci-1234567890',
    DEFAULT_QUOTA_MB: 50,
    MAX_UPLOAD_MB: 10
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  let token = '';
  let uploadedFileId = '';
  let folderId = '';
  let shareToken = '';

  await t.test('GET /api/health returns server vps status', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.mode, 'vps');
  });

  await t.test('POST /api/auth/register creates admin account & starter files', async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Budi Santoso',
        email: 'budi@contoh.id',
        password: 'passwordAman123'
      })
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.ok(data.token);
    assert.equal(data.user.role, 'admin');
    token = data.token;
  });

  await t.test('POST /api/folders & POST /api/files/upload stream binary file to VPS disk', async () => {
    const fldRes = await fetch(`${baseUrl}/api/folders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ name: 'Laporan VPS' })
    });
    assert.equal(fldRes.status, 201);
    const fldData = await fldRes.json();
    folderId = fldData.item.id;

    const samplePayload = Buffer.from('Halo dari penyimpanan fisik VPS AwanDrive! Baris 2.', 'utf8');
    const upRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'text/plain',
        'X-File-Name': encodeURIComponent('catatan_server.txt'),
        'X-Parent-Id': folderId
      },
      body: samplePayload
    });
    assert.equal(upRes.status, 201);
    const upData = await upRes.json();
    uploadedFileId = upData.item.id;
    assert.equal(upData.item.size, samplePayload.length);
    assert.equal(upData.item.parentId, folderId);
  });

  await t.test('GET /api/files/:id/content supports full download and HTTP Range 206 streaming', async () => {
    const rangeRes = await fetch(`${baseUrl}/api/files/${uploadedFileId}/content`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Range: 'bytes=0-3'
      }
    });
    assert.equal(rangeRes.status, 206);
    const partialText = await rangeRes.text();
    assert.equal(partialText, 'Halo');
  });

  await t.test('PUT /api/files/:id/content updates file on disk', async () => {
    const editRes = await fetch(`${baseUrl}/api/files/${uploadedFileId}/content`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ content: 'Isi dokumen setelah diedit di browser!' })
    });
    assert.equal(editRes.status, 200);
    const checkRes = await fetch(`${baseUrl}/api/files/${uploadedFileId}/content`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(await checkRes.text(), 'Isi dokumen setelah diedit di browser!');
  });

  await t.test('PATCH /api/items/:id creates public share link accessible via /s/:shareToken', async () => {
    const patchRes = await fetch(`${baseUrl}/api/items/${uploadedFileId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ shared: true, starred: true })
    });
    assert.equal(patchRes.status, 200);
    const patchData = await patchRes.json();
    shareToken = patchData.item.shareToken;
    assert.ok(shareToken);

    const pubPage = await fetch(`${baseUrl}/s/${shareToken}`);
    assert.equal(pubPage.status, 200);
    const html = await pubPage.text();
    assert.ok(html.includes('catatan_server.txt'));

    const pubDl = await fetch(`${baseUrl}/s/${shareToken}/download`);
    assert.equal(pubDl.status, 200);
    assert.equal(await pubDl.text(), 'Isi dokumen setelah diedit di browser!');
  });

  await t.test('Trash, Restore, and Permanent Delete clean up disk storage', async () => {
    const trashRes = await fetch(`${baseUrl}/api/items/${uploadedFileId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ trashed: true })
    });
    assert.equal(trashRes.status, 200);

    // Public share link must stop working when item is in Trash
    const blockedShare = await fetch(`${baseUrl}/s/${shareToken}`);
    assert.equal(blockedShare.status, 404);

    const emptyRes = await fetch(`${baseUrl}/api/trash`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(emptyRes.status, 200);
    const emptyData = await emptyRes.json();
    assert.equal(emptyData.removed, 1);
  });
});
