//! File transfer: streaming uploads, ranged/conditional downloads and text editing.

use crate::auth::CurrentUser;
use crate::db::{self, Item, NewItem};
use crate::mime;
use crate::util::{content_disposition, now_ms, percent_decode, sanitize_name, ApiError, ApiResult};
use crate::AppState;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::StreamExt;
use serde::Deserialize;
use std::io::SeekFrom;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;

pub const TEXT_EDIT_MAX: i64 = 2 * 1024 * 1024;
const PREVIEW_SOURCE_BYTES: usize = 1024;

/// Restrictive policy applied to every response containing user-uploaded bytes.
pub const USER_CONTENT_CSP: &str =
    "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox";
/// PDFs are rendered by the browser's isolated PDF viewer, which refuses to run inside a sandbox.
pub const PDF_CSP: &str = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'";

pub fn disk_path(state: &AppState, disk_filename: &str) -> PathBuf {
    let base = disk_filename.rsplit(['/', '\\']).next().unwrap_or("");
    state.cfg.uploads_dir.join(base)
}

#[derive(Debug, PartialEq)]
pub enum RangeSpec {
    Full,
    Partial(u64, u64),
    Unsatisfiable,
}

pub fn parse_range(header: Option<&str>, total: u64) -> RangeSpec {
    let Some(h) = header else { return RangeSpec::Full };
    let Some(spec) = h.trim().strip_prefix("bytes=") else { return RangeSpec::Full };
    if spec.contains(',') {
        return RangeSpec::Full; // Multi-range not supported: serve whole file.
    }
    let Some((a, b)) = spec.split_once('-') else { return RangeSpec::Unsatisfiable };
    let (a, b) = (a.trim(), b.trim());
    if total == 0 {
        return RangeSpec::Unsatisfiable;
    }
    let (start, end) = if a.is_empty() {
        let Ok(n) = b.parse::<u64>() else { return RangeSpec::Unsatisfiable };
        if n == 0 {
            return RangeSpec::Unsatisfiable;
        }
        (total.saturating_sub(n), total - 1)
    } else {
        let Ok(s) = a.parse::<u64>() else { return RangeSpec::Unsatisfiable };
        let e = if b.is_empty() { total - 1 } else { b.parse::<u64>().map(|e| e.min(total - 1)).unwrap_or(u64::MAX) };
        (s, e)
    };
    if start > end || start >= total || end == u64::MAX {
        return RangeSpec::Unsatisfiable;
    }
    RangeSpec::Partial(start, end)
}

pub struct ServeOpts<'a> {
    pub name: &'a str,
    pub force_download: bool,
    pub cache_private: bool,
}

/// Streams a stored file with Range + ETag support and hardened headers.
pub async fn serve_file(path: PathBuf, headers: &HeaderMap, opts: ServeOpts<'_>) -> ApiResult<Response> {
    let mut file = match tokio::fs::File::open(&path).await {
        Ok(f) => f,
        Err(_) => return Err(ApiError::not_found("File fisik tidak ditemukan di server.")),
    };
    let meta = file.metadata().await?;
    let total = meta.len();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let etag = format!("\"{:x}-{:x}\"", total, mtime);

    let kind = mime::detect(opts.name);
    let inline = kind.inline && !opts.force_download;
    let mime_type = if inline { kind.mime } else { "application/octet-stream" };

    let mut builder = Response::builder()
        .header(header::CONTENT_TYPE, mime_type)
        .header(header::CONTENT_DISPOSITION, content_disposition(!inline, opts.name))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ETAG, &etag)
        .header(header::CACHE_CONTROL, if opts.cache_private { "private, no-cache" } else { "public, no-cache" })
        .header("content-security-policy", if mime_type == "application/pdf" { PDF_CSP } else { USER_CONTENT_CSP })
        .header("x-frame-options", "SAMEORIGIN")
        .header("x-content-type-options", "nosniff")
        .header("cross-origin-resource-policy", "same-origin")
        .header("referrer-policy", "no-referrer");

    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
        return Ok(builder.status(StatusCode::NOT_MODIFIED).body(Body::empty()).unwrap());
    }

    let range_hdr = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    match parse_range(range_hdr, total) {
        RangeSpec::Unsatisfiable => Ok(Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
            .body(Body::empty())
            .unwrap()),
        RangeSpec::Partial(start, end) => {
            let len = end - start + 1;
            file.seek(SeekFrom::Start(start)).await?;
            let stream = ReaderStream::with_capacity(file.take(len), 64 * 1024);
            builder = builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"))
                .header(header::CONTENT_LENGTH, len);
            Ok(builder.body(Body::from_stream(stream)).unwrap())
        }
        RangeSpec::Full => {
            let stream = ReaderStream::with_capacity(file, 64 * 1024);
            builder = builder.status(StatusCode::OK).header(header::CONTENT_LENGTH, total);
            Ok(builder.body(Body::from_stream(stream)).unwrap())
        }
    }
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty())
}

