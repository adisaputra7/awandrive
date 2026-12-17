//! Embedded static frontend assets (compiled into the binary, gzip-compressed once at startup).

use crate::AppState;
use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use flate2::write::GzEncoder;
use flate2::Compression;
use std::collections::HashMap;
use std::io::Write;
use std::sync::Arc;

struct Embedded {
    path: &'static str,
    file: &'static str,
    mime: &'static str,
    bytes: &'static [u8],
    immutable: bool,
}

const FILES: &[Embedded] = &[
    Embedded {
        path: "/",
        file: "index.html",
        mime: "text/html; charset=utf-8",
        bytes: include_bytes!("../public/index.html"),
        immutable: false,
    },
    Embedded {
        path: "/assets/app.js",
        file: "app.js",
        mime: "text/javascript; charset=utf-8",
        bytes: include_bytes!("../public/app.js"),
        immutable: true,
    },
    Embedded {
        path: "/assets/app.css",
        file: "app.css",
        mime: "text/css; charset=utf-8",
        bytes: include_bytes!("../public/app.css"),
        immutable: true,
    },
    Embedded {
        path: "/assets/icons.svg",
        file: "icons.svg",
        mime: "image/svg+xml",
        bytes: include_bytes!("../public/icons.svg"),
        immutable: true,
    },
    Embedded {
        path: "/favicon.svg",
        file: "favicon.svg",
        mime: "image/svg+xml",
        bytes: include_bytes!("../public/favicon.svg"),
        immutable: false,
    },
    Embedded {
        path: "/manifest.webmanifest",
        file: "manifest.webmanifest",
        mime: "application/manifest+json",
        bytes: include_bytes!("../public/manifest.webmanifest"),
        immutable: false,
    },
];

pub struct Asset {
    mime: &'static str,
    file: &'static str,
    raw: Vec<u8>,
    gz: Vec<u8>,
    etag: String,
    immutable: bool,
}

pub struct Assets {
    map: HashMap<&'static str, Asset>,
}

fn gzip(data: &[u8]) -> Vec<u8> {
    let mut enc = GzEncoder::new(Vec::with_capacity(data.len() / 3), Compression::best());
    let _ = enc.write_all(data);
    enc.finish().unwrap_or_default()
}

fn render(file: &str, bytes: &[u8]) -> Vec<u8> {
    if file == "index.html" {
        String::from_utf8_lossy(bytes).replace("{{VERSION}}", env!("CARGO_PKG_VERSION")).into_bytes()
    } else {
        bytes.to_vec()
    }
}

impl Assets {
    pub fn load() -> Self {
        let mut map = HashMap::new();
        for f in FILES {
            let raw = render(f.file, f.bytes);
            let gz = gzip(&raw);
            let etag = format!("\"{}-{:x}\"", env!("CARGO_PKG_VERSION"), raw.len());
            map.insert(f.path, Asset { mime: f.mime, file: f.file, raw, gz, etag, immutable: f.immutable });
        }
        Self { map }
    }
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get(header::ACCEPT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(',').any(|p| p.trim().starts_with("gzip")))
        .unwrap_or(false)
}

pub async fn serve(State(state): State<Arc<AppState>>, uri: Uri, headers: HeaderMap) -> Response {
    let path = match uri.path() {
        "/index.html" => "/",
        p => p,
    };
    let Some(asset) = state.assets.map.get(path) else {
        return (StatusCode::NOT_FOUND, "404 Not Found").into_response();
    };

    // Development: serve live files from disk (AWANDRIVE_DEV_ASSETS=./public) without recompiling.
    if let Some(dir) = &state.cfg.dev_assets {
        if let Ok(bytes) = std::fs::read(dir.join(asset.file)) {
            return Response::builder()
                .header(header::CONTENT_TYPE, asset.mime)
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(render(asset.file, &bytes)))
                .unwrap();
        }
    }

    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(asset.etag.as_str()) {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, &asset.etag)
            .body(Body::empty())
            .unwrap();
    }
    let cache = if asset.immutable { "public, max-age=31536000, immutable" } else { "no-cache" };
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, asset.mime)
        .header(header::CACHE_CONTROL, cache)
        .header(header::ETAG, &asset.etag)
        .header(header::VARY, "Accept-Encoding");
    if accepts_gzip(&headers) {
        b = b.header(header::CONTENT_ENCODING, "gzip");
        b.body(Body::from(asset.gz.clone())).unwrap()
    } else {
        b.body(Body::from(asset.raw.clone())).unwrap()
    }
}
