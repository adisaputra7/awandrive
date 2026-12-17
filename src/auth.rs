//! Authentication: password hashing, cookie sessions, CSRF origin checks and login rate limiting.

use crate::config::CookieSecure;
use crate::db::{self, User, USER_COLS};
use crate::util::{now_ms, random_token, sha256_hex, ApiError, ApiResult};
use crate::AppState;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use axum::extract::FromRequestParts;
use axum::http::header::{AUTHORIZATION, COOKIE, HOST, ORIGIN};
use axum::http::request::Parts;
use axum::http::{HeaderMap, Method, StatusCode};
use rusqlite::{params, OptionalExtension};
use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const SESSION_COOKIE: &str = "awd_session";
pub const MIN_PASSWORD: usize = 8;
pub const MAX_PASSWORD: usize = 256;

// ---------------------------------------------------------------------------
// Password hashing (Argon2id, OWASP 2024 parameters: m=19 MiB, t=2, p=1)
// ---------------------------------------------------------------------------

fn argon2() -> Argon2<'static> {
    let params = Params::new(19 * 1024, 2, 1, None).expect("valid argon2 params");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
}

pub fn hash_password_blocking(password: &str) -> String {
    let salt = SaltString::generate(&mut rand::rngs::OsRng);
    argon2().hash_password(password.as_bytes(), &salt).expect("argon2 hashing").to_string()
}

/// Returns (valid, needs_rehash). Supports legacy v1 Node.js scrypt hashes ("salt:hex").
pub fn verify_password_blocking(password: &str, stored: &str) -> (bool, bool) {
    if stored.starts_with("$argon2") {
        let Ok(parsed) = PasswordHash::new(stored) else { return (false, false) };
        let ok = argon2().verify_password(password.as_bytes(), &parsed).is_ok();
        return (ok, false);
    }
    if let Some((salt, hex)) = stored.split_once(':') {
        let Ok(expected) = decode_hex(hex) else { return (false, false) };
        // Node.js crypto.scryptSync defaults: N=16384, r=8, p=1. The salt string is used as raw bytes.
        let Ok(params) = scrypt::Params::new(14, 8, 1, expected.len()) else { return (false, false) };
        let mut out = vec![0u8; expected.len()];
        if scrypt::scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut out).is_err() {
            return (false, false);
        }
        let ok: bool = subtle::ConstantTimeEq::ct_eq(out.as_slice(), expected.as_slice()).into();
        return (ok, ok);
    }
    (false, false)
}

fn decode_hex(s: &str) -> Result<Vec<u8>, ()> {
    if s.len() % 2 != 0 {
        return Err(());
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| ())).collect()
}

/// Hashes on the blocking pool, limited by a semaphore so concurrent logins can't exhaust RAM.
pub async fn hash_password(state: &AppState, password: String) -> ApiResult<String> {
    let _permit = state.hash_permits.acquire().await.map_err(|_| ApiError::internal())?;
    tokio::task::spawn_blocking(move || hash_password_blocking(&password)).await.map_err(|_| ApiError::internal())
}

pub async fn verify_password(state: &AppState, password: String, stored: String) -> ApiResult<(bool, bool)> {
    let _permit = state.hash_permits.acquire().await.map_err(|_| ApiError::internal())?;
    tokio::task::spawn_blocking(move || verify_password_blocking(&password, &stored))
        .await
        .map_err(|_| ApiError::internal())
}

