//! SQLite persistence: schema, models, queries and v1 (db.json) import.

use crate::mime;
use crate::util::{new_id, now_ms, truncate_chars, ApiError, ApiResult};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

pub const PREVIEW_CHARS: usize = 200;

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

impl Db {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;
             PRAGMA cache_size = -2000;
             PRAGMA temp_store = MEMORY;",
        )?;
        migrate(&conn)?;
        Ok(Self { conn: Arc::new(Mutex::new(conn)) })
    }

    /// Runs a database closure on the blocking thread pool.
    pub async fn call<F, R>(&self, f: F) -> ApiResult<R>
    where
        F: FnOnce(&mut Connection) -> ApiResult<R> + Send + 'static,
        R: Send + 'static,
    {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn.lock().unwrap_or_else(|p| p.into_inner());
            f(&mut guard)
        })
        .await
        .map_err(|_| ApiError::internal())?
    }
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user',
            quota_bytes INTEGER NOT NULL,
            disabled INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS items (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            kind TEXT NOT NULL,
            category TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            parent_id TEXT,
            disk_filename TEXT,
            size INTEGER NOT NULL DEFAULT 0,
            starred INTEGER NOT NULL DEFAULT 0,
            shared INTEGER NOT NULL DEFAULT 0,
            share_token TEXT UNIQUE,
            share_expires_at INTEGER,
            trashed INTEGER NOT NULL DEFAULT 0,
            trashed_at INTEGER,
            description TEXT NOT NULL DEFAULT '',
            preview TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_items_owner ON items(owner_id);
        CREATE INDEX IF NOT EXISTS idx_items_parent ON items(owner_id, parent_id);
        CREATE INDEX IF NOT EXISTS idx_items_trashed ON items(trashed, trashed_at);
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL,
            last_seen INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            user_agent TEXT NOT NULL DEFAULT '',
            ip TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )?;
    conn.execute("INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1')", [])?;

    // v2 (AwanDrive 2.1): thumbnail flag + index for share-token lookups.
    let has_thumb_col: bool =
        conn.query_row("SELECT COUNT(*) FROM pragma_table_info('items') WHERE name = 'has_thumb'", [], |r| {
            r.get::<_, i64>(0).map(|n| n > 0)
        })?;
    if !has_thumb_col {
        conn.execute_batch("ALTER TABLE items ADD COLUMN has_thumb INTEGER NOT NULL DEFAULT 0;")?;
    }
    conn.execute("UPDATE meta SET value = '2' WHERE key = 'schema_version' AND CAST(value AS INTEGER) < 2", [])?;
    Ok(())
}

/// Maximum folder depth we ever walk; protects against cycles in corrupted data.
pub const MAX_DEPTH: usize = 64;

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub name: String,
    pub email: String,
    pub role: String,
    pub quota_bytes: i64,
    pub disabled: bool,
    pub created_at: i64,
    #[serde(skip)]
    pub password_hash: String,
}

impl User {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
}

pub const USER_COLS: &str = "id, name, email, role, quota_bytes, disabled, created_at, password_hash";