fn safe_ext(name: &str) -> String {
    let ext = mime::extension(name);
    if !ext.is_empty() && ext.len() <= 10 && ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
        format!(".{ext}")
    } else {
        String::new()
    }
}

async fn validate_parent(state: &AppState, user_id: &str, parent_id: Option<String>) -> ApiResult<Option<String>> {
    let Some(pid) = parent_id.filter(|p| !p.is_empty()) else { return Ok(None) };
    if !crate::util::is_valid_id(&pid) {
        return Err(ApiError::bad_request("Folder tujuan tidak valid."));
    }
    let uid = user_id.to_string();
    let p = pid.clone();
    let parent = state.db.call(move |c| Ok(db::get_item(c, &p, &uid)?)).await?;
    match parent {
        Some(f) if f.is_folder() && !f.trashed => Ok(Some(pid)),
        _ => Err(ApiError::not_found("Folder tujuan tidak ditemukan.")),
    }
}

// ---------------------------------------------------------------------------
// POST /api/files/upload  (raw body, metadata in headers)
// ---------------------------------------------------------------------------

pub async fn upload(
    State(state): State<Arc<AppState>>,
    cu: CurrentUser,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let raw_name = header_str(&headers, "x-file-name").map(percent_decode).unwrap_or_default();
    let mut name = sanitize_name(&raw_name, 180);
    if name.is_empty() {
        name = "file_unggahan.bin".into();
    }
    let relative_path = header_str(&headers, "x-relative-path").map(percent_decode).unwrap_or_default();
    let parent_id =
        validate_parent(&state, &cu.user.id, header_str(&headers, "x-parent-id").map(str::to_string)).await?;

    let uid = cu.user.id.clone();
    let used = state.db.call(move |c| Ok(db::used_bytes(c, &uid)?)).await? as u64;
    let quota = cu.user.quota_bytes.max(0) as u64;
    if let Some(len) = header_str(&headers, "content-length").and_then(|v| v.parse::<u64>().ok()) {
        if len > state.cfg.max_upload_bytes {
            return Err(too_large(&state));
        }
        if used + len > quota {
            return Err(quota_full());
        }
    }

    let disk_filename = format!("{}{}", crate::util::new_id("blob"), safe_ext(&name));
    let final_path = disk_path(&state, &disk_filename);
    let tmp_path = state.cfg.uploads_dir.join(format!(".tmp-{disk_filename}"));
    let mut file = tokio::fs::File::create(&tmp_path).await?;
    let mut stream = body.into_data_stream();
    let mut received: u64 = 0;
    let mut head: Vec<u8> = Vec::with_capacity(PREVIEW_SOURCE_BYTES);

    let result: ApiResult<()> = async {
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| ApiError::bad_request("Unggahan terputus sebelum selesai."))?;
            received += chunk.len() as u64;
            if received > state.cfg.max_upload_bytes {
                return Err(too_large(&state));
            }
            if used + received > quota {
                return Err(quota_full());
            }
            if head.len() < PREVIEW_SOURCE_BYTES {
                let take = (PREVIEW_SOURCE_BYTES - head.len()).min(chunk.len());
                head.extend_from_slice(&chunk[..take]);
            }
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        file.sync_all().await?;
        Ok(())
    }
    .await;
    drop(file);
    if let Err(e) = result {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(e);
    }
    tokio::fs::rename(&tmp_path, &final_path).await?;

    let kind = mime::detect(&name);
    let preview = if kind.text { db::make_preview(&head) } else { None };
    let uid = cu.user.id.clone();
    let disk = disk_filename.clone();
    let inserted = state
        .db
        .call(move |c| {
            let parent = db::ensure_folder_path(c, &uid, parent_id.as_deref(), &relative_path)?;
            let item = db::insert_item(
                c,
                NewItem {
                    owner_id: &uid,
                    name: &name,
                    kind: "file",
                    parent_id: parent.as_deref(),
                    disk_filename: Some(&disk),
                    size: received as i64,
                    preview,
                    description: "",
                    starred: false,
                },
            )?;
            let used = db::used_bytes(c, &uid)?;
            Ok((item, used))
        })
        .await;
    match inserted {
        Ok((item, used)) => {
            Ok((StatusCode::CREATED, Json(serde_json::json!({ "item": item, "usedBytes": used }))).into_response())
        }
        Err(e) => {
            let _ = tokio::fs::remove_file(&final_path).await;
            Err(e)
        }
    }
}