pub fn validate_password(pw: &str) -> ApiResult<()> {
    let len = pw.chars().count();
    if len < MIN_PASSWORD {
        return Err(ApiError::bad_request(format!("Kata sandi minimal {MIN_PASSWORD} karakter.")));
    }
    if len > MAX_PASSWORD {
        return Err(ApiError::bad_request("Kata sandi terlalu panjang."));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

pub struct NewSession {
    pub token: String,
    pub max_age_secs: i64,
}

pub async fn create_session(state: &AppState, user_id: &str, user_agent: &str, ip: &str) -> ApiResult<NewSession> {
    let token = random_token(32);
    let hash = sha256_hex(&token);
    let now = now_ms();
    let max_age_secs = state.cfg.session_days * 86_400;
    let expires = now + max_age_secs * 1000;
    let (uid, ua, ip) = (user_id.to_string(), user_agent.chars().take(200).collect::<String>(), ip.to_string());
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO sessions (token_hash, user_id, created_at, last_seen, expires_at, user_agent, ip)
                 VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6)",
                params![hash, uid, now, expires, ua, ip],
            )?;
            Ok(())
        })
        .await?;
    Ok(NewSession { token, max_age_secs })
}

pub fn session_cookie(state: &AppState, headers: &HeaderMap, token: &str, max_age_secs: i64) -> String {
    let secure = match state.cfg.cookie_secure {
        CookieSecure::Always => true,
        CookieSecure::Never => false,
        CookieSecure::Auto => is_https(state, headers),
    };
    format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age_secs}{}",
        if secure { "; Secure" } else { "" }
    )
}

pub fn clear_cookie() -> String {
    format!("{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")
}

/// True when the request reached our trusted reverse proxy over HTTPS.
pub fn is_https(state: &AppState, headers: &HeaderMap) -> bool {
    state.cfg.trust_proxy
        && headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.split(',').next().unwrap_or("").trim().eq_ignore_ascii_case("https"))
            .unwrap_or(false)
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    for raw in headers.get_all(COOKIE) {
        let Ok(s) = raw.to_str() else { continue };
        for part in s.split(';') {
            let part = part.trim();
            if let Some(v) = part.strip_prefix(name).and_then(|r| r.strip_prefix('=')) {
                if !v.is_empty() {
                    return Some(v.to_string());
                }
            }
        }
    }
    None
}

/// Authenticated user extracted from a session cookie or `Authorization: Bearer` token.
pub struct CurrentUser {
    pub user: User,
    pub session_hash: String,
}

impl FromRequestParts<Arc<AppState>> for CurrentUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &Arc<AppState>) -> Result<Self, Self::Rejection> {
        let bearer = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(|v| v.trim().to_string());
        let (token, via_cookie) = match bearer {
            Some(t) if !t.is_empty() => (t, false),
            _ => match cookie_value(&parts.headers, SESSION_COOKIE) {
                Some(t) => (t, true),
                None => return Err(ApiError::unauthorized()),
            },
        };
        // Cookies are sent automatically by browsers, so state-changing requests must come from our own origin.
        if via_cookie && !is_safe_method(&parts.method) && !origin_allowed(state, &parts.headers) {
            return Err(ApiError::forbidden("Permintaan lintas situs ditolak."));
        }
        let hash = sha256_hex(&token);
        let now = now_ms();
        let refresh_after = 12 * 3600 * 1000;
        let session_ms = state.cfg.session_days * 86_400 * 1000;
        let h = hash.clone();
        let user = state
            .db
            .call(move |c| {
                let row: Option<(String, i64)> = c
                    .query_row(
                        "SELECT user_id, last_seen FROM sessions WHERE token_hash = ?1 AND expires_at > ?2",
                        params![h, now],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((uid, last_seen)) = row else { return Ok(None) };
                if now - last_seen > refresh_after {
                    c.execute(
                        "UPDATE sessions SET last_seen = ?2, expires_at = ?3 WHERE token_hash = ?1",
                        params![h, now, now + session_ms],
                    )?;
                }
                Ok(c.query_row(&format!("SELECT {USER_COLS} FROM users WHERE id = ?1"), [uid], db::user_from_row)
                    .optional()?)
            })
            .await?;
        match user {
            Some(u) if !u.disabled => Ok(CurrentUser { user: u, session_hash: hash }),
            _ => Err(ApiError::unauthorized()),
        }
    }
}

pub struct AdminUser(pub CurrentUser);