pub fn user_from_row(r: &Row) -> rusqlite::Result<User> {
    Ok(User {
        id: r.get(0)?,
        name: r.get(1)?,
        email: r.get(2)?,
        role: r.get(3)?,
        quota_bytes: r.get(4)?,
        disabled: r.get::<_, i64>(5)? != 0,
        created_at: r.get(6)?,
        password_hash: r.get(7)?,
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    #[serde(skip)]
    pub owner_id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub category: String,
    pub mime_type: String,
    pub parent_id: Option<String>,
    #[serde(skip)]
    pub disk_filename: Option<String>,
    pub size: i64,
    pub starred: bool,
    pub shared: bool,
    pub share_token: Option<String>,
    pub share_expires_at: Option<i64>,
    pub trashed: bool,
    pub trashed_at: Option<i64>,
    pub description: String,
    pub preview: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub has_thumb: bool,
}

impl Item {
    pub fn is_folder(&self) -> bool {
        self.kind == "folder"
    }
    pub fn share_active(&self, now: i64) -> bool {
        self.shared && self.share_token.is_some() && self.share_expires_at.map_or(true, |exp| exp > now)
    }
}

pub const ITEM_COLS: &str =
    "id, owner_id, name, kind, category, mime_type, parent_id, disk_filename, size, starred, shared, \
     share_token, share_expires_at, trashed, trashed_at, description, preview, created_at, updated_at, has_thumb";

pub fn item_from_row(r: &Row) -> rusqlite::Result<Item> {
    Ok(Item {
        id: r.get(0)?,
        owner_id: r.get(1)?,
        name: r.get(2)?,
        kind: r.get(3)?,
        category: r.get(4)?,
        mime_type: r.get(5)?,
        parent_id: r.get(6)?,
        disk_filename: r.get(7)?,
        size: r.get(8)?,
        starred: r.get::<_, i64>(9)? != 0,
        shared: r.get::<_, i64>(10)? != 0,
        share_token: r.get(11)?,
        share_expires_at: r.get(12)?,
        trashed: r.get::<_, i64>(13)? != 0,
        trashed_at: r.get(14)?,
        description: r.get(15)?,
        preview: r.get(16)?,
        created_at: r.get(17)?,
        updated_at: r.get(18)?,
        has_thumb: r.get::<_, i64>(19)? != 0,
    })
}

pub struct NewItem<'a> {
    pub owner_id: &'a str,
    pub name: &'a str,
    pub kind: &'a str,
    pub parent_id: Option<&'a str>,
    pub disk_filename: Option<&'a str>,
    pub size: i64,
    pub preview: Option<String>,
    pub description: &'a str,
    pub starred: bool,
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

pub fn user_count(c: &Connection) -> rusqlite::Result<i64> {
    c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
}

pub fn find_user_by_email(c: &Connection, email: &str) -> rusqlite::Result<Option<User>> {
    c.query_row(&format!("SELECT {USER_COLS} FROM users WHERE email = ?1"), [email], user_from_row).optional()
}

pub fn find_user(c: &Connection, id: &str) -> rusqlite::Result<Option<User>> {
    c.query_row(&format!("SELECT {USER_COLS} FROM users WHERE id = ?1"), [id], user_from_row).optional()
}

pub fn insert_user(
    c: &Connection,
    name: &str,
    email: &str,
    password_hash: &str,
    role: &str,
    quota_bytes: i64,
) -> rusqlite::Result<User> {
    let user = User {
        id: new_id("usr"),
        name: name.to_string(),
        email: email.to_string(),
        role: role.to_string(),
        quota_bytes,
        disabled: false,
        created_at: now_ms(),
        password_hash: password_hash.to_string(),
    };
    c.execute(
        "INSERT INTO users (id, name, email, password_hash, role, quota_bytes, disabled, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
        params![user.id, user.name, user.email, user.password_hash, user.role, user.quota_bytes, user.created_at],
    )?;
    Ok(user)
}

pub fn used_bytes(c: &Connection, user_id: &str) -> rusqlite::Result<i64> {
    c.query_row("SELECT COALESCE(SUM(size), 0) FROM items WHERE owner_id = ?1 AND kind = 'file'", [user_id], |r| {
        r.get(0)
    })
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

pub fn insert_item(c: &Connection, n: NewItem) -> rusqlite::Result<Item> {
    let now = now_ms();
    let (category, mime_type) = if n.kind == "folder" {
        ("folder".to_string(), "inode/directory".to_string())
    } else {
        let k = mime::detect(n.name);
        (k.category.to_string(), k.mime.to_string())
    };
    let item = Item {
        id: new_id(if n.kind == "folder" { "fld" } else { "fil" }),
        owner_id: n.owner_id.to_string(),
        name: n.name.to_string(),
        kind: n.kind.to_string(),
        category,
        mime_type,
        parent_id: n.parent_id.map(str::to_string),
        disk_filename: n.disk_filename.map(str::to_string),
        size: n.size,
        starred: n.starred,
        shared: false,
        share_token: None,
        share_expires_at: None,
        trashed: false,
        trashed_at: None,
        description: n.description.to_string(),
        preview: n.preview,
        created_at: now,
        updated_at: now,
        has_thumb: false,
    };
    c.execute(
        &format!("INSERT INTO items ({ITEM_COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,0)"),
        params![
            item.id,
            item.owner_id,
            item.name,
            item.kind,
            item.category,
            item.mime_type,
            item.parent_id,
            item.disk_filename,
            item.size,
            item.starred as i64,
            0i64,
            Option::<String>::None,
            Option::<i64>::None,
            0i64,
            Option::<i64>::None,
            item.description,
            item.preview,
            item.created_at,
            item.updated_at
        ],
    )?;
    Ok(item)
}

pub fn get_item(c: &Connection, id: &str, owner_id: &str) -> rusqlite::Result<Option<Item>> {
    c.query_row(
        &format!("SELECT {ITEM_COLS} FROM items WHERE id = ?1 AND owner_id = ?2"),
        [id, owner_id],
        item_from_row,
    )
    .optional()
}

pub fn list_items(c: &Connection, owner_id: &str) -> rusqlite::Result<Vec<Item>> {
    let mut stmt = c.prepare_cached(&format!("SELECT {ITEM_COLS} FROM items WHERE owner_id = ?1"))?;
    let rows = stmt.query_map([owner_id], item_from_row)?;
    rows.collect()
}

pub fn find_item_by_share_token(c: &Connection, token: &str) -> rusqlite::Result<Option<Item>> {
    c.query_row(&format!("SELECT {ITEM_COLS} FROM items WHERE share_token = ?1"), [token], item_from_row).optional()
}

pub fn save_item(c: &Connection, it: &Item) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE items SET name=?2, category=?3, mime_type=?4, parent_id=?5, size=?6, starred=?7, shared=?8,
            share_token=?9, share_expires_at=?10, trashed=?11, trashed_at=?12, description=?13, preview=?14, updated_at=?15
         WHERE id=?1",
        params![
            it.id,
            it.name,
            it.category,
            it.mime_type,
            it.parent_id,
            it.size,
            it.starred as i64,
            it.shared as i64,
            it.share_token,
            it.share_expires_at,
            it.trashed as i64,
            it.trashed_at,
            it.description,
            it.preview,
            it.updated_at
        ],
    )?;
    Ok(())
}

/// Returns the ids of `root_id` and all of its descendants (owned by `owner_id`).
pub fn subtree_ids(c: &Connection, owner_id: &str, root_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt = c.prepare_cached(
        "WITH RECURSIVE tree(id) AS (
            SELECT id FROM items WHERE id = ?1 AND owner_id = ?2
            UNION ALL
            SELECT i.id FROM items i JOIN tree t ON i.parent_id = t.id WHERE i.owner_id = ?2
         ) SELECT id FROM tree",
    )?;
    let rows = stmt.query_map([root_id, owner_id], |r| r.get(0))?;
    rows.collect()
}

