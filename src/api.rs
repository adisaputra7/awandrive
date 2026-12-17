//! JSON REST API handlers.

use crate::auth::{self, AdminUser, CurrentUser};
use crate::db::{self, Item, NewItem, User};
use crate::files;
use crate::util::{self, is_valid_id, now_ms, random_token, sanitize_name, ApiError, ApiResult};
use crate::AppState;
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::header::{SET_COOKIE, USER_AGENT};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

type JsonResult = ApiResult<Json<Value>>;

// ---------------------------------------------------------------------------
// Health & auth
// ---------------------------------------------------------------------------

pub async fn health(State(state): State<Arc<AppState>>) -> JsonResult {
    let users = state.db.call(|c| Ok(db::user_count(c)?)).await?;
    Ok(Json(json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "setupRequired": users == 0,
        "allowRegistration": state.cfg.allow_registration || users == 0,
        "maxUploadMB": state.cfg.max_upload_mb,
        "defaultQuotaMB": state.cfg.default_quota_bytes / 1024 / 1024,
        "trashRetentionDays": state.cfg.trash_retention_days,
        "minPasswordLength": auth::MIN_PASSWORD,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterBody {
    name: String,
    email: String,
    password: String,
    #[serde(default)]
    issue_token: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginBody {
    email: String,
    password: String,
    #[serde(default)]
    issue_token: bool,
}

fn normalize_email(e: &str) -> ApiResult<String> {
    let email = e.trim().to_lowercase();
    let valid = email.len() <= 254
        && email.split_once('@').is_some_and(|(l, d)| !l.is_empty() && d.contains('.') && !d.starts_with('.'))
        && !email.chars().any(|c| c.is_whitespace() || c.is_control());
    if !valid {
        return Err(ApiError::bad_request("Alamat email tidak valid."));
    }
    Ok(email)
}

fn clean_person_name(n: &str) -> ApiResult<String> {
    let name: String = n.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(80).collect();
    if name.is_empty() {
        return Err(ApiError::bad_request("Nama wajib diisi."));
    }
    Ok(name)
}

async fn session_response(
    state: &AppState,
    headers: &HeaderMap,
    ip: &str,
    user: User,
    issue_token: bool,
    status: StatusCode,
) -> ApiResult<Response> {
    let ua = headers.get(USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or("");
    let session = auth::create_session(state, &user.id, ua, ip).await?;
    let uid = user.id.clone();
    let used = state.db.call(move |c| Ok(db::used_bytes(c, &uid)?)).await?;
    let mut body = json!({ "user": user, "usedBytes": used, "quotaBytes": user.quota_bytes });
    if issue_token {
        body["token"] = json!(session.token);
    }
    let cookie = auth::session_cookie(state, headers, &session.token, session.max_age_secs);
    let mut res = (status, Json(body)).into_response();
    res.headers_mut().insert(SET_COOKIE, cookie.parse().map_err(|_| ApiError::internal())?);
    res.headers_mut().insert("cache-control", "no-store".parse().unwrap());
    Ok(res)
}

pub async fn register(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<RegisterBody>,
) -> ApiResult<Response> {
    if !auth::origin_allowed(&state, &headers) {
        return Err(ApiError::forbidden("Permintaan lintas situs ditolak."));
    }
    let ip = auth::client_ip(&state, &headers, peer.ip());
    let ip_key = format!("reg:{}", auth::ip_rate_key(&ip));
    if let Some(wait) = state.limiter.check(&ip_key, 10) {
        return Err(auth::too_many(wait));
    }
    let name = clean_person_name(&body.name)?;
    let email = normalize_email(&body.email)?;
    auth::validate_password(&body.password)?;

    let allow = state.cfg.allow_registration;
    let count = state.db.call(|c| Ok(db::user_count(c)?)).await?;
    if !allow && count > 0 {
        return Err(ApiError::forbidden("Pendaftaran pengguna baru dinonaktifkan oleh administrator."));
    }
    state.limiter.record_failure(&ip_key); // counts registrations per IP to slow down abuse
    let hash = auth::hash_password(&state, body.password).await?;
    let quota = state.cfg.default_quota_bytes;
    let uploads = state.cfg.uploads_dir.clone();
    let user = state
        .db
        .call(move |c| {
            // Re-checked under the DB lock: with registration closed, only the very first account
            // may still be created, even if several setup requests race each other.
            if !allow && db::user_count(c)? > 0 {
                return Err(ApiError::forbidden("Pendaftaran pengguna baru dinonaktifkan oleh administrator."));
            }
            if db::find_user_by_email(c, &email)?.is_some() {
                return Err(ApiError::new(StatusCode::CONFLICT, "Email tersebut sudah terdaftar."));
            }
            let role = if db::user_count(c)? == 0 { "admin" } else { "user" };
            let user = db::insert_user(c, &name, &email, &hash, role, quota)?;
            seed_welcome(c, &user.id, &uploads)?;
            Ok(user)
        })
        .await?;
    session_response(&state, &headers, &ip, user, body.issue_token, StatusCode::CREATED).await
}

fn seed_welcome(c: &rusqlite::Connection, user_id: &str, uploads: &std::path::Path) -> ApiResult<()> {
    let text = "# Selamat datang di AwanDrive\n\nCloud pribadi Anda sudah aktif.\n\n\
- Seret & lepas file ke jendela untuk mengunggah.\n\
- Klik kanan sebuah item untuk membuka menu aksi.\n\
- Tekan `/` untuk mencari, `?` untuk melihat semua pintasan keyboard.\n\
- Bagikan file lewat tautan publik dengan masa berlaku.\n";
    let disk = format!("{}.md", crate::util::new_id("blob"));
    std::fs::write(uploads.join(&disk), text)?;
    db::insert_item(
        c,
        NewItem {
            owner_id: user_id,
            name: "Selamat-datang.md",
            kind: "file",
            parent_id: None,
            disk_filename: Some(&disk),
            size: text.len() as i64,
            preview: db::make_preview(text.as_bytes()),
            description: "Panduan singkat AwanDrive.",
            starred: true,
        },
    )?;
    Ok(())
}

pub async fn login(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<LoginBody>,
) -> ApiResult<Response> {
    if !auth::origin_allowed(&state, &headers) {
        return Err(ApiError::forbidden("Permintaan lintas situs ditolak."));
    }
    let ip = auth::client_ip(&state, &headers, peer.ip());
    let email = body.email.trim().to_lowercase();
    let ip_key = format!("ip:{}", auth::ip_rate_key(&ip));
    let email_key = format!("email:{email}");
    if let Some(wait) = state.limiter.check(&ip_key, 30).or_else(|| state.limiter.check(&email_key, 8)) {
        return Err(auth::too_many(wait));
    }
    let e = email.clone();
    let user = state.db.call(move |c| Ok(db::find_user_by_email(c, &e)?)).await?;
    // Always run a hash verification to keep timing uniform for unknown emails.
    let stored = match user.as_ref() {
        Some(u) => u.password_hash.clone(),
        None => {
            let st = state.clone();
            tokio::task::spawn_blocking(move || {
                st.dummy_hash.get_or_init(|| auth::hash_password_blocking(&crate::util::random_token(16))).clone()
            })
            .await
            .map_err(|_| ApiError::internal())?
        }
    };
    let (ok, needs_rehash) = auth::verify_password(&state, body.password.clone(), stored).await?;
    let user = match user {
        Some(u) if ok && !u.disabled => u,
        Some(u) if ok && u.disabled => return Err(ApiError::forbidden("Akun ini dinonaktifkan oleh administrator.")),
        _ => {
            state.limiter.record_failure(&ip_key);
            state.limiter.record_failure(&email_key);
            return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Email atau kata sandi salah."));
        }
    };
    state.limiter.clear(&email_key);
    if needs_rehash {
        let new_hash = auth::hash_password(&state, body.password).await?;
        let uid = user.id.clone();
        state
            .db
            .call(move |c| {
                c.execute("UPDATE users SET password_hash = ?2 WHERE id = ?1", params![uid, new_hash])?;
                Ok(())
            })
            .await?;
    }
    session_response(&state, &headers, &ip, user, body.issue_token, StatusCode::OK).await
}

pub async fn logout(State(state): State<Arc<AppState>>, cu: CurrentUser) -> ApiResult<Response> {
    let h = cu.session_hash.clone();
    state
        .db
        .call(move |c| {
            c.execute("DELETE FROM sessions WHERE token_hash = ?1", [h])?;
            Ok(())
        })
        .await?;
    let mut res = Json(json!({ "ok": true })).into_response();
    res.headers_mut().insert(SET_COOKIE, auth::clear_cookie().parse().unwrap());
    Ok(res)
}

pub async fn me(State(state): State<Arc<AppState>>, cu: CurrentUser) -> JsonResult {
    let uid = cu.user.id.clone();
    let h = cu.session_hash.clone();
    let (used, sessions) = state
        .db
        .call(move |c| {
            let used = db::used_bytes(c, &uid)?;
            let mut stmt = c.prepare(
                "SELECT token_hash, created_at, last_seen, user_agent, ip FROM sessions
                 WHERE user_id = ?1 AND expires_at > ?2 ORDER BY last_seen DESC LIMIT 20",
            )?;
            let rows = stmt
                .query_map(params![uid, now_ms()], |r| {
                    let th: String = r.get(0)?;
                    Ok(json!({
                        "id": &th[..12],
                        "current": th == h,
                        "createdAt": r.get::<_, i64>(1)?,
                        "lastSeen": r.get::<_, i64>(2)?,
                        "userAgent": r.get::<_, String>(3)?,
                        "ip": r.get::<_, String>(4)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok((used, rows))
        })
        .await?;
    Ok(Json(json!({ "user": cu.user, "usedBytes": used, "quotaBytes": cu.user.quota_bytes, "sessions": sessions })))
}

#[derive(Deserialize)]
pub struct UpdateMe {
    name: Option<String>,
}

pub async fn update_me(State(state): State<Arc<AppState>>, cu: CurrentUser, Json(b): Json<UpdateMe>) -> JsonResult {
    let mut user = cu.user.clone();
    if let Some(n) = b.name {
        user.name = clean_person_name(&n)?;
    }
    let u = user.clone();
    state
        .db
        .call(move |c| {
            c.execute("UPDATE users SET name = ?2 WHERE id = ?1", params![u.id, u.name])?;
            Ok(())
        })
        .await?;
    Ok(Json(json!({ "user": user })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangePassword {
    current_password: String,
    new_password: String,
}

pub async fn change_password(
    State(state): State<Arc<AppState>>,
    cu: CurrentUser,
    Json(b): Json<ChangePassword>,
) -> JsonResult {
    let key = format!("pw:{}", cu.user.id);
    if let Some(wait) = state.limiter.check(&key, 8) {
        return Err(auth::too_many(wait));
    }
    let (ok, _) = auth::verify_password(&state, b.current_password, cu.user.password_hash.clone()).await?;
    if !ok {
        state.limiter.record_failure(&key);
        return Err(ApiError::bad_request("Kata sandi saat ini salah."));
    }
    auth::validate_password(&b.new_password)?;
    let hash = auth::hash_password(&state, b.new_password).await?;
    let (uid, h) = (cu.user.id.clone(), cu.session_hash.clone());
    state
        .db
        .call(move |c| {
            c.execute("UPDATE users SET password_hash = ?2 WHERE id = ?1", params![uid, hash])?;
            c.execute("DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2", params![uid, h])?;
            Ok(())
        })
        .await?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn logout_others(State(state): State<Arc<AppState>>, cu: CurrentUser) -> JsonResult {
    let (uid, h) = (cu.user.id.clone(), cu.session_hash.clone());
    let n = state
        .db
        .call(move |c| Ok(c.execute("DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2", params![uid, h])?))
        .await?;
    Ok(Json(json!({ "ok": true, "revoked": n })))
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ItemList {
    items: Vec<Item>,
    used_bytes: i64,
    quota_bytes: i64,
}

/// The whole drive in one response (the client derives every view from it). Serialised straight
/// from the structs, without an intermediate `serde_json::Value` tree, and gzip-streamed.
pub async fn list_items(
    State(state): State<Arc<AppState>>,
    cu: CurrentUser,
    headers: HeaderMap,
) -> ApiResult<Response> {
    // Queries run one at a time on the database thread anyway, so waiting here costs no throughput
    // and caps how many full lists sit in memory at once.
    let _permit = state.list_permits.acquire().await.map_err(|_| ApiError::internal())?;
    let uid = cu.user.id.clone();
    let (items, used) = state.db.call(move |c| Ok((db::list_items(c, &uid)?, db::used_bytes(c, &uid)?))).await?;
    util::json_response(&headers, ItemList { items, used_bytes: used, quota_bytes: cu.user.quota_bytes }).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewFolder {
    name: String,
    parent_id: Option<String>,
}

pub async fn create_folder(
    State(state): State<Arc<AppState>>,
    cu: CurrentUser,
    Json(b): Json<NewFolder>,
) -> ApiResult<Response> {
    let name = sanitize_name(&b.name, 140);
    if name.is_empty() {
        return Err(ApiError::bad_request("Nama folder wajib diisi."));
    }
    let uid = cu.user.id.clone();
    let parent = b.parent_id.filter(|p| !p.is_empty());
    let item = state
        .db
        .call(move |c| {
            if let Some(p) = &parent {
                match db::get_item(c, p, &uid)? {
                    Some(f) if f.is_folder() && !f.trashed => {}
                    _ => return Err(ApiError::not_found("Folder induk tidak ditemukan.")),
                }
            }
            Ok(db::insert_item(
                c,
                NewItem {
                    owner_id: &uid,
                    name: &name,
                    kind: "folder",
                    parent_id: parent.as_deref(),
                    disk_filename: None,
                    size: 0,
                    preview: None,
                    description: "",
                    starred: false,
                },
            )?)
        })
        .await?;
    Ok((StatusCode::CREATED, Json(json!({ "item": item }))).into_response())
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PatchItem {
    name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    parent_id: Option<Option<String>>,
    starred: Option<bool>,
    trashed: Option<bool>,
    description: Option<String>,
    shared: Option<bool>,
    /// Share link lifetime in days; 0 or null = never expires.
    share_expires_days: Option<i64>,
    #[serde(default)]
    rotate_share_token: bool,
}

fn double_option<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Ok(Some(Option::<String>::deserialize(d)?))
}

/// Applies a patch to an item inside a DB transaction context.
fn apply_patch(c: &rusqlite::Connection, uid: &str, item: &mut Item, p: &PatchItem) -> ApiResult<()> {
    let now = now_ms();
    if let Some(n) = &p.name {
        let n = sanitize_name(n, 160);
        if n.is_empty() {
            return Err(ApiError::bad_request("Nama tidak boleh kosong."));
        }
        if !item.is_folder() {
            let k = crate::mime::detect(&n);
            item.category = k.category.to_string();
            item.mime_type = k.mime.to_string();
        }
        if n != item.name {
            item.updated_at = now; // "modified" tracks content and name, not stars, shares or moves
        }
        item.name = n;
    }
    if let Some(target) = &p.parent_id {
        let target = target.clone().filter(|t| !t.is_empty());
        if let Some(t) = &target {
            match db::get_item(c, t, uid)? {
                Some(f) if f.is_folder() && !f.trashed => {}
                _ => return Err(ApiError::bad_request("Folder tujuan tidak valid.")),
            }
            if item.is_folder() && db::is_inside(c, uid, &item.id, t)? {
                return Err(ApiError::bad_request("Tidak dapat memindahkan folder ke dalam dirinya sendiri."));
            }
            if db::in_trash(c, uid, t)? {
                return Err(ApiError::bad_request("Folder tujuan tidak valid."));
            }
        }
        item.parent_id = target;
    }
    if let Some(s) = p.starred {
        item.starred = s;
    }
    if let Some(t) = p.trashed {
        item.trashed = t;
        item.trashed_at = if t { Some(now) } else { None };
        if !t {
            // Restoring into a folder that is itself (or anywhere above) in the trash would leave the
            // item invisible, so it goes back to the drive root instead.
            if let Some(pid) = item.parent_id.clone() {
                if db::get_item(c, &pid, uid)?.is_none() || db::in_trash(c, uid, &pid)? {
                    item.parent_id = None;
                }
            }
        }
    }
    if let Some(d) = &p.description {
        item.description = d.chars().filter(|c| !c.is_control() || *c == '\n').take(1000).collect();
    }
    if let Some(s) = p.shared {
        item.shared = s;
        if s && item.share_token.is_none() {
            item.share_token = Some(random_token(18));
        }
    }
    if p.rotate_share_token && item.shared {
        item.share_token = Some(random_token(18));
    }
    if let Some(days) = p.share_expires_days {
        item.share_expires_at = if days > 0 { Some(now + days.min(3650) * 86_400_000) } else { None };
    }
    Ok(())
}

pub async fn patch_item(
    State(state): State<Arc<AppState>>,
    cu: CurrentUser,
    Path(id): Path<String>,
    Json(p): Json<PatchItem>,
) -> JsonResult {
    if !is_valid_id(&id) {
        return Err(ApiError::not_found("Item tidak ditemukan."));
    }
    let uid = cu.user.id.clone();
    let item = state
        .db
        .call(move |c| {
            let mut item = db::get_item(c, &id, &uid)?.ok_or_else(|| ApiError::not_found("Item tidak ditemukan."))?;
            apply_patch(c, &uid, &mut item, &p)?;
            db::save_item(c, &item)?;
            Ok(item)
        })
        .await?;
    Ok(Json(json!({ "item": item })))
}

pub async fn delete_item(State(state): State<Arc<AppState>>, cu: CurrentUser, Path(id): Path<String>) -> JsonResult {
    if !is_valid_id(&id) {
        return Err(ApiError::not_found("Item tidak ditemukan."));
    }
    let uid = cu.user.id.clone();
    let (removed, files, used) = state
        .db
        .call(move |c| {
            if db::get_item(c, &id, &uid)?.is_none() {
                return Err(ApiError::not_found("Item tidak ditemukan."));
            }
            let d = db::delete_items(c, &uid, &[id])?;
            Ok((d.ids.len(), d.files, db::used_bytes(c, &uid)?))
        })
        .await?;
    files::remove_blobs(&state, files).await;
    Ok(Json(json!({ "removed": removed, "usedBytes": used })))
}

pub async fn empty_trash(State(state): State<Arc<AppState>>, cu: CurrentUser) -> JsonResult {
    let uid = cu.user.id.clone();
    let (removed, files, used) = state
        .db
        .call(move |c| {
            let ids = db::trashed_ids(c, &uid)?;
            let d = db::delete_items(c, &uid, &ids)?;
            Ok((d.ids.len(), d.files, db::used_bytes(c, &uid)?))
        })
        .await?;
    files::remove_blobs(&state, files).await;
    Ok(Json(json!({ "removed": removed, "usedBytes": used })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkBody {
    ids: Vec<String>,
    action: String,
    parent_id: Option<String>,
}

pub async fn bulk(State(state): State<Arc<AppState>>, cu: CurrentUser, Json(b): Json<BulkBody>) -> JsonResult {
    if b.ids.is_empty() || b.ids.len() > 1000 || !b.ids.iter().all(|i| is_valid_id(i)) {
        return Err(ApiError::bad_request("Daftar item tidak valid."));
    }
    let uid = cu.user.id.clone();
    let action = b.action.clone();
    // Returns exactly what changed (updated items / removed ids) so the client can patch its local
    // state instead of re-downloading the whole drive after every action.
    let (items, removed, files, used) = state
        .db
        .call(move |c| {
            if action == "delete" {
                let owned: Vec<String> =
                    b.ids.iter().filter(|id| matches!(db::get_item(c, id, &uid), Ok(Some(_)))).cloned().collect();
                let d = db::delete_items(c, &uid, &owned)?;
                return Ok((Vec::new(), d.ids, d.files, db::used_bytes(c, &uid)?));
            }
            let patch = match action.as_str() {
                "trash" => PatchItem { trashed: Some(true), ..Default::default() },
                "restore" => PatchItem { trashed: Some(false), ..Default::default() },
                "star" => PatchItem { starred: Some(true), ..Default::default() },
                "unstar" => PatchItem { starred: Some(false), ..Default::default() },
                "move" => PatchItem { parent_id: Some(b.parent_id.clone()), ..Default::default() },
                _ => return Err(ApiError::bad_request("Aksi tidak dikenal.")),
            };
            let tx = c.transaction()?;
            let mut items = Vec::with_capacity(b.ids.len());
            for id in &b.ids {
                let Some(mut item) = db::get_item(&tx, id, &uid)? else { continue };
                apply_patch(&tx, &uid, &mut item, &patch)?;
                db::save_item(&tx, &item)?;
                items.push(item);
            }
            tx.commit()?;
            Ok((items, Vec::new(), Vec::new(), db::used_bytes(c, &uid)?))
        })
        .await?;
    files::remove_blobs(&state, files).await;
    let changed = items.len() + removed.len();
    Ok(Json(json!({ "ok": true, "changed": changed, "items": items, "removed": removed, "usedBytes": used })))
}

#[derive(Deserialize)]
pub struct SearchQuery {
    q: String,
}

/// Sets a flag when dropped: lets blocking work notice that the client went away.
struct CancelOnDrop(Arc<AtomicBool>);
impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

const SEARCH_FILE_MAX: i64 = 512 * 1024;

/// Full-text search inside text documents (names/descriptions are filtered client-side instantly).
/// Bounded three ways so it can't starve the server: a global concurrency limit, a per-request
/// read budget, and cancellation as soon as the client aborts (e.g. the user keeps typing).
pub async fn search(State(state): State<Arc<AppState>>, cu: CurrentUser, Query(sq): Query<SearchQuery>) -> JsonResult {
    let needle = sq.q.trim().to_lowercase();
    if needle.chars().count() < 2 || needle.len() > 200 {
        return Ok(Json(json!({ "ids": [] })));
    }
    let _permit = state.search_permits.acquire().await.map_err(|_| ApiError::internal())?;
    let uid = cu.user.id.clone();
    let candidates: Vec<(String, String, i64)> = state
        .db
        .call(move |c| {
            let mut stmt = c.prepare_cached(
                "SELECT id, name, disk_filename, size FROM items
                 WHERE owner_id = ?1 AND kind = 'file' AND trashed = 0 AND disk_filename IS NOT NULL AND size <= ?2
                 ORDER BY updated_at DESC",
            )?;
            let rows = stmt
                .query_map(params![uid, SEARCH_FILE_MAX], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?))
                })?
                .filter_map(Result::ok)
                .filter(|(_, name, _, _)| crate::mime::detect(name).text)
                .map(|(id, _, disk, size)| (id, disk, size))
                .collect();
            Ok(rows)
        })
        .await?;
    let uploads = state.cfg.uploads_dir.clone();
    let cancelled = Arc::new(AtomicBool::new(false));
    let _guard = CancelOnDrop(cancelled.clone());
    let ids = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        let mut budget: i64 = 64 * 1024 * 1024;
        for (id, disk, size) in candidates {
            if budget <= 0 || out.len() >= 200 || cancelled.load(Ordering::Relaxed) {
                break;
            }
            budget -= size;
            if let Some(text) = files::read_text_for_search(&uploads.join(&disk), SEARCH_FILE_MAX as u64) {
                if text.contains(&needle) {
                    out.push(id);
                }
            }
        }
        out
    })
    .await
    .map_err(|_| ApiError::internal())?;
    Ok(Json(json!({ "ids": ids })))
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

pub async fn admin_list_users(State(state): State<Arc<AppState>>, _a: AdminUser) -> JsonResult {
    let users = state
        .db
        .call(|c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {}, (SELECT COALESCE(SUM(size),0) FROM items WHERE owner_id = users.id AND kind='file'),
                        (SELECT COUNT(*) FROM items WHERE owner_id = users.id)
                 FROM users ORDER BY created_at",
                db::USER_COLS
            ))?;
            let rows = stmt
                .query_map([], |r| {
                    let u = db::user_from_row(r)?;
                    let mut v = serde_json::to_value(&u).unwrap_or(Value::Null);
                    v["usedBytes"] = json!(r.get::<_, i64>(8)?);
                    v["itemCount"] = json!(r.get::<_, i64>(9)?);
                    Ok(v)
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(json!({ "users": users })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminCreateUser {
    name: String,
    email: String,
    password: String,
    #[serde(default)]
    role: Option<String>,
    quota_mb: Option<i64>,
}

pub async fn admin_create_user(
    State(state): State<Arc<AppState>>,
    _a: AdminUser,
    Json(b): Json<AdminCreateUser>,
) -> ApiResult<Response> {
    let name = clean_person_name(&b.name)?;
    let email = normalize_email(&b.email)?;
    auth::validate_password(&b.password)?;
    let role = if b.role.as_deref() == Some("admin") { "admin" } else { "user" };
    let quota = b
        .quota_mb
        .map(|m| m.clamp(10, crate::config::MAX_QUOTA_MB) * 1024 * 1024)
        .unwrap_or(state.cfg.default_quota_bytes);
    let hash = auth::hash_password(&state, b.password).await?;
    let uploads = state.cfg.uploads_dir.clone();
    let user = state
        .db
        .call(move |c| {
            if db::find_user_by_email(c, &email)?.is_some() {
                return Err(ApiError::new(StatusCode::CONFLICT, "Email tersebut sudah terdaftar."));
            }
            let u = db::insert_user(c, &name, &email, &hash, role, quota)?;
            seed_welcome(c, &u.id, &uploads)?;
            Ok(u)
        })
        .await?;
    Ok((StatusCode::CREATED, Json(json!({ "user": user }))).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminPatchUser {
    role: Option<String>,
    quota_mb: Option<i64>,
    disabled: Option<bool>,
    password: Option<String>,
}

pub async fn admin_patch_user(
    State(state): State<Arc<AppState>>,
    AdminUser(admin): AdminUser,
    Path(id): Path<String>,
    Json(b): Json<AdminPatchUser>,
) -> JsonResult {
    if !is_valid_id(&id) {
        return Err(ApiError::not_found("Pengguna tidak ditemukan."));
    }
    let new_hash = match &b.password {
        Some(pw) => {
            auth::validate_password(pw)?;
            Some(auth::hash_password(&state, pw.clone()).await?)
        }
        None => None,
    };
    let is_self = id == admin.user.id;
    let user = state
        .db
        .call(move |c| {
            let mut u = db::find_user(c, &id)?.ok_or_else(|| ApiError::not_found("Pengguna tidak ditemukan."))?;
            if let Some(r) = &b.role {
                if is_self && r != "admin" {
                    return Err(ApiError::bad_request("Anda tidak dapat menurunkan peran akun sendiri."));
                }
                u.role = if r == "admin" { "admin".into() } else { "user".into() };
            }
            if let Some(q) = b.quota_mb {
                u.quota_bytes = q.clamp(10, crate::config::MAX_QUOTA_MB) * 1024 * 1024;
            }
            if let Some(d) = b.disabled {
                if is_self && d {
                    return Err(ApiError::bad_request("Anda tidak dapat menonaktifkan akun sendiri."));
                }
                u.disabled = d;
            }
            c.execute(
                "UPDATE users SET role = ?2, quota_bytes = ?3, disabled = ?4 WHERE id = ?1",
                params![u.id, u.role, u.quota_bytes, u.disabled as i64],
            )?;
            if let Some(h) = new_hash {
                c.execute("UPDATE users SET password_hash = ?2 WHERE id = ?1", params![u.id, h])?;
                c.execute("DELETE FROM sessions WHERE user_id = ?1", [&u.id])?;
            }
            if u.disabled {
                c.execute("DELETE FROM sessions WHERE user_id = ?1", [&u.id])?;
            }
            Ok(u)
        })
        .await?;
    Ok(Json(json!({ "user": user })))
}

pub async fn admin_delete_user(
    State(state): State<Arc<AppState>>,
    AdminUser(admin): AdminUser,
    Path(id): Path<String>,
) -> JsonResult {
    if id == admin.user.id {
        return Err(ApiError::bad_request("Anda tidak dapat menghapus akun sendiri."));
    }
    if !is_valid_id(&id) {
        return Err(ApiError::not_found("Pengguna tidak ditemukan."));
    }
    let files = state
        .db
        .call(move |c| {
            if db::find_user(c, &id)?.is_none() {
                return Err(ApiError::not_found("Pengguna tidak ditemukan."));
            }
            let mut stmt =
                c.prepare("SELECT disk_filename FROM items WHERE owner_id = ?1 AND disk_filename IS NOT NULL")?;
            let files = stmt.query_map([&id], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
            drop(stmt);
            c.execute("DELETE FROM items WHERE owner_id = ?1", [&id])?;
            c.execute("DELETE FROM sessions WHERE user_id = ?1", [&id])?;
            c.execute("DELETE FROM users WHERE id = ?1", [&id])?;
            Ok(files)
        })
        .await?;
    files::remove_blobs(&state, files).await;
    Ok(Json(json!({ "ok": true })))
}