impl FromRequestParts<Arc<AppState>> for AdminUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &Arc<AppState>) -> Result<Self, Self::Rejection> {
        let cu = CurrentUser::from_request_parts(parts, state).await?;
        if !cu.user.is_admin() {
            return Err(ApiError::forbidden("Hanya admin yang dapat mengakses fitur ini."));
        }
        Ok(AdminUser(cu))
    }
}

fn is_safe_method(m: &Method) -> bool {
    matches!(*m, Method::GET | Method::HEAD | Method::OPTIONS)
}

/// CSRF defence: reject requests whose Origin doesn't match the Host they were sent to.
pub fn origin_allowed(state: &AppState, headers: &HeaderMap) -> bool {
    if let Some(site) = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
        if site == "cross-site" || site == "same-site" {
            return false;
        }
    }
    let Some(origin) = headers.get(ORIGIN).and_then(|v| v.to_str().ok()) else {
        return true; // Non-browser clients; browsers always send Origin on unsafe requests.
    };
    let authority = origin.split("://").nth(1).unwrap_or("");
    if authority.is_empty() {
        return false;
    }
    let mut hosts: Vec<&str> = Vec::new();
    if let Some(h) = headers.get(HOST).and_then(|v| v.to_str().ok()) {
        hosts.push(h);
    }
    if state.cfg.trust_proxy {
        if let Some(h) = headers.get("x-forwarded-host").and_then(|v| v.to_str().ok()) {
            hosts.push(h.split(',').next().unwrap_or("").trim());
        }
    }
    hosts.iter().any(|h| h.eq_ignore_ascii_case(authority))
}

/// Parses an address as written by proxies: "1.2.3.4", "1.2.3.4:5678", "::1" or "[::1]:5678".
fn parse_ip(raw: &str) -> Option<IpAddr> {
    let raw = raw.trim();
    raw.parse::<IpAddr>()
        .ok()
        .or_else(|| raw.parse::<std::net::SocketAddr>().ok().map(|s| s.ip()))
        .map(|ip| ip.to_canonical())
}

/// Resolves the real client address.
///
/// Every proxy appends the address it received the request from to `X-Forwarded-For`, so with
/// `hops` trusted proxies in front of us the client is the `hops`-th entry **from the right**.
/// Everything further left was supplied by the client and can be forged, and so can `X-Real-IP`
/// when the proxy (e.g. Caddy) passes client headers through untouched. Taking the left-most entry
/// or preferring `X-Real-IP` would let an attacker bypass the login rate limiter.
pub fn client_ip(state: &AppState, headers: &HeaderMap, peer: IpAddr) -> String {
    if state.cfg.trust_proxy {
        let xff: Vec<&str> = headers.get_all("x-forwarded-for").iter().filter_map(|v| v.to_str().ok()).collect();
        if let Some(ip) = forwarded_client(&xff, state.cfg.proxy_hops) {
            return ip.to_string();
        }
        if let Some(ip) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()).and_then(parse_ip) {
            return ip.to_string();
        }
    }
    peer.to_canonical().to_string()
}

/// Picks the client from `X-Forwarded-For` header values: the `hops`-th entry from the right, or the
/// left-most one when the chain is shorter than configured (the request skipped an outer proxy, so
/// the inner proxy recorded the real peer). Counts first and then walks again, so a client stuffing
/// thousands of entries into the header costs no allocation.
fn forwarded_client(values: &[&str], hops: usize) -> Option<IpAddr> {
    let entries = || values.iter().flat_map(|v| v.split(',')).map(str::trim).filter(|s| !s.is_empty());
    let idx = entries().count().checked_sub(1)?.saturating_sub(hops.max(1) - 1);
    entries().nth(idx).and_then(parse_ip)
}

/// Rate-limit key for an address. IPv6 clients usually control a whole /64, so we limit per /64
/// instead of per address; otherwise rotating addresses would defeat the limiter.
pub fn ip_rate_key(ip: &str) -> String {
    match ip.parse::<IpAddr>() {
        Ok(IpAddr::V6(v6)) => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
        _ => ip.to_string(),
    }
}