pub struct Ancestor {
    pub id: String,
    pub name: String,
    pub trashed: bool,
}

/// Returns `id` and each of its ancestors, nearest first (bounded depth).
pub fn ancestry(c: &Connection, owner_id: &str, id: &str) -> rusqlite::Result<Vec<Ancestor>> {
    let mut stmt = c.prepare_cached(
        "WITH RECURSIVE up(id, name, parent_id, trashed, depth) AS (
            SELECT id, name, parent_id, trashed, 0 FROM items WHERE id = ?1 AND owner_id = ?2
            UNION ALL
            SELECT i.id, i.name, i.parent_id, i.trashed, up.depth + 1 FROM items i JOIN up ON i.id = up.parent_id
            WHERE i.owner_id = ?2 AND up.depth < ?3
         ) SELECT id, name, trashed FROM up ORDER BY depth",
    )?;
    let rows = stmt.query_map(params![id, owner_id, MAX_DEPTH as i64], |r| {
        Ok(Ancestor { id: r.get(0)?, name: r.get(1)?, trashed: r.get::<_, i64>(2)? != 0 })
    })?;
    rows.collect()
}

/// True when the item itself or any folder above it is in the trash.
pub fn in_trash(c: &Connection, owner_id: &str, id: &str) -> rusqlite::Result<bool> {
    Ok(ancestry(c, owner_id, id)?.iter().any(|a| a.trashed))
}