fn too_large(state: &AppState) -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        format!("Ukuran file melebihi batas unggah maksimum ({} MB).", state.cfg.max_upload_mb),
    )
}

fn quota_full() -> ApiError {
    ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Kuota penyimpanan akun Anda tidak mencukupi.")
}

// ---------------------------------------------------------------------------
// GET/PUT /api/files/{id}/content
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ContentQuery {
    pub download: Option<String>,
}

async fn owned_file(state: &AppState, user_id: &str, id: String) -> ApiResult<Item> {
    if !crate::util::is_valid_id(&id) {
        return Err(ApiError::not_found("File tidak ditemukan."));
    }
    let uid = user_id.to_string();
    let item = state.db.call(move |c| Ok(db::get_item(c, &id, &uid)?)).await?;
    match item {
        Some(it) if !it.is_folder() => Ok(it),
        _ => Err(ApiError::not_found("File tidak ditemukan.")),
    }
}

pub async fn get_content(
    State(state): State<Arc<AppState>>,
    cu: CurrentUser,
    Path(id): Path<String>,
    Query(q): Query<ContentQuery>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let item = owned_file(&state, &cu.user.id, id).await?;
    let path = disk_path(&state, item.disk_filename.as_deref().unwrap_or(""));
    serve_file(
        path,
        &headers,
        ServeOpts { name: &item.name, force_download: q.download.as_deref() == Some("1"), cache_private: true },
    )
    .await
}

#[derive(Deserialize)]
pub struct PutContent {
    pub content: String,
}

pub async fn put_content(
    State(state): State<Arc<AppState>>,
    cu: CurrentUser,
    Path(id): Path<String>,
    Json(body): Json<PutContent>,
) -> ApiResult<Json<serde_json::Value>> {
    let mut item = owned_file(&state, &cu.user.id, id).await?;
    if !mime::detect(&item.name).text {
        return Err(ApiError::bad_request("Jenis file ini tidak dapat diedit sebagai teks."));
    }
    let new_size = body.content.len() as i64;
    if new_size > TEXT_EDIT_MAX {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Dokumen terlalu besar untuk editor (maks. 2 MB)."));
    }
    let uid = cu.user.id.clone();
    let used = state.db.call(move |c| Ok(db::used_bytes(c, &uid)?)).await?;
    if used - item.size + new_size > cu.user.quota_bytes {
        return Err(quota_full());
    }
    let disk = item.disk_filename.clone().unwrap_or_default();
    let path = disk_path(&state, &disk);
    let tmp = state.cfg.uploads_dir.join(format!(".tmp-edit-{}", crate::util::random_token(6)));
    tokio::fs::write(&tmp, body.content.as_bytes()).await?;
    tokio::fs::rename(&tmp, &path).await?;

    item.size = new_size;
    item.preview = db::make_preview(&body.content.as_bytes()[..body.content.len().min(PREVIEW_SOURCE_BYTES)]);
    item.updated_at = now_ms();
    let uid = cu.user.id.clone();
    let saved = item.clone();
    let used = state
        .db
        .call(move |c| {
            db::save_item(c, &saved)?;
            Ok(db::used_bytes(c, &uid)?)
        })
        .await?;
    Ok(Json(serde_json::json!({ "item": item, "usedBytes": used })))
}

