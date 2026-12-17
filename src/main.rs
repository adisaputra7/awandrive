//! AwanDrive — lightweight, secure, self-hosted cloud drive in a single binary.

mod api;
mod assets;
mod auth;
mod config;
mod db;
mod files;
mod mime;
mod share;
mod util;

use axum::extract::{DefaultBodyLimit, Request};
use axum::http::{header, HeaderValue};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{delete, get, post, put};
use axum::Router;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

pub struct AppState {
    pub cfg: config::Config,
    pub db: db::Db,
    pub limiter: auth::RateLimiter,
    pub hash_permits: Semaphore,
    pub dummy_hash: std::sync::OnceLock<String>,
    pub assets: assets::Assets,
}

const APP_CSP: &str =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; \
media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; \
frame-ancestors 'none'; manifest-src 'self'";

async fn security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    if !h.contains_key("content-security-policy") {
        h.insert("content-security-policy", HeaderValue::from_static(APP_CSP));
    }
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.entry("x-frame-options").or_insert(HeaderValue::from_static("DENY"));
    h.entry("referrer-policy").or_insert(HeaderValue::from_static("same-origin"));
    h.insert("cross-origin-opener-policy", HeaderValue::from_static("same-origin"));
    h.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(), microphone=(), geolocation=(), interest-cohort=()"),
    );
    h.insert("x-robots-tag", HeaderValue::from_static("noindex, nofollow"));
    h.remove(header::SERVER);
    res
}

fn router(state: Arc<AppState>) -> Router {
    let api = Router::new()
        .route("/health", get(api::health))
        .route("/auth/register", post(api::register))
        .route("/auth/login", post(api::login))
        .route("/auth/logout", post(api::logout))
        .route("/auth/logout-others", post(api::logout_others))
        .route("/auth/me", get(api::me).patch(api::update_me))
        .route("/auth/password", post(api::change_password))
        .route("/items", get(api::list_items))
        .route("/items/bulk", post(api::bulk))
        .route("/items/{id}", axum::routing::patch(api::patch_item).delete(api::delete_item))
        .route("/folders", post(api::create_folder))
        .route("/docs", post(files::create_doc))
        .route("/search", get(api::search))
        .route("/trash", delete(api::empty_trash))
        .route("/files/upload", post(files::upload).layer(DefaultBodyLimit::disable()))
        .route(
            "/files/{id}/content",
            get(files::get_content).merge(put(files::put_content).layer(DefaultBodyLimit::max(4 * 1024 * 1024))),
        )
        .route("/admin/users", get(api::admin_list_users).post(api::admin_create_user))
        .route("/admin/users/{id}", axum::routing::patch(api::admin_patch_user).delete(api::admin_delete_user))
        .fallback(|| async { util::ApiError::not_found("Endpoint API tidak ditemukan.") });

    Router::new()
        .nest("/api", api)
        .route("/s/{token}", get(share::share_page))
        .route("/s/{token}/raw", get(share::share_raw))
        .route("/s/{token}/download", get(share::share_download))
        .route("/s/{token}/f/{child}", get(share::share_child))
        .fallback(get(assets::serve))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .layer(middleware::from_fn(security_headers))
        .with_state(state)
}

async fn maintenance(state: Arc<AppState>) {
    let mut tick = tokio::time::interval(Duration::from_secs(3600));
    loop {
        tick.tick().await;
        state.limiter.prune();
        let retention = state.cfg.trash_retention_days;
        let res = state
            .db
            .call(move |c| {
                let now = util::now_ms();
                c.execute("DELETE FROM sessions WHERE expires_at < ?1", [now])?;
                if retention == 0 {
                    return Ok(Vec::new());
                }
                let cutoff = now - retention * 86_400_000;
                let mut stmt = c.prepare("SELECT owner_id, id FROM items WHERE trashed = 1 AND trashed_at < ?1")?;
                let rows: Vec<(String, String)> =
                    stmt.query_map([cutoff], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
                drop(stmt);
                let mut files = Vec::new();
                for (owner, id) in rows {
                    let (_, f) = db::delete_items(c, &owner, &[id])?;
                    files.extend(f);
                }
                Ok(files)
            })
            .await;
        if let Ok(files) = res {
            for f in files {
                let _ = tokio::fs::remove_file(files::disk_path(&state, &f)).await;
            }
        }
        // Remove abandoned temporary upload files older than one day.
        if let Ok(mut rd) = tokio::fs::read_dir(&state.cfg.uploads_dir).await {
            while let Ok(Some(entry)) = rd.next_entry().await {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.starts_with(".tmp-") {
                    continue;
                }
                let old = entry
                    .metadata()
                    .await
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(86_400));
                if old {
                    let _ = tokio::fs::remove_file(entry.path()).await;
                }
            }
        }
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { _ = ctrl_c => {}, _ = term => {} }
    eprintln!("[awandrive] mematikan server...");
}

fn main() {
    if std::env::args().any(|a| a == "--version" || a == "-V") {
        println!("awandrive {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let cfg = match config::Config::load() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[awandrive] konfigurasi gagal: {e}");
            std::process::exit(1);
        }
    };
    let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).clamp(1, 4);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers)
        .max_blocking_threads(16)
        .thread_stack_size(1024 * 1024)
        .enable_all()
        .build()
        .expect("tokio runtime");
    rt.block_on(run(cfg));
}

async fn run(cfg: config::Config) {
    let database = match db::Db::open(&cfg.db_path) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("[awandrive] gagal membuka database {}: {e}", cfg.db_path.display());
            std::process::exit(1);
        }
    };
    let (data_dir, uploads) = (cfg.data_dir.clone(), cfg.uploads_dir.clone());
    match database
        .call(move |c| {
            db::import_legacy_json(c, &data_dir, &uploads).map_err(|e| {
                eprintln!("[awandrive] impor db.json v1 gagal: {e}");
                util::ApiError::internal()
            })
        })
        .await
    {
        Ok(n) if n > 0 => eprintln!("[awandrive] {n} item dari db.json (v1) berhasil diimpor ke SQLite."),
        _ => {}
    }

    let state = Arc::new(AppState {
        dummy_hash: std::sync::OnceLock::new(),
        limiter: auth::RateLimiter::new(Duration::from_secs(15 * 60)),
        hash_permits: Semaphore::new(2),
        assets: assets::Assets::load(),
        db: database,
        cfg,
    });
    tokio::spawn(maintenance(state.clone()));

    let addr = format!("{}:{}", state.cfg.host, state.cfg.port);
    let listener = match tokio::net::TcpListener::bind(&addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[awandrive] tidak dapat membuka {addr}: {e}");
            std::process::exit(1);
        }
    };
    let shown_host = if state.cfg.host == "0.0.0.0" { "localhost" } else { &state.cfg.host };
    eprintln!("====================================================");
    eprintln!(" AwanDrive {} aktif", env!("CARGO_PKG_VERSION"));
    eprintln!(" Buka      : http://{}:{}", shown_host, state.cfg.port);
    eprintln!(" Data      : {}", state.cfg.data_dir.display());
    eprintln!("====================================================");

    let app = router(state);
    if let Err(e) = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown_signal())
        .await
    {
        eprintln!("[awandrive] server error: {e}");
    }
}