/// True when `candidate` is `folder_id` itself or nested anywhere inside it.
/// Walks *up* from the candidate (O(depth)) instead of expanding the whole folder subtree.
pub fn is_inside(c: &Connection, owner_id: &str, folder_id: &str, candidate: &str) -> rusqlite::Result<bool> {
    Ok(ancestry(c, owner_id, candidate)?.iter().any(|a| a.id == folder_id))
}

/// Result of a permanent delete: every removed item id (descendants included) and the blobs to unlink.
pub struct Deleted {
    pub ids: Vec<String>,
    pub files: Vec<String>,
}

/// Deletes the given items (and descendants) permanently.
pub fn delete_items(c: &mut Connection, owner_id: &str, ids: &[String]) -> rusqlite::Result<Deleted> {
    let tx = c.transaction()?;
    let mut seen: HashSet<String> = HashSet::new();
    let mut all: Vec<String> = Vec::new();
    for id in ids {
        if seen.contains(id) {
            continue; // already collected as part of an ancestor's subtree
        }
        for sub in subtree_ids(&tx, owner_id, id)? {
            if seen.insert(sub.clone()) {
                all.push(sub);
            }
        }
    }
    let mut files = Vec::new();
    {
        let mut sel = tx.prepare_cached("SELECT disk_filename FROM items WHERE id = ?1 AND owner_id = ?2")?;
        let mut del = tx.prepare_cached("DELETE FROM items WHERE id = ?1 AND owner_id = ?2")?;
        for id in &all {
            let disk: Option<String> = sel.query_row([id, owner_id], |r| r.get(0)).optional()?.flatten();
            if let Some(d) = disk {
                files.push(d);
            }
            del.execute([id, owner_id])?;
        }
    }
    tx.commit()?;
    Ok(Deleted { ids: all, files })
}

pub fn trashed_ids(c: &Connection, owner_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt = c.prepare_cached("SELECT id FROM items WHERE owner_id = ?1 AND trashed = 1")?;
    let rows = stmt.query_map([owner_id], |r| r.get(0))?;
    rows.collect()
}

/// Ensures nested folders from an uploaded relative path ("a/b/file.txt") exist.
pub fn ensure_folder_path(
    c: &Connection,
    owner_id: &str,
    base_parent: Option<&str>,
    relative_path: &str,
) -> rusqlite::Result<Option<String>> {
    let segments: Vec<String> = relative_path
        .split(['/', '\\'])
        .map(|s| crate::util::sanitize_name(s, 140))
        .filter(|s| !s.is_empty())
        .collect();
    if segments.len() <= 1 {
        return Ok(base_parent.map(str::to_string));
    }
    if segments.len() > MAX_DEPTH {
        return Err(rusqlite::Error::InvalidParameterName("folder path too deep".into()));
    }
    let mut parent: Option<String> = base_parent.map(str::to_string);
    for seg in &segments[..segments.len() - 1] {
        let existing: Option<String> = c
            .query_row(
                "SELECT id FROM items WHERE owner_id = ?1 AND kind = 'folder' AND trashed = 0 AND name = ?2
                 AND ((?3 IS NULL AND parent_id IS NULL) OR parent_id = ?3) LIMIT 1",
                params![owner_id, seg, parent],
                |r| r.get(0),
            )
            .optional()?;
        parent = Some(match existing {
            Some(id) => id,
            None => {
                insert_item(
                    c,
                    NewItem {
                        owner_id,
                        name: seg,
                        kind: "folder",
                        parent_id: parent.as_deref(),
                        disk_filename: None,
                        size: 0,
                        preview: None,
                        description: "",
                        starred: false,
                    },
                )?
                .id
            }
        });
    }
    Ok(parent)
}

