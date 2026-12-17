//! Public share links:
//!   /s/{token}               landing page (file preview or folder listing)
//!   /s/{token}/raw           inline file bytes (sandboxed)
//!   /s/{token}/download      file as attachment
//!   /s/{token}/d/{folder}    a subfolder of a shared folder
//!   /s/{token}/f/{file}      a file anywhere inside a shared folder (`?view=1` = inline)

use crate::db::{self, Item};
use crate::files::{disk_path, serve_file, ServeOpts};
use crate::util::{escape_html, format_bytes, now_ms, ApiResult};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use std::sync::Arc;

/// Folder pages never render more rows than this (keeps memory and page size bounded).
const MAX_LISTED: usize = 1000;

fn valid_token(t: &str) -> bool {
    !t.is_empty() && t.len() <= 64 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Resolves a share token to its item, but only while the link is genuinely live: sharing enabled,
/// not expired, the owner's account is active, and neither the item nor any folder above it is in
/// the trash (trashing a folder must immediately cut off links to everything inside it).
async fn active_share(state: &AppState, token: &str) -> ApiResult<Option<Item>> {
    if !valid_token(token) {
        return Ok(None);
    }
    let t = token.to_string();
    let now = now_ms();
    state
        .db
        .call(move |c| {
            let Some(item) = db::find_item_by_share_token(c, &t)? else { return Ok(None) };
            if !item.share_active(now) {
                return Ok(None);
            }
            let owner_disabled = c
                .query_row("SELECT disabled FROM users WHERE id = ?1", [&item.owner_id], |r| r.get::<_, i64>(0))
                .optional()?
                .unwrap_or(1)
                != 0; // a missing owner counts as disabled
            if owner_disabled || db::in_trash(c, &item.owner_id, &item.id)? {
                return Ok(None);
            }
            Ok(Some(item))
        })
        .await
}

/// Finds `id` inside the shared folder `root`. Returns the item plus the folder trail from just
/// below `root` down to the item's parent (for breadcrumbs). Anything outside the shared folder, or
/// behind a trashed folder, is treated as not found.
async fn shared_descendant(
    state: &AppState,
    root: &Item,
    id: String,
) -> ApiResult<Option<(Item, Vec<(String, String)>)>> {
    if !crate::util::is_valid_id(&id) || id == root.id {
        return Ok(None);
    }
    let (owner, root_id) = (root.owner_id.clone(), root.id.clone());
    state
        .db
        .call(move |c| {
            let chain = db::ancestry(c, &owner, &id)?;
            let Some(pos) = chain.iter().position(|a| a.id == root_id) else { return Ok(None) };
            if chain[..pos].iter().any(|a| a.trashed) {
                return Ok(None);
            }
            let Some(item) = db::get_item(c, &id, &owner)? else { return Ok(None) };
            // chain[0] is the item itself; chain[1..pos] are the folders between it and root.
            let trail = chain[1..pos].iter().rev().map(|a| (a.id.clone(), a.name.clone())).collect();
            Ok(Some((item, trail)))
        })
        .await
}

fn page(title: &str, body: &str, status: StatusCode) -> Response {
    let html = format!(
        "<!DOCTYPE html><html lang=\"id\"><head><meta charset=\"utf-8\">\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
<meta name=\"robots\" content=\"noindex, nofollow\">\
<meta name=\"color-scheme\" content=\"light dark\">\
<title>{title} — AwanDrive</title>\
<link rel=\"icon\" href=\"/favicon.svg\" type=\"image/svg+xml\">\
<link rel=\"stylesheet\" href=\"/assets/app.css?v={v}\"></head>\
<body class=\"share-body\"><main class=\"share-card\">{body}\
<p class=\"share-foot\">Dibagikan melalui <a href=\"https://github.com/adisaputra7/awandrive\" rel=\"noopener noreferrer\" target=\"_blank\">AwanDrive</a></p>\
</main></body></html>",
        title = escape_html(title),
        v = env!("CARGO_PKG_VERSION"),
        body = body
    );
    let mut res = (status, Html(html)).into_response();
    res.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    res
}

fn not_found_page() -> Response {
    page(
        "Tautan tidak aktif",
        "<div class=\"share-empty\"><svg class=\"icon icon-xl\" aria-hidden=\"true\"><use href=\"/assets/icons.svg#link-2-off\"/></svg>\
<h1>Tautan tidak aktif</h1><p>File ini mungkin sudah dihapus, kedaluwarsa, atau pemiliknya menutup akses tautan publik.</p></div>",
        StatusCode::NOT_FOUND,
    )
}

fn icon(name: &str, cls: &str) -> String {
    format!("<svg class=\"icon{cls}\" aria-hidden=\"true\"><use href=\"/assets/icons.svg#{name}\"/></svg>")
}

fn expiry_chip(item: &Item) -> String {
    item.share_expires_at
        .map(|_| "<span class=\"share-chip\">Tautan berbatas waktu</span>".to_string())
        .unwrap_or_default()
}

#[derive(Deserialize)]
pub struct RawQuery {
    raw: Option<String>,
}

pub async fn share_page(
    State(state): State<Arc<AppState>>,
    Path(token): Path<String>,
    Query(q): Query<RawQuery>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let Some(item) = active_share(&state, &token).await? else { return Ok(not_found_page()) };
    if q.raw.as_deref() == Some("1") && !item.is_folder() {
        return serve_shared(&state, &item, &headers, false).await;
    }
    if item.is_folder() {
        return folder_page(&state, &token, &item, &item, &[]).await;
    }
    file_page(&state, &token, &item).await
}

pub async fn share_subfolder(
    State(state): State<Arc<AppState>>,
    Path((token, folder)): Path<(String, String)>,
) -> ApiResult<Response> {
    let Some(root) = active_share(&state, &token).await? else { return Ok(not_found_page()) };
    if !root.is_folder() {
        return Ok(not_found_page());
    }
    match shared_descendant(&state, &root, folder).await? {
        Some((dir, trail)) if dir.is_folder() => folder_page(&state, &token, &root, &dir, &trail).await,
        _ => Ok(not_found_page()),
    }
}

async fn folder_page(
    state: &AppState,
    token: &str,
    root: &Item,
    dir: &Item,
    trail: &[(String, String)],
) -> ApiResult<Response> {
    let (owner, id) = (dir.owner_id.clone(), dir.id.clone());
    let (children, total) = state
        .db
        .call(move |c| {
            let total: i64 = c.query_row(
                "SELECT COUNT(*) FROM items WHERE owner_id = ?1 AND parent_id = ?2 AND trashed = 0",
                [&owner, &id],
                |r| r.get(0),
            )?;
            let mut stmt = c.prepare(&format!(
                "SELECT {} FROM items WHERE owner_id = ?1 AND parent_id = ?2 AND trashed = 0
                 ORDER BY kind DESC, name COLLATE NOCASE LIMIT {MAX_LISTED}",
                db::ITEM_COLS
            ))?;
            let rows = stmt.query_map([owner, id], db::item_from_row)?.collect::<Result<Vec<_>, _>>()?;
            Ok((rows, total))
        })
        .await?;
    let t = escape_html(token);
    let rows: String = if children.is_empty() {
        "<li class=\"share-row muted\">Folder ini kosong.</li>".into()
    } else {
        children
            .iter()
            .map(|c| {
                let name = escape_html(&c.name);
                let id = escape_html(&c.id);
                if c.is_folder() {
                    format!(
                        "<li><a class=\"share-row\" href=\"/s/{t}/d/{id}\">{}<span class=\"grow truncate\">{name}</span>{}</a></li>",
                        icon("folder", ""),
                        icon("chevron-right", " icon-sm muted")
                    )
                } else {
                    let viewable = crate::mime::detect(&c.name).inline;
                    let label = if viewable {
                        format!("<a class=\"grow truncate\" href=\"/s/{t}/f/{id}?view=1\" target=\"_blank\" rel=\"noopener\">{name}</a>")
                    } else {
                        format!("<span class=\"grow truncate\">{name}</span>")
                    };
                    format!(
                        "<li class=\"share-row\">{}{label}<span class=\"muted nowrap\">{}</span>\
<a class=\"btn btn-ghost btn-sm\" href=\"/s/{t}/f/{id}\" aria-label=\"Unduh {name}\">{}<span class=\"hide-mobile\">Unduh</span></a></li>",
                        icon("file", ""),
                        format_bytes(c.size),
                        icon("download", " icon-sm")
                    )
                }
            })
            .collect()
    };
    let more = if total as usize > children.len() {
        format!("<p class=\"muted\">dan {} item lainnya tidak ditampilkan.</p>", total as usize - children.len())
    } else {
        String::new()
    };
    let crumbs = if dir.id == root.id {
        String::new()
    } else {
        let mut html = format!(
            "<nav class=\"share-crumbs\" aria-label=\"Lokasi\"><a href=\"/s/{t}\">{}</a>",
            escape_html(&root.name)
        );
        for (fid, fname) in trail {
            html.push_str(&format!(" / <a href=\"/s/{t}/d/{}\">{}</a>", escape_html(fid), escape_html(fname)));
        }
        html.push_str(&format!(" / <span aria-current=\"page\">{}</span></nav>", escape_html(&dir.name)));
        html
    };
    let body = format!(
        "{crumbs}<header class=\"share-head\"><div class=\"share-icon\">{}</div>\
<div class=\"grow\"><p class=\"eyebrow\">Folder dibagikan</p><h1>{}</h1><p class=\"muted\">{total} item {}</p></div></header>\
<ul class=\"share-list\">{rows}</ul>{more}",
        icon("folder", " icon-lg"),
        escape_html(&dir.name),
        expiry_chip(root),
    );
    Ok(page(&dir.name, &body, StatusCode::OK))
}

async fn file_page(state: &AppState, token: &str, item: &Item) -> ApiResult<Response> {
    let t = escape_html(token);
    let kind = crate::mime::detect(&item.name);
    let raw_url = format!("/s/{t}/raw");
    let preview = match item.category.as_str() {
        "image" => format!(
            "<div class=\"share-preview\"><img src=\"{raw_url}\" alt=\"{}\" decoding=\"async\"></div>",
            escape_html(&item.name)
        ),
        "media" if kind.inline && kind.mime.starts_with("video/") => {
            format!(
                "<div class=\"share-preview\"><video src=\"{raw_url}\" controls preload=\"metadata\"></video></div>"
            )
        }
        "media" if kind.inline => format!(
            "<div class=\"share-preview audio\"><audio src=\"{raw_url}\" controls preload=\"metadata\"></audio></div>"
        ),
        _ if kind.text => {
            // Only the first few KB are needed for the preview; never read the whole file.
            let path = disk_path(state, item.disk_filename.as_deref().unwrap_or(""));
            match read_head(&path, 8000).await {
                Some(bytes) => {
                    let text = String::from_utf8_lossy(&bytes).into_owned();
                    let cut = if (item.size as usize) > bytes.len() { "\n…" } else { "" };
                    format!("<pre class=\"share-text\">{}{cut}</pre>", escape_html(&text))
                }
                None => String::new(),
            }
        }
        _ => String::new(),
    };
    let body = format!(
        "<header class=\"share-head\"><div class=\"share-icon\">{}</div>\
<div class=\"grow\"><p class=\"eyebrow\">File dibagikan</p><h1>{name}</h1><p class=\"muted\">{size} {expiry}</p></div></header>\
{preview}<div class=\"share-actions\"><a class=\"btn btn-primary\" href=\"/s/{t}/download\">{}Unduh file</a></div>",
        icon("file", " icon-lg"),
        icon("download", ""),
        name = escape_html(&item.name),
        size = format_bytes(item.size),
        expiry = expiry_chip(item),
    );
    Ok(page(&item.name, &body, StatusCode::OK))
}

async fn read_head(path: &std::path::Path, max: usize) -> Option<Vec<u8>> {
    use tokio::io::AsyncReadExt;
    let file = tokio::fs::File::open(path).await.ok()?;
    let mut buf = Vec::with_capacity(max);
    file.take(max as u64).read_to_end(&mut buf).await.ok()?;
    Some(buf)
}

async fn serve_shared(state: &AppState, item: &Item, headers: &HeaderMap, download: bool) -> ApiResult<Response> {
    let path = disk_path(state, item.disk_filename.as_deref().unwrap_or(""));
    serve_file(path, headers, ServeOpts { name: &item.name, force_download: download, cache_private: false }).await
}

pub async fn share_raw(
    State(state): State<Arc<AppState>>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    match active_share(&state, &token).await? {
        Some(item) if !item.is_folder() => serve_shared(&state, &item, &headers, false).await,
        _ => Ok(not_found_page()),
    }
}

pub async fn share_download(
    State(state): State<Arc<AppState>>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    match active_share(&state, &token).await? {
        Some(item) if !item.is_folder() => serve_shared(&state, &item, &headers, true).await,
        _ => Ok(not_found_page()),
    }
}

#[derive(Deserialize)]
pub struct ViewQuery {
    view: Option<String>,
}

pub async fn share_child(
    State(state): State<Arc<AppState>>,
    Path((token, child)): Path<(String, String)>,
    Query(q): Query<ViewQuery>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let Some(folder) = active_share(&state, &token).await? else { return Ok(not_found_page()) };
    if !folder.is_folder() {
        return Ok(not_found_page());
    }
    match shared_descendant(&state, &folder, child).await? {
        Some((it, _)) if !it.is_folder() && !it.trashed => {
            serve_shared(&state, &it, &headers, q.view.as_deref() != Some("1")).await
        }
        _ => Ok(not_found_page()),
    }
}