// ---------------------------------------------------------------------------
// Login rate limiting (in-memory sliding window)
// ---------------------------------------------------------------------------

/// Hard cap on tracked keys. Each key keeps at most `MAX_HITS_PER_KEY` timestamps, so the limiter
/// can never use more than a few MB, even when flooded with random emails or addresses.
const MAX_KEYS: usize = 20_000;
const MAX_HITS_PER_KEY: usize = 64;

pub struct RateLimiter {
    window: Duration,
    hits: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl RateLimiter {
    pub fn new(window: Duration) -> Self {
        Self { window, hits: Mutex::new(HashMap::new()) }
    }

    /// Returns Some(seconds_to_wait) if the key exceeded `max` failures in the window.
    /// Read-only for unknown keys: checking never allocates.
    pub fn check(&self, key: &str, max: usize) -> Option<u64> {
        let mut map = self.hits.lock().unwrap_or_else(|p| p.into_inner());
        let now = Instant::now();
        let list = map.get_mut(key)?;
        while list.front().is_some_and(|t| now.duration_since(*t) >= self.window) {
            list.pop_front();
        }
        if list.is_empty() {
            map.remove(key);
            return None;
        }
        if list.len() >= max {
            let wait = self.window.saturating_sub(now.duration_since(list[0]));
            return Some(wait.as_secs().max(1));
        }
        None
    }

    pub fn record_failure(&self, key: &str) {
        let mut map = self.hits.lock().unwrap_or_else(|p| p.into_inner());
        let now = Instant::now();
        if map.len() >= MAX_KEYS && !map.contains_key(key) {
            let window = self.window;
            map.retain(|_, v| v.back().is_some_and(|t| now.duration_since(*t) < window));
            if map.len() >= MAX_KEYS {
                // Under a flood: forget an arbitrary tenth of the keys (amortised O(1) per insert).
                let drop: Vec<String> = map.keys().take(MAX_KEYS / 10).cloned().collect();
                for k in drop {
                    map.remove(&k);
                }
            }
        }
        let list = map.entry(key.to_string()).or_default();
        if list.len() >= MAX_HITS_PER_KEY {
            list.pop_front();
        }
        list.push_back(now);
    }

    pub fn clear(&self, key: &str) {
        self.hits.lock().unwrap_or_else(|p| p.into_inner()).remove(key);
    }

    pub fn prune(&self) {
        let mut map = self.hits.lock().unwrap_or_else(|p| p.into_inner());
        let now = Instant::now();
        map.retain(|_, v| {
            while v.front().is_some_and(|t| now.duration_since(*t) >= self.window) {
                v.pop_front();
            }
            !v.is_empty()
        });
        map.shrink_to_fit();
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.hits.lock().unwrap().len()
    }
}

pub fn too_many(wait: u64) -> ApiError {
    let mins = wait.div_ceil(60);
    let mut e = ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        format!("Terlalu banyak percobaan masuk. Coba lagi dalam {mins} menit."),
    );
    e.retry_after = Some(wait);
    e
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_ip_formats() {
        let ip = |s: &str| parse_ip(s).map(|i| i.to_string());
        assert_eq!(ip(" 203.0.113.9 "), Some("203.0.113.9".into()));
        assert_eq!(ip("203.0.113.9:5123"), Some("203.0.113.9".into()));
        assert_eq!(ip("[2001:db8::1]:443"), Some("2001:db8::1".into()));
        assert_eq!(ip("2001:db8::1"), Some("2001:db8::1".into()));
        // IPv4-mapped IPv6 is the same client as plain IPv4
        assert_eq!(ip("::ffff:198.51.100.7"), Some("198.51.100.7".into()));
        assert_eq!(ip("unknown"), None);
        assert_eq!(ip(""), None);
        assert_eq!(ip_rate_key("198.51.100.7"), "198.51.100.7");
    }

