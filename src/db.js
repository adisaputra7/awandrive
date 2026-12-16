'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class DriveDatabase {
  constructor(config) {
    this.config = config;
    this.dbFile = config.dbFile;
    this.uploadsDir = config.uploadsDir;
    this.data = { users: [], items: [] };
    this._load();
  }

  _load() {
    if (fs.existsSync(this.dbFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.dbFile, 'utf8'));
        this.data.users = Array.isArray(parsed.users) ? parsed.users : [];
        this.data.items = Array.isArray(parsed.items) ? parsed.items : [];
      } catch {
        this.data = { users: [], items: [] };
      }
    } else {
      this._persist();
    }
  }

  _persist() {
    const tmpFile = `${this.dbFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmpFile, this.dbFile);
  }

  uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  }

  generateShareToken() {
    return crypto.randomBytes(12).toString('base64url');
  }

  findUserByEmail(email) {
    const norm = String(email || '').trim().toLowerCase();
    return this.data.users.find((u) => u.email === norm) || null;
  }

  findUserById(id) {
    return this.data.users.find((u) => u.id === id) || null;
  }

  getUserCount() {
    return this.data.users.length;
  }

  createUser({ name, email, passwordHash }) {
    const isFirst = this.data.users.length === 0;
    const user = {
      id: this.uid('usr'),
      name: String(name || 'Pengguna').trim(),
      email: String(email).trim().toLowerCase(),
      passwordHash,
      role: isFirst ? 'admin' : 'user',
      quotaBytes: this.config.defaultQuotaBytes,
      createdAt: Date.now()
    };
    this.data.users.push(user);
    this._seedWelcomeItems(user.id);
    this._persist();
    return user;
  }

  _seedWelcomeItems(userId) {
    const folderId = this.uid('fld');
    this.data.items.push({
      id: folderId,
      ownerId: userId,
      name: 'Dokumen Utama',
      type: 'folder',
      category: 'folder',
      mimeType: 'inode/directory',
      parentId: null,
      diskFilename: null,
      size: 0,
      starred: true,
      shared: false,
      shareToken: null,
      shareRole: 'viewer',
      collaborators: [],
      trashed: false,
      description: 'Folder awal penyimpanan cloud VPS Anda.',
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    const welcomeMd = `# Selamat Datang di Server AwanDrive VPS Anda!\n\nAkun penyimpanan cloud mandiri Anda telah aktif.\n\n- **Unggah File Besar**: Seret dan lepaskan file apa pun dari komputer Anda.\n- **Bagikan Tautan Publik**: Klik menu Bagikan pada file untuk membuat tautan unduhan publik (/s/token).\n- **Aman & Mandiri**: Seluruh file tersimpan langsung di disk server VPS Anda sendiri.\n`;
    const diskName = `${this.uid('blob')}.md`;
    fs.writeFileSync(path.join(this.uploadsDir, diskName), welcomeMd, 'utf8');

    this.data.items.push({
      id: this.uid('fil'),
      ownerId: userId,
      name: 'Selamat_Datang_di_AwanDrive.md',
      type: 'file',
      category: 'document',
      mimeType: 'text/markdown',
      parentId: null,
      diskFilename: diskName,
      size: Buffer.byteLength(welcomeMd, 'utf8'),
      starred: true,
      shared: false,
      shareToken: null,
      shareRole: 'viewer',
      collaborators: [],
      trashed: false,
      description: 'Panduan singkat server cloud pribadi Anda.',
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
  }

  getUserUsedBytes(userId) {
    return this.data.items.reduce((sum, item) => {
      if (item.ownerId === userId && item.type === 'file') {
        return sum + (Number(item.size) || 0);
      }
      return sum;
    }, 0);
  }

  listUserItems(userId) {
    return this.data.items.filter((i) => i.ownerId === userId);
  }

  getItemForUser(itemId, userId) {
    return this.data.items.find((i) => i.id === itemId && i.ownerId === userId) || null;
  }

  findSharedItemByToken(shareToken) {
    if (!shareToken) return null;
    return this.data.items.find((i) => i.shareToken === shareToken && i.shared && !i.trashed) || null;
  }

  createItem(itemData) {
    const item = {
      id: itemData.id || this.uid(itemData.type === 'folder' ? 'fld' : 'fil'),
      ownerId: itemData.ownerId,
      name: itemData.name,
      type: itemData.type,
      category: itemData.category,
      mimeType: itemData.mimeType || 'application/octet-stream',
      parentId: itemData.parentId || null,
      diskFilename: itemData.diskFilename || null,
      size: Number(itemData.size) || 0,
      starred: Boolean(itemData.starred),
      shared: Boolean(itemData.shared),
      shareToken: itemData.shareToken || null,
      shareRole: itemData.shareRole || 'viewer',
      collaborators: Array.isArray(itemData.collaborators) ? itemData.collaborators : [],
      trashed: false,
      description: itemData.description || '',
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    this.data.items.push(item);
    this._persist();
    return item;
  }

  ensureFolderHierarchy(ownerId, baseParentId, relativePath) {
    if (!relativePath || !relativePath.includes('/')) return baseParentId || null;
    const parts = relativePath.split('/').filter(Boolean);
    parts.pop(); // remove filename
    let currentParent = baseParentId || null;

    for (const seg of parts) {
      const cleanName = seg.trim().slice(0, 140);
      if (!cleanName || cleanName === '.' || cleanName === '..') continue;
      let existing = this.data.items.find(
        (i) => i.ownerId === ownerId && !i.trashed && i.type === 'folder' && i.parentId === currentParent && i.name === cleanName
      );
      if (!existing) {
        existing = this.createItem({
          ownerId,
          name: cleanName,
          type: 'folder',
          category: 'folder',
          mimeType: 'inode/directory',
          parentId: currentParent
        });
      }
      currentParent = existing.id;
    }
    return currentParent;
  }

  isDescendantFolder(ownerId, sourceFolderId, targetParentId) {
    let curr = targetParentId;
    let guard = 0;
    while (curr && guard < 50) {
      if (curr === sourceFolderId) return true;
      const fld = this.getItemForUser(curr, ownerId);
      curr = fld ? fld.parentId : null;
      guard++;
    }
    return false;
  }

  updateItem(item, patch) {
    Object.assign(item, patch, { updatedAt: Date.now() });
    this._persist();
    return item;
  }

  deleteItemPermanently(ownerId, itemId) {
    const target = this.getItemForUser(itemId, ownerId);
    if (!target) return 0;

    const toDeleteIds = new Set([target.id]);
    if (target.type === 'folder') {
      const collect = (pid) => {
        for (const it of this.data.items) {
          if (it.ownerId === ownerId && it.parentId === pid && !toDeleteIds.has(it.id)) {
            toDeleteIds.add(it.id);
            if (it.type === 'folder') collect(it.id);
          }
        }
      };
      collect(target.id);
    }

    for (const it of this.data.items) {
      if (toDeleteIds.has(it.id) && it.diskFilename) {
        const fullPath = path.join(this.uploadsDir, path.basename(it.diskFilename));
        try {
          if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
        } catch {
          // Ignore file unlink error if already removed
        }
      }
    }

    const before = this.data.items.length;
    this.data.items = this.data.items.filter((i) => !toDeleteIds.has(i.id));
    this._persist();
    return before - this.data.items.length;
  }

  emptyUserTrash(ownerId) {
    const trashed = this.data.items.filter((i) => i.ownerId === ownerId && i.trashed);
    let count = 0;
    for (const item of trashed) {
      count += this.deleteItemPermanently(ownerId, item.id);
    }
    return count;
  }
}

module.exports = { DriveDatabase };