pub fn make_preview(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    let p = truncate_chars(text.trim_start_matches('\u{feff}'), PREVIEW_CHARS);
    if p.trim().is_empty() {
        None
    } else {
        Some(p)
    }
}

// ---------------------------------------------------------------------------
// Legacy v1 import (data/db.json)
// ---------------------------------------------------------------------------

pub fn import_legacy_json(c: &mut Connection, data_dir: &Path, uploads_dir: &Path) -> Result<usize, String> {
    let json_path = data_dir.join("db.json");
    if !json_path.exists() || user_count(c).map_err(|e| e.to_string())? > 0 {
        return Ok(0);
    }
    let raw = std::fs::read_to_string(&json_path).map_err(|e| e.to_string())?;
    let v: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let s = |o: &serde_json::Value, k: &str| o.get(k).and_then(|x| x.as_str()).map(str::to_string);
    let n = |o: &serde_json::Value, k: &str| o.get(k).and_then(|x| x.as_i64());
    let b = |o: &serde_json::Value, k: &str| o.get(k).and_then(|x| x.as_bool()).unwrap_or(false);

    let tx = c.transaction().map_err(|e| e.to_string())?;
    let mut count = 0;
    for u in v.get("users").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
        let (Some(id), Some(email), Some(hash)) = (s(&u, "id"), s(&u, "email"), s(&u, "passwordHash")) else {
            continue;
        };
        tx.execute(
            "INSERT OR IGNORE INTO users (id, name, email, password_hash, role, quota_bytes, disabled, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
            params![
                id,
                s(&u, "name").unwrap_or_else(|| "Pengguna".into()),
                email.to_lowercase(),
                hash,
                s(&u, "role").unwrap_or_else(|| "user".into()),
                n(&u, "quotaBytes").unwrap_or(5 * 1024 * 1024 * 1024),
                n(&u, "createdAt").unwrap_or_else(now_ms)
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    for it in v.get("items").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
        let (Some(id), Some(owner), Some(name)) = (s(&it, "id"), s(&it, "ownerId"), s(&it, "name")) else { continue };
        let kind = s(&it, "type").unwrap_or_else(|| "file".into());
        let disk = s(&it, "diskFilename").map(|d| d.rsplit(['/', '\\']).next().unwrap_or("").to_string());
        let (category, mime_type, text) = if kind == "folder" {
            ("folder".to_string(), "inode/directory".to_string(), false)
        } else {
            let k = mime::detect(&name);
            (k.category.to_string(), k.mime.to_string(), k.text)
        };
        let size = n(&it, "size").unwrap_or(0);
        let preview = match (&disk, text) {
            (Some(d), true) if size <= 256 * 1024 => {
                std::fs::read(uploads_dir.join(d)).ok().and_then(|bytes| make_preview(&bytes[..bytes.len().min(1024)]))
            }
            _ => None,
        };
        let shared = b(&it, "shared") && s(&it, "shareToken").is_some();
        let created = n(&it, "createdAt").unwrap_or_else(now_ms);
        tx.execute(
            &format!("INSERT OR IGNORE INTO items ({ITEM_COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,NULL,?13,?14,?15,?16,?17,?18,0)"),
            params![
                id,
                owner,
                name,
                kind,
                category,
                mime_type,
                s(&it, "parentId"),
                disk,
                size,
                b(&it, "starred") as i64,
                shared as i64,
                if shared { s(&it, "shareToken") } else { None },
                b(&it, "trashed") as i64,
                if b(&it, "trashed") { Some(now_ms()) } else { None },
                s(&it, "description").unwrap_or_default(),
                preview,
                created,
                n(&it, "updatedAt").unwrap_or(created)
            ],
        )
        .map_err(|e| e.to_string())?;
        count += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    let _ = std::fs::rename(&json_path, data_dir.join("db.json.v1-imported"));
    Ok(count)
}