    #[test]
    fn forwarded_for_trusts_only_our_proxies() {
        let pick = |vals: &[&str], hops| forwarded_client(vals, hops).map(|i| i.to_string());
        // one proxy: the right-most entry, whatever the client wrote to the left of it
        assert_eq!(pick(&["6.6.6.6, 203.0.113.9"], 1), Some("203.0.113.9".into()));
        // header repeated: entries of all copies count, in order
        assert_eq!(pick(&["6.6.6.6", "203.0.113.9"], 1), Some("203.0.113.9".into()));
        // Cloudflare -> Nginx: the client is the second entry from the right
        assert_eq!(pick(&["6.6.6.6, 203.0.113.9, 172.70.1.1"], 2), Some("203.0.113.9".into()));
        // chain shorter than configured: the left-most entry is what the inner proxy saw
        assert_eq!(pick(&["203.0.113.9"], 2), Some("203.0.113.9".into()));
        assert_eq!(pick(&["", " , "], 1), None);
    }

    #[test]
    fn argon2_roundtrip() {
        let h = hash_password_blocking("rahasia-aman-123");
        assert!(h.starts_with("$argon2id$"));
        assert_eq!(verify_password_blocking("rahasia-aman-123", &h), (true, false));
        assert_eq!(verify_password_blocking("salah", &h), (false, false));
    }

    #[test]
    fn legacy_node_scrypt_hash_is_accepted() {
        // Generated with Node.js: salt='00112233445566778899aabbccddeeff', crypto.scryptSync('passwordAman123', salt, 64)
        let salt = "00112233445566778899aabbccddeeff";
        let params = scrypt::Params::new(14, 8, 1, 64).unwrap();
        let mut out = vec![0u8; 64];
        scrypt::scrypt(b"passwordAman123", salt.as_bytes(), &params, &mut out).unwrap();
        let hex: String = out.iter().map(|b| format!("{:02x}", b)).collect();
        let stored = format!("{salt}:{hex}");
        assert_eq!(verify_password_blocking("passwordAman123", &stored), (true, true));
        assert_eq!(verify_password_blocking("nope", &stored), (false, false));
    }

    #[test]
    fn limiter_blocks_after_max() {
        let rl = RateLimiter::new(Duration::from_secs(60));
        for _ in 0..3 {
            assert!(rl.check("k", 3).is_none());
            rl.record_failure("k");
        }
        assert!(rl.check("k", 3).is_some());
        rl.clear("k");
        assert!(rl.check("k", 3).is_none());
    }

    #[test]
    fn limiter_memory_is_bounded() {
        let rl = RateLimiter::new(Duration::from_secs(60));
        assert!(rl.check("never-seen", 1).is_none());
        assert_eq!(rl.len(), 0, "check must not allocate entries");
        for i in 0..(MAX_KEYS + 500) {
            rl.record_failure(&format!("email:{i}@x.id"));
        }
        assert!(rl.len() <= MAX_KEYS);
        for _ in 0..(MAX_HITS_PER_KEY * 2) {
            rl.record_failure("hot");
        }
        assert_eq!(rl.hits.lock().unwrap()["hot"].len(), MAX_HITS_PER_KEY);
    }

    #[test]
    fn ipv6_is_limited_per_64() {
        assert_eq!(ip_rate_key("2001:db8:1:2:aaaa::1"), ip_rate_key("2001:db8:1:2:bbbb::9"));
        assert_ne!(ip_rate_key("2001:db8:1:2::1"), ip_rate_key("2001:db8:1:3::1"));
        assert_eq!(ip_rate_key("203.0.113.7"), "203.0.113.7");
        assert_eq!(parse_ip("[::ffff:1.2.3.4]:80").unwrap().to_string(), "1.2.3.4");
        assert_eq!(parse_ip("10.0.0.1:443").unwrap().to_string(), "10.0.0.1");
        assert!(parse_ip("bukan-ip").is_none());
    }
}
