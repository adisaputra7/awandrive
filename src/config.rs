//! Configuration from environment variables and an optional `.env` file.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum CookieSecure {
    Auto,
    Always,
    Never,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub host: String,
    pub data_dir: PathBuf,
    pub uploads_dir: PathBuf,
    pub db_path: PathBuf,
    pub default_quota_bytes: i64,
    pub max_upload_bytes: u64,
    pub max_upload_mb: u64,
    pub allow_registration: bool,
    pub trust_proxy: bool,
    /// Number of reverse proxies in front of us (`TRUST_PROXY=true` means 1). The client address is
    /// the N-th `X-Forwarded-For` entry counted from the right; everything left of it is forgeable.
    pub proxy_hops: usize,
    pub cookie_secure: CookieSecure,
    pub trash_retention_days: i64,
    pub session_days: i64,
    pub dev_assets: Option<PathBuf>,
}

/// Upper bound for any quota, in MB (1 PiB). Keeps `mb * 1024 * 1024` far away from i64 overflow.
pub const MAX_QUOTA_MB: i64 = 1 << 30;

fn parse_dotenv(path: &Path) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(raw) = std::fs::read_to_string(path) else { return out };
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(eq) = line.find('=') else { continue };
        let key = line[..eq].trim().to_string();
        let mut val = line[eq + 1..].trim().to_string();
        if val.len() >= 2
            && ((val.starts_with('"') && val.ends_with('"')) || (val.starts_with('\'') && val.ends_with('\'')))
        {
            val = val[1..val.len() - 1].to_string();
        }
        out.insert(key, val);
    }
    out
}

fn truthy(v: &str) -> bool {
    !matches!(v.trim().to_ascii_lowercase().as_str(), "false" | "0" | "no" | "off" | "")
}

impl Config {
    pub fn load() -> Result<Self, String> {
        let file_env = parse_dotenv(Path::new(".env"));
        let get = |key: &str, default: &str| -> String {
            match std::env::var(key) {
                Ok(v) if !v.is_empty() => v,
                _ => file_env.get(key).filter(|v| !v.is_empty()).cloned().unwrap_or_else(|| default.to_string()),
            }
        };

        let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
        let data_dir_raw = PathBuf::from(get("DATA_DIR", "./data"));
        let data_dir = if data_dir_raw.is_absolute() { data_dir_raw } else { cwd.join(data_dir_raw) };
        let uploads_dir = data_dir.join("uploads");
        std::fs::create_dir_all(&uploads_dir)
            .map_err(|e| format!("Tidak dapat membuat folder data {}: {e}", uploads_dir.display()))?;

        // Clamp numeric settings so absurd values can never overflow the byte arithmetic below.
        let quota_mb: i64 = get("DEFAULT_QUOTA_MB", "5120").parse().unwrap_or(5120).clamp(10, MAX_QUOTA_MB);
        let max_upload_mb: u64 = get("MAX_UPLOAD_MB", "1024").parse().unwrap_or(1024).clamp(1, 1024 * 1024);
        let cookie_secure = match get("COOKIE_SECURE", "auto").to_ascii_lowercase().as_str() {
            "true" | "1" | "always" => CookieSecure::Always,
            "false" | "0" | "never" => CookieSecure::Never,
            _ => CookieSecure::Auto,
        };
        let dev_assets = std::env::var("AWANDRIVE_DEV_ASSETS").ok().filter(|s| !s.is_empty()).map(PathBuf::from);

        // TRUST_PROXY=true/false, or the number of proxies in the chain (e.g. 2 for Cloudflare → Nginx).
        let trust_raw = get("TRUST_PROXY", "false");
        let proxy_hops = match trust_raw.trim().parse::<usize>() {
            Ok(n) => n.min(10),
            Err(_) => usize::from(truthy(&trust_raw)),
        };

        Ok(Self {
            port: get("PORT", "3000").parse().unwrap_or(3000),
            host: get("HOST", "0.0.0.0"),
            db_path: data_dir.join("awandrive.db"),
            data_dir,
            uploads_dir,
            default_quota_bytes: quota_mb * 1024 * 1024,
            max_upload_bytes: max_upload_mb * 1024 * 1024,
            max_upload_mb,
            allow_registration: truthy(&get("ALLOW_REGISTRATION", "true")),
            trust_proxy: proxy_hops > 0,
            proxy_hops,
            cookie_secure,
            trash_retention_days: get("TRASH_RETENTION_DAYS", "30").parse().unwrap_or(30).clamp(0, 36_500),
            session_days: get("SESSION_DAYS", "30").parse().unwrap_or(30).clamp(1, 365),
            dev_assets,
        })
    }
}