// ---------------------------------------------------------------------------
// POST /api/docs  (create a text document)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewDoc {
    pub name: String,
    #[serde(default)]
    pub content: String,
    pub parent_id: Option<String>,
}

pub async fn create_doc(
    State(state): State<Arc<AppState>>,
    cu: CurrentUser,
    Json(body): Json<NewDoc>,
) -> ApiResult<Response> {
    let mut name = sanitize_name(&body.name, 140);
    if name.is_empty() {
        return Err(ApiError::bad_request("Nama dokumen wajib diisi."));
    }
    if !mime::detect(&name).text {
        name.push_str(".txt");
    }
    let size = body.content.len() as i64;
    if size > TEXT_EDIT_MAX {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Dokumen terlalu besar (maks. 2 MB)."));
    }
    let parent_id = validate_parent(&state, &cu.user.id, body.parent_id).await?;
    let uid = cu.user.id.clone();
    let used = state.db.call(move |c| Ok(db::used_bytes(c, &uid)?)).await?;
    if used + size > cu.user.quota_bytes {
        return Err(quota_full());
    }
    let disk_filename = format!("{}{}", crate::util::new_id("blob"), safe_ext(&name));
    tokio::fs::write(disk_path(&state, &disk_filename), body.content.as_bytes()).await?;
    let preview = db::make_preview(&body.content.as_bytes()[..body.content.len().min(PREVIEW_SOURCE_BYTES)]);
    let uid = cu.user.id.clone();
    let (item, used) = state
        .db
        .call(move |c| {
            let item = db::insert_item(
                c,
                NewItem {
                    owner_id: &uid,
                    name: &name,
                    kind: "file",
                    parent_id: parent_id.as_deref(),
                    disk_filename: Some(&disk_filename),
                    size,
                    preview,
                    description: "",
                    starred: false,
                },
            )?;
            Ok((item, db::used_bytes(c, &uid)?))
        })
        .await?;
    Ok((StatusCode::CREATED, Json(serde_json::json!({ "item": item, "usedBytes": used }))).into_response())
}

/// Reads a text file for server-side search (bounded size).
pub fn read_text_for_search(path: &std::path::Path, max: u64) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > max {
        return None;
    }
    std::fs::read(path).ok().map(|b| String::from_utf8_lossy(&b).to_lowercase())
}

pub fn no_store(mut res: Response) -> Response {
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range(None, 100), RangeSpec::Full);
        assert_eq!(parse_range(Some("bytes=0-9"), 100), RangeSpec::Partial(0, 9));
        assert_eq!(parse_range(Some("bytes=90-"), 100), RangeSpec::Partial(90, 99));
        assert_eq!(parse_range(Some("bytes=-10"), 100), RangeSpec::Partial(90, 99));
        assert_eq!(parse_range(Some("bytes=50-500"), 100), RangeSpec::Partial(50, 99));
        assert_eq!(parse_range(Some("bytes=100-"), 100), RangeSpec::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=9-3"), 100), RangeSpec::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=abc"), 100), RangeSpec::Unsatisfiable);
    }
}
