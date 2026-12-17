#!/usr/bin/env bash
# =============================================================================
# AwanDrive — installer & updater untuk server Linux (Ubuntu/Debian/Fedora/dll.)
#
#   curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash
#   curl -fsSL .../install.sh | sudo bash -s -- drive.domainanda.com           # + HTTPS otomatis (Caddy)
#   curl -fsSL .../install.sh | sudo bash -s -- drive.domainanda.com --nginx   # pakai Nginx
#
# Opsi:
#   <domain>          Domain yang sudah diarahkan (A record) ke IP server ini.
#   --nginx           Gunakan Nginx sebagai reverse proxy (default: Caddy, HTTPS otomatis).
#   --version vX.Y.Z  Pasang versi tertentu (default: rilis terbaru).
#   --port N          Port internal AwanDrive (default: 3000).
#   --from-source     Kompilasi dari kode sumber (butuh Rust/cargo) alih-alih mengunduh biner.
#
# Menjalankan ulang skrip ini = memperbarui AwanDrive ke versi terbaru. Data tidak tersentuh.
# =============================================================================
set -euo pipefail

REPO="adisaputra7/awandrive"
APP_DIR="/opt/awandrive"
DATA_DIR="${APP_DIR}/data"
SERVICE="awandrive"
DOMAIN=""
PROXY="caddy"
VERSION="latest"
PORT="3000"
FROM_SOURCE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --nginx) PROXY="nginx" ;;
    --version) VERSION="$2"; shift ;;
    --port) PORT="$2"; shift ;;
    --from-source) FROM_SOURCE=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    -*) echo "Opsi tidak dikenal: $1" >&2; exit 1 ;;
    *) DOMAIN="$1" ;;
  esac
  shift
done

c_info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
c_ok()   { printf '\033[1;32m✔\033[0m %s\n' "$*"; }
c_err()  { printf '\033[1;31m✖\033[0m %s\n' "$*" >&2; }

if [ "$(id -u)" -ne 0 ]; then
  c_err "Jalankan sebagai root, contoh: curl -fsSL ... | sudo bash"
  exit 1
fi
if ! command -v systemctl >/dev/null 2>&1; then
  c_err "Installer ini membutuhkan systemd. Untuk sistem lain gunakan Docker (lihat docs/INSTALL-SERVER.md)."
  exit 1
fi

pkg_install() {
  if command -v apt-get >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get install -y "$@" >/dev/null
  elif command -v dnf >/dev/null 2>&1; then dnf install -y "$@" >/dev/null
  elif command -v yum >/dev/null 2>&1; then yum install -y "$@" >/dev/null
  elif command -v pacman >/dev/null 2>&1; then pacman -Sy --noconfirm "$@" >/dev/null
  else c_err "Tidak dapat memasang paket: $*"; exit 1; fi
}

command -v curl >/dev/null 2>&1 || { command -v apt-get >/dev/null 2>&1 && apt-get update -y >/dev/null; pkg_install curl ca-certificates; }
command -v tar >/dev/null 2>&1 || pkg_install tar

# ----------------------------------------------------------------- 1. binary
case "$(uname -m)" in
  x86_64|amd64) TARGET="x86_64-unknown-linux-musl" ;;
  aarch64|arm64) TARGET="aarch64-unknown-linux-musl" ;;
  *) TARGET=""; FROM_SOURCE=1 ;;
esac

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$APP_DIR" "$DATA_DIR"

