//! Public share links: /s/{token}, /s/{token}/raw, /s/{token}/download, /s/{token}/f/{child}

use crate::db::{self, Item};
use crate::files::{disk_path, serve_file, ServeOpts};
use crate::util::{escape_html, format_bytes, now_ms, ApiError, ApiResult};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use serde::Deserialize;
use std::sync::Arc;

fn valid_token(t: &str) -> bool {
    !t.is_empty() && t.len() <= 64 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

async fn active_share(state: &AppState, token: &str) -> ApiResult<Option<Item>> {
    if !valid_token(token) {
        return Ok(None);
    }
    let t = token.to_string();
    let item = state.db.call(move |c| Ok(db::find_item_by_share_token(c, &t)?)).await?;
    let now = now_ms();
    Ok(item.filter(|i| i.share_active(now) && !i.trashed))
}

fn page(title: &str, body: &str, status: StatusCode) -> Response {
    let html = format!(
        "<!DOCTYPE html><html lang=\"id\"><head><meta charset=\"utf-8\">\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
<meta name=\"robots\" content=\"noindex, nofollow\">\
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
        "<div class=\"share-empty\"><svg class=\"icon icon-xl\"><use href=\"/assets/icons.svg#link-2-off\"/></svg>\
<h1>Tautan tidak aktif</h1><p>File ini mungkin sudah dihapus, kedaluwarsa, atau pemiliknya menutup akses tautan publik.</p></div>",
        StatusCode::NOT_FOUND,
    )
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
    let t = escape_html(&token);
    let expiry = item
        .share_expires_at
        .map(|_| "<span class=\"share-chip\">Tautan berbatas waktu</span>".to_string())
        .unwrap_or_default();

    if item.is_folder() {
        let (owner, id) = (item.owner_id.clone(), item.id.clone());
        let children = state
            .db
            .call(move |c| {
                let mut stmt = c.prepare(&format!(
                    "SELECT {} FROM items WHERE owner_id = ?1 AND parent_id = ?2 AND trashed = 0 ORDER BY kind DESC, name COLLATE NOCASE",
                    db::ITEM_COLS
                ))?;
                let rows = stmt.query_map([owner, id], db::item_from_row)?.collect::<Result<Vec<_>, _>>()?;
                Ok(rows)
            })
            .await?;
        let rows: String = if children.is_empty() {
            "<li class=\"share-row muted\">Folder ini kosong.</li>".into()
        } else {
            children
                .iter()
                .map(|c| {
                    if c.is_folder() {
                        format!(
                            "<li class=\"share-row\"><svg class=\"icon\"><use href=\"/assets/icons.svg#folder\"/></svg><span class=\"grow\">{}</span><span class=\"muted\">Folder</span></li>",
                            escape_html(&c.name)
                        )
                    } else {
                        format!(
                            "<li class=\"share-row\"><svg class=\"icon\"><use href=\"/assets/icons.svg#file\"/></svg><span class=\"grow\">{}</span><span class=\"muted\">{}</span><a class=\"btn btn-ghost btn-sm\" href=\"/s/{}/f/{}\">Unduh</a></li>",
                            escape_html(&c.name),
                            format_bytes(c.size),
                            t,
                            escape_html(&c.id)
                        )
                    }
                })
                .collect()
        };
        let body = format!(
            "<header class=\"share-head\"><div class=\"share-icon\"><svg class=\"icon icon-lg\"><use href=\"/assets/icons.svg#folder\"/></svg></div>\
<div><p class=\"eyebrow\">Folder dibagikan</p><h1>{}</h1><p class=\"muted\">{} item {}</p></div></header><ul class=\"share-list\">{}</ul>",
            escape_html(&item.name),
            children.len(),
            expiry,
            rows
        );
        return Ok(page(&item.name, &body, StatusCode::OK));
    }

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
        _ if kind.text && item.size <= 256 * 1024 => {
            let path = disk_path(&state, item.disk_filename.as_deref().unwrap_or(""));
            match tokio::fs::read(&path).await {
                Ok(bytes) => {
                    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(8000)]).into_owned();
                    format!("<pre class=\"share-text\">{}</pre>", escape_html(&text))
                }
                Err(_) => String::new(),
            }
        }
        _ => String::new(),
    };
    let body = format!(
        "<header class=\"share-head\"><div class=\"share-icon\"><svg class=\"icon icon-lg\"><use href=\"/assets/icons.svg#file\"/></svg></div>\
<div class=\"grow\"><p class=\"eyebrow\">File dibagikan</p><h1>{name}</h1><p class=\"muted\">{size} {expiry}</p></div></header>\
{preview}<div class=\"share-actions\"><a class=\"btn btn-primary\" href=\"/s/{t}/download\"><svg class=\"icon\"><use href=\"/assets/icons.svg#download\"/></svg>Unduh file</a></div>",
        name = escape_html(&item.name),
        size = format_bytes(item.size),
    );
    Ok(page(&item.name, &body, StatusCode::OK))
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

pub async fn share_child(
    State(state): State<Arc<AppState>>,
    Path((token, child)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let Some(folder) = active_share(&state, &token).await? else { return Ok(not_found_page()) };
    if !folder.is_folder() || !crate::util::is_valid_id(&child) {
        return Ok(not_found_page());
    }
    let owner = folder.owner_id.clone();
    let item = state.db.call(move |c| Ok(db::get_item(c, &child, &owner)?)).await?;
    match item {
        Some(it) if !it.is_folder() && !it.trashed && it.parent_id.as_deref() == Some(folder.id.as_str()) => {
            serve_shared(&state, &it, &headers, true).await
        }
        _ => Err(ApiError::not_found("File tidak ditemukan.")),
    }
}
