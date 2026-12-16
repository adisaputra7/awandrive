#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# AwanDrive Automated VPS Installer (Ubuntu / Debian)
# Menyiapkan Node.js 20, user sistem, direktori /opt/awandrive, systemd & Nginx
# ==============================================================================

if [ "$(id -u)" -ne 0 ]; then
  echo "Harap jalankan installer ini sebagai root atau dengan sudo:"
  echo "  sudo bash deploy/install-vps.sh"
  exit 1
fi

APP_DIR="/opt/awandrive"
PORT="${PORT:-3000}"
DOMAIN="${1:-}"

echo "==> [1/6] Memeriksa paket sistem & Node.js..."
apt-get update -y
apt-get install -y curl ca-certificates gnupg openssl

if ! command -v node >/dev/null 2>&1; then
  echo "==> Menginstal Node.js 20 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

echo "==> [2/6] Menyiapkan user sistem 'awandrive'..."
if ! id -u awandrive >/dev/null 2>&1; then
  useradd --system --create-home --shell /usr/sbin/nologin awandrive
fi

echo "==> [3/6] Menyalin kode aplikasi ke ${APP_DIR}..."
mkdir -p "${APP_DIR}/data/uploads"
cp -r package.json src public deploy "${APP_DIR}/"

if [ ! -f "${APP_DIR}/.env" ]; then
  GENERATED_SECRET="$(openssl rand -hex 32)"
  cat > "${APP_DIR}/.env" <<EOF
PORT=${PORT}
HOST=127.0.0.1
DATA_DIR=${APP_DIR}/data
JWT_SECRET=${GENERATED_SECRET}
DEFAULT_QUOTA_MB=5120
MAX_UPLOAD_MB=1024
ALLOW_REGISTRATION=true
EOF
  echo "==> File .env baru telah dibuat dengan JWT_SECRET acak yang aman."
fi

chown -R awandrive:awandrive "${APP_DIR}"
chmod 600 "${APP_DIR}/.env"

echo "==> [4/6] Mengaktifkan service systemd awandrive..."
cp "${APP_DIR}/deploy/awandrive.service" /etc/systemd/system/awandrive.service
systemctl daemon-reload
systemctl enable awandrive
systemctl restart awandrive

if [ -n "${DOMAIN}" ]; then
  echo "==> [5/6] Mengonfigurasi Nginx Reverse Proxy untuk domain ${DOMAIN}..."
  apt-get install -y nginx
  sed "s/drive.contohdomain.com/${DOMAIN}/g; s/127.0.0.1:3000/127.0.0.1:${PORT}/g" \
    "${APP_DIR}/deploy/nginx.conf.example" > "/etc/nginx/sites-available/awandrive"
  ln -sf /etc/nginx/sites-available/awandrive /etc/nginx/sites-enabled/awandrive
  nginx -t && systemctl reload nginx
  echo "==> Tip SSL HTTPS gratis: jalankan 'sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx -d ${DOMAIN}'"
else
  echo "==> [5/6] Melewati konfigurasi domain Nginx (tidak ada argumen domain)."
  echo "    Jika ingin mengakses langsung tanpa Nginx, ubah HOST=0.0.0.0 pada ${APP_DIR}/.env lalu 'sudo systemctl restart awandrive'."
fi

echo "==> [6/6] Selesai! Status layanan AwanDrive:"
systemctl --no-pager --full status awandrive | head -n 12 || true
echo ""
echo "AwanDrive aktif di port ${PORT}!"