if [ "$FROM_SOURCE" -eq 0 ]; then
  if [ "$VERSION" = "latest" ]; then BASE_URL="https://github.com/${REPO}/releases/latest/download"
  else BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"; fi
  ASSET="awandrive-${TARGET}.tar.gz"
  c_info "[1/5] Mengunduh ${ASSET} (${VERSION})..."
  if curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP}/${ASSET}"; then
    if curl -fsSL "${BASE_URL}/awandrive-${TARGET}.sha256" -o "${TMP}/sum" 2>/dev/null && command -v sha256sum >/dev/null 2>&1; then
      EXPECTED="$(awk '{print $1}' "${TMP}/sum")"
      ACTUAL="$(sha256sum "${TMP}/${ASSET}" | awk '{print $1}')"
      [ "$EXPECTED" = "$ACTUAL" ] || { c_err "Checksum tidak cocok! Instalasi dibatalkan."; exit 1; }
      c_ok "Checksum SHA-256 terverifikasi"
    fi
    tar -xzf "${TMP}/${ASSET}" -C "$TMP"
    install -m 0755 "${TMP}/awandrive" "${TMP}/awandrive.new"
  else
    c_info "Biner rilis tidak tersedia, beralih ke kompilasi dari kode sumber."
    FROM_SOURCE=1
  fi
fi

if [ "$FROM_SOURCE" -eq 1 ]; then
  c_info "[1/5] Mengompilasi dari kode sumber (beberapa menit, butuh RAM ±1 GB)..."
  if ! command -v cargo >/dev/null 2>&1; then
    command -v gcc >/dev/null 2>&1 || pkg_install gcc
    curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal >/dev/null
    # shellcheck disable=SC1091
    . "$HOME/.cargo/env"
  fi
  command -v git >/dev/null 2>&1 || pkg_install git
  if [ -f "./Cargo.toml" ] && grep -q 'name = "awandrive"' ./Cargo.toml; then SRC="$(pwd)"
  else git clone --depth 1 "https://github.com/${REPO}.git" "${TMP}/src" >/dev/null 2>&1; SRC="${TMP}/src"; fi
  (cd "$SRC" && cargo build --release --locked)
  install -m 0755 "${SRC}/target/release/awandrive" "${TMP}/awandrive.new"
fi

# ----------------------------------------------------------------- 2. user & files
c_info "[2/5] Menyiapkan user sistem & folder ${APP_DIR}..."
if ! id -u awandrive >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin awandrive 2>/dev/null \
    || useradd -r -d "$APP_DIR" -s /sbin/nologin awandrive
fi
WAS_ACTIVE=0
systemctl is-active --quiet "$SERVICE" 2>/dev/null && WAS_ACTIVE=1
mv -f "${TMP}/awandrive.new" "${APP_DIR}/awandrive"
chown root:root "${APP_DIR}/awandrive"

# Migrate old v1 (Node.js) installs: data stays in /opt/awandrive/data and is imported automatically.
rm -rf "${APP_DIR}/src" "${APP_DIR}/public" "${APP_DIR}/package.json" 2>/dev/null || true

if [ ! -f "${APP_DIR}/.env" ]; then
  BIND="0.0.0.0"; TRUST="false"
  [ -n "$DOMAIN" ] && { BIND="127.0.0.1"; TRUST="true"; }
  cat > "${APP_DIR}/.env" <<EOF
PORT=${PORT}
HOST=${BIND}
DATA_DIR=${DATA_DIR}
DEFAULT_QUOTA_MB=5120
MAX_UPLOAD_MB=1024
ALLOW_REGISTRATION=true
TRUST_PROXY=${TRUST}
COOKIE_SECURE=auto
TRASH_RETENTION_DAYS=30
EOF
  c_ok "File konfigurasi dibuat: ${APP_DIR}/.env"
else
  # v1 configs: drop the obsolete JWT_SECRET line, keep everything else.
  sed -i '/^JWT_SECRET=/d' "${APP_DIR}/.env"
  if [ -n "$DOMAIN" ] && ! grep -q '^TRUST_PROXY=' "${APP_DIR}/.env"; then echo "TRUST_PROXY=true" >> "${APP_DIR}/.env"; fi
fi
chown -R awandrive:awandrive "$DATA_DIR"
chown root:awandrive "${APP_DIR}/.env"
chmod 640 "${APP_DIR}/.env"
chmod 750 "$DATA_DIR"

# ----------------------------------------------------------------- 3. systemd
c_info "[3/5] Memasang layanan systemd..."
cat > /etc/systemd/system/${SERVICE}.service <<EOF
[Unit]
Description=AwanDrive self-hosted cloud drive
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=awandrive
Group=awandrive
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=${APP_DIR}/awandrive
Restart=on-failure
RestartSec=3
# Tiap koneksi & file yang sedang diunduh memakai 1 file descriptor (maks. 1024 koneksi)
LimitNOFILE=65536
# Hanya berpengaruh pada biner glibc (build dari source); mencegah memori membengkak per thread
Environment=MALLOC_ARENA_MAX=2
TimeoutStopSec=20

# --- hardening ---
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=${DATA_DIR}
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
ProtectClock=true
ProtectHostname=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=true
RestrictRealtime=true
RestrictSUIDSGID=true
LockPersonality=true
MemoryDenyWriteExecute=true
SystemCallArchitectures=native
SystemCallFilter=@system-service
CapabilityBoundingSet=
AmbientCapabilities=
UMask=0027

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1
systemctl restart "$SERVICE"

# ----------------------------------------------------------------- 4. reverse proxy
if [ -n "$DOMAIN" ]; then
  if [ "$PROXY" = "caddy" ]; then
    c_info "[4/5] Memasang Caddy (HTTPS otomatis) untuk ${DOMAIN}..."
    if ! command -v caddy >/dev/null 2>&1; then
      if command -v apt-get >/dev/null 2>&1; then
        apt-get install -y debian-keyring debian-archive-keyring apt-transport-https gnupg >/dev/null
        curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
        curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
        apt-get update -y >/dev/null && apt-get install -y caddy >/dev/null
      elif command -v dnf >/dev/null 2>&1; then
        dnf install -y 'dnf-command(copr)' >/dev/null && dnf copr enable -y @caddy/caddy >/dev/null && dnf install -y caddy >/dev/null
      else
        c_err "Pasang Caddy secara manual: https://caddyserver.com/docs/install"; exit 1
      fi
    fi
    cat > /etc/caddy/Caddyfile <<EOF
${DOMAIN} {
	encode zstd gzip
	request_body {
		max_size 2GB
	}
	reverse_proxy 127.0.0.1:${PORT}
}
EOF
    systemctl enable caddy >/dev/null 2>&1
    systemctl reload caddy 2>/dev/null || systemctl restart caddy
  else
    c_info "[4/5] Mengonfigurasi Nginx untuk ${DOMAIN}..."
    command -v nginx >/dev/null 2>&1 || pkg_install nginx
    mkdir -p /etc/nginx/sites-available /etc/nginx/sites-enabled
    cat > /etc/nginx/sites-available/awandrive <<EOF
server {
    listen 80;
    server_name ${DOMAIN};
    client_max_body_size 2G;
    proxy_request_buffering off;
    proxy_buffering off;

    location / {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
EOF
    ln -sf /etc/nginx/sites-available/awandrive /etc/nginx/sites-enabled/awandrive
    nginx -t >/dev/null && systemctl reload nginx
    c_info "Aktifkan HTTPS: sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx -d ${DOMAIN}"
  fi
else
  c_info "[4/5] Tanpa domain — reverse proxy dilewati."
fi

# ----------------------------------------------------------------- 5. done
c_info "[5/5] Memeriksa layanan..."
for _ in $(seq 1 30); do
  curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 && break
  sleep 0.5
done
if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  VER="$("${APP_DIR}/awandrive" --version 2>/dev/null || echo awandrive)"
  c_ok "${VER} berjalan. $( [ "$WAS_ACTIVE" -eq 1 ] && echo '(diperbarui)')"
  echo
  if [ -n "$DOMAIN" ]; then
    echo "   Buka: https://${DOMAIN}"
  else
    IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
    echo "   Buka: http://${IP:-IP-SERVER}:${PORT}"
  fi
  echo "   Akun pertama yang mendaftar otomatis menjadi admin."
  echo "   Konfigurasi : ${APP_DIR}/.env"
  echo "   Data        : ${DATA_DIR}"
  echo "   Log         : journalctl -u ${SERVICE} -f"
else
  c_err "Layanan belum merespons. Periksa: journalctl -u ${SERVICE} -n 50"
  exit 1
fi
