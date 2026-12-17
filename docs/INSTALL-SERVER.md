# Panduan Instalasi di Server / VPS Sendiri

Panduan ini untuk memasang **AwanDrive 2** di server Anda sendiri — VPS (DigitalOcean, Vultr, Linode, Contabo, Biznet Gio, IDCloudHost, Niagahoster, dll.), server fisik di kantor, *home server*, NAS dengan Docker, atau Raspberry Pi.

> [!TIP]
> AwanDrive 2 adalah **satu file biner Rust (±4 MB)** tanpa ketergantungan runtime seperti Node.js atau database eksternal. Pemakaian RAM saat berjalan sekitar **5–13 MB**, sehingga lancar bahkan di VPS paling hemat.

**Daftar isi**

- [Spesifikasi Minimum](#spesifikasi-minimum)
- [Persiapan Server](#persiapan-server)
- [Opsi A — Installer 1 Perintah (direkomendasikan)](#opsi-a--installer-1-perintah-direkomendasikan)
- [Opsi B — Docker Compose](#opsi-b--docker-compose)
- [Opsi C — Instalasi Manual (systemd)](#opsi-c--instalasi-manual-systemd)
- [Reverse Proxy & HTTPS](#reverse-proxy--https)
- [Cloudflare Tunnel (tanpa buka port)](#cloudflare-tunnel-tanpa-buka-port)
- [Konfigurasi `.env`](#konfigurasi-env)
- [Pengamanan Setelah Instalasi](#pengamanan-setelah-instalasi)
- [Backup, Restore & Migrasi dari v1](#backup-restore--migrasi-dari-v1)
- [Pembaruan Versi](#pembaruan-versi)
- [Perintah Operasional](#perintah-operasional)
- [Pemecahan Masalah](#pemecahan-masalah)

---

## Spesifikasi Minimum

| Komponen | Minimum | Disarankan |
| -------- | ------- | ---------- |
| CPU | 1 vCPU | 1–2 vCPU |
| RAM | 128 MB | 256–512 MB |
| Disk | 1 GB + kapasitas file | SSD sesuai kebutuhan |
| OS | Linux (Ubuntu, Debian, Fedora, Arch, Alpine, dll.) atau OS apa pun dengan Docker | Ubuntu 22.04 / 24.04 LTS |
| Arsitektur | `x86_64` (amd64) atau `ARM64` (aarch64) | — |
| Dependensi | **Tidak ada** (atau Docker jika memakai container) | — |

---

## Persiapan Server

Masuk ke server via SSH dan buka port yang dibutuhkan pada firewall (UFW):

```bash
ssh root@IP-SERVER-ANDA

sudo ufw allow OpenSSH
sudo ufw allow 80/tcp       # HTTP  (Caddy / Nginx)
sudo ufw allow 443/tcp      # HTTPS (Caddy / Nginx)
# sudo ufw allow 3000/tcp   # hanya jika ingin akses langsung tanpa domain/proxy
sudo ufw enable
```

> [!NOTE]
> Banyak penyedia VPS juga menyediakan firewall di panel web (Security Group / Cloud Firewall). Pastikan port `80` & `443` (atau `3000`) diizinkan di sana juga.

---

## Opsi A — Installer 1 Perintah (direkomendasikan)

Skrip [`deploy/install.sh`](../deploy/install.sh) bekerja di Ubuntu, Debian, Fedora, RHEL/CentOS, dan Arch Linux (dengan systemd):

1. Mengunduh biner static (`musl`) resmi dari GitHub Releases dan memverifikasi **checksum SHA-256** (atau otomatis kompilasi dengan `--from-source`).
2. Membuat user sistem `awandrive` (tanpa akses shell login) dan folder `/opt/awandrive/data`.
3. Membuat file konfigurasi `/opt/awandrive/.env`.
4. Memasang unit **systemd** yang diperketat keamanannya (`ProtectSystem=strict`, `NoNewPrivileges`, `MemoryDenyWriteExecute`, tanpa capability root).
5. Jika diberi argumen domain, otomatis memasang **Caddy** beserta sertifikat **HTTPS Let's Encrypt** (atau **Nginx** dengan opsi `--nginx`).

```bash
# Dengan domain + HTTPS otomatis (Caddy):
curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash -s -- drive.domainanda.com

# Dengan domain + Nginx (bila server sudah memakai Nginx):
curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash -s -- drive.domainanda.com --nginx

# Tanpa domain (akses langsung via http://IP-SERVER:3000):
curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash
```

Opsi tambahan yang didukung `install.sh`:

| Flag | Fungsi |
| ---- | ------ |
| `--nginx` | Memakai Nginx alih-alih Caddy sebagai reverse proxy |
| `--port 8080` | Menjalankan AwanDrive di port internal selain `3000` |
| `--version v2.0.0` | Memasang versi rilis tertentu |
| `--from-source` | Mengompilasi langsung dari kode sumber memakai Rust |

> [!NOTE]
> Skrip lama `deploy/install-vps.sh` tetap dipertahankan sebagai alias yang meneruskan perintah ke `deploy/install.sh`.

---

## Opsi B — Docker Compose

Cocok untuk semua distro Linux maupun NAS (Synology, QNAP, Unraid, CasaOS). `Dockerfile` menggunakan *multi-stage build* (Alpine + static `musl` binary) sehingga ukuran image akhir sangat kecil (±15 MB) dan `docker-compose.yml` menyertakan batas aman `mem_limit: 256m`.

### 1. Pasang Docker (jika belum)

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # login ulang agar berlaku tanpa sudo
```

### 2. Unduh & jalankan AwanDrive

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
cp .env.example .env            # opsional, sesuaikan kuota atau batas unggah
docker compose up -d --build
```

Cek status & health check:

```bash
docker compose ps
curl http://127.0.0.1:3000/api/health
```

Akses di **http://IP-SERVER-ANDA:3000** lalu buat akun admin pertama.

> [!TIP]
> Skrip `deploy/docker-entrypoint.sh` otomatis memastikan folder `./data` yang di-*bind-mount* dapat ditulis, lalu menurunkan hak akses ke user non-root `awandrive` sebelum menjalankan server.

---

## Opsi C — Instalasi Manual (systemd)

Jika Anda ingin mengontrol setiap langkah pemasangan secara manual:

```bash
# 1. Unduh biner rilis sesuai arsitektur (x86_64 atau aarch64)
curl -fsSLO https://github.com/adisaputra7/awandrive/releases/latest/download/awandrive-x86_64-unknown-linux-musl.tar.gz
tar -xzf awandrive-x86_64-unknown-linux-musl.tar.gz

# 2. Buat user sistem & siapkan direktori /opt/awandrive
sudo useradd --system --home-dir /opt/awandrive --shell /usr/sbin/nologin awandrive
sudo mkdir -p /opt/awandrive/data
sudo install -m 0755 awandrive /opt/awandrive/awandrive

# 3. Salin konfigurasi & sesuaikan
sudo curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/.env.example -o /opt/awandrive/.env
sudo nano /opt/awandrive/.env
#   HOST=127.0.0.1
#   DATA_DIR=/opt/awandrive/data
#   TRUST_PROXY=true   (bila di balik Caddy/Nginx)

# 4. Atur izin direktori & file
sudo chown -R awandrive:awandrive /opt/awandrive/data
sudo chown root:awandrive /opt/awandrive/.env
sudo chmod 640 /opt/awandrive/.env
sudo chmod 750 /opt/awandrive/data

# 5. Pasang layanan systemd
sudo curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/awandrive.service -o /etc/systemd/system/awandrive.service
sudo systemctl daemon-reload
sudo systemctl enable --now awandrive
sudo systemctl status awandrive
```

---

## Reverse Proxy & HTTPS

Jika tidak memakai domain di `install.sh`, arahkan **A record** DNS Anda terlebih dahulu ke IP server:

| Type | Name | Value |
| ---- | ---- | ----- |
| A | `drive` | `IP-SERVER-ANDA` |

> [!IMPORTANT]
> Saat menjalankan AwanDrive di balik reverse proxy (Caddy, Nginx, atau Cloudflare Tunnel), **wajib** atur dua hal berikut di `.env` lalu restart AwanDrive:
> - `HOST=127.0.0.1` (agar port 3000 tidak bisa diakses langsung dari luar tanpa proxy)
> - `TRUST_PROXY=true` (agar header `X-Forwarded-For` dan `X-Forwarded-Proto` dibaca untuk rate-limit IP asli & flag cookie `Secure` otomatis)
> - Bila ada **dua proxy berantai** (mis. Cloudflare dengan awan oranye → Caddy/Nginx), isi `TRUST_PROXY=2`. AwanDrive hanya mempercayai entri `X-Forwarded-For` yang ditambahkan proxy Anda sendiri (dihitung dari kanan), sehingga header palsu dari klien tidak bisa mengakali pembatasan login.

### Caddy (HTTPS Let's Encrypt otomatis)

Contoh lengkap tersedia di [`deploy/Caddyfile.example`](../deploy/Caddyfile.example):

```caddyfile
drive.domainanda.com {
	encode zstd gzip
	request_body {
		max_size 2GB
	}
	reverse_proxy 127.0.0.1:3000
}
```

### Nginx + Certbot

Contoh lengkap tersedia di [`deploy/nginx.conf.example`](../deploy/nginx.conf.example):

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/awandrive
sudo sed -i 's/drive.contohdomain.com/drive.domainanda.com/' /etc/nginx/sites-available/awandrive
sudo ln -sf /etc/nginx/sites-available/awandrive /etc/nginx/sites-enabled/awandrive
sudo nginx -t && sudo systemctl reload nginx

# Pasang sertifikat HTTPS gratis
sudo certbot --nginx -d drive.domainanda.com
```

> [!NOTE]
> Konfigurasi Nginx sudah menyertakan `client_max_body_size 2G` dan `proxy_request_buffering off` agar unggahan besar langsung dialirkan ke AwanDrive tanpa menumpuk di buffer disk Nginx. Pastikan nilai `client_max_body_size` ≥ `MAX_UPLOAD_MB`.

---

## Cloudflare Tunnel (tanpa buka port)

Cocok untuk *home server*, server kantor di balik NAT/CGNAT, atau server yang port 80/443-nya tidak ingin dibuka ke publik.

```bash
# 1. Pasang cloudflared (Debian/Ubuntu)
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o cloudflared.deb
sudo dpkg -i cloudflared.deb

# 2. Login, buat tunnel & arahkan DNS
cloudflared tunnel login
cloudflared tunnel create awandrive
cloudflared tunnel route dns awandrive drive.domainanda.com

# 3. Pastikan di .env: HOST=127.0.0.1 dan TRUST_PROXY=true
cloudflared tunnel run --url http://127.0.0.1:3000 awandrive
```

Untuk menjalankannya sebagai layanan systemd permanen, ikuti [dokumentasi Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/).

> [!WARNING]
> Paket gratis Cloudflare membatasi ukuran **1 request HTTP hingga 100 MB**. Jika sering mengunggah file > 100 MB, gunakan VPS dengan Caddy atau Nginx + Let's Encrypt.

---

## Konfigurasi `.env`

AwanDrive membaca variabel environment atau file `.env` di direktori kerja (`/opt/awandrive/.env` untuk systemd, `./.env` untuk Docker Compose). Semua variabel bersifat opsional.

| Variabel | Default | Deskripsi |
| -------- | ------- | --------- |
| `PORT` | `3000` | Port HTTP tempat server berjalan |
| `HOST` | `0.0.0.0` | Alamat bind. Set `127.0.0.1` bila di balik Caddy/Nginx |
| `DATA_DIR` | `./data` | Folder lokasi database SQLite (`awandrive.db`) & file fisik (`uploads/`) |
| `DEFAULT_QUOTA_MB` | `5120` | Kuota penyimpanan untuk **akun baru** dalam MB (`5120` = 5 GB) |
| `MAX_UPLOAD_MB` | `1024` | Ukuran maksimum satu file unggahan dalam MB (`1024` = 1 GB) |
| `ALLOW_REGISTRATION` | `true` | `false` = menutup pendaftaran publik (akun pertama selalu bisa dibuat) |
| `TRUST_PROXY` | `false` | Set `true` bila di balik reverse proxy (Caddy/Nginx/Cloudflare Tunnel); isi jumlah proxy (mis. `2`) bila berantai, contoh Cloudflare (awan oranye) → Nginx |
| `COOKIE_SECURE` | `auto` | Flag `Secure` pada cookie sesi (`auto`, `true`, `false`) |
| `TRASH_RETENTION_DAYS` | `30` | Hari sebelum item di Sampah dihapus otomatis (`0` = tidak pernah) |
| `SESSION_DAYS` | `30` | Masa berlaku sesi login dalam hari (`1`–`365`) |

> [!NOTE]
> Variabel `JWT_SECRET` dari v1 sudah tidak digunakan di v2 (sesi kini memakai token acak 256-bit yang hash-nya disimpan di SQLite dan dapat dicabut langsung).

Setelah mengubah `.env`, restart layanan:

```bash
sudo systemctl restart awandrive      # instalasi systemd
docker compose up -d                  # instalasi Docker
```

---

## Pengamanan Setelah Instalasi

1. **Buat akun admin pertama** segera setelah server aktif — akun pertama otomatis menjadi administrator.
2. **Tutup pendaftaran publik** bila server hanya untuk pribadi/internal:

   ```bash
   sudo sed -i 's/^ALLOW_REGISTRATION=.*/ALLOW_REGISTRATION=false/' /opt/awandrive/.env
   sudo systemctl restart awandrive
   ```

   Admin tetap dapat menambahkan akun baru kapan saja lewat **Avatar → Kelola pengguna**.
3. **Pastikan HTTPS aktif** jika diakses lewat internet (`https://...`).
4. **Pastikan izin folder data ketat**: `chmod 750 /opt/awandrive/data` dan `.env` `chmod 640` (otomatis diatur oleh `install.sh`).
5. Baca kebijakan keamanan lengkap di [SECURITY.md](../SECURITY.md).

---

## Backup, Restore & Migrasi dari v1

Seluruh data AwanDrive 2 tersimpan di satu folder (`DATA_DIR`):

```text
data/
├── awandrive.db       # database SQLite (akun, folder, metadata file, sesi)
├── awandrive.db-wal   # write-ahead log SQLite (ikutkan saat backup)
├── awandrive.db-shm   # shared memory index SQLite
└── uploads/           # file fisik unggahan
```

### Backup manual

```bash
# Instalasi systemd (disarankan hentikan sebentar agar konsisten, atau backup wal/shm sekaligus)
sudo systemctl stop awandrive
sudo tar -czf awandrive-backup-$(date +%F).tar.gz -C /opt/awandrive data
sudo systemctl start awandrive

# Instalasi Docker (dari folder proyek)
docker compose stop awandrive
tar -czf awandrive-backup-$(date +%F).tar.gz data
docker compose start awandrive
```

### Backup otomatis harian (cron) dengan `sqlite3 .backup`

Jika tidak ingin menghentikan layanan saat backup:

```bash
sudo mkdir -p /var/backups/awandrive
sudo tee /etc/cron.d/awandrive-backup >/dev/null <<'EOF'
0 2 * * * root sqlite3 /opt/awandrive/data/awandrive.db ".backup '/tmp/awandrive.db.bak'" && tar -czf /var/backups/awandrive/data-$(date +\%F).tar.gz -C /opt/awandrive/data uploads -C /tmp awandrive.db.bak && rm -f /tmp/awandrive.db.bak && find /var/backups/awandrive -name "*.tar.gz" -mtime +14 -delete
EOF
```

### Restore

```bash
sudo systemctl stop awandrive
sudo rm -rf /opt/awandrive/data
sudo tar -xzf awandrive-backup-2026-12-17.tar.gz -C /opt/awandrive
sudo chown -R awandrive:awandrive /opt/awandrive/data
sudo chmod 750 /opt/awandrive/data
sudo systemctl start awandrive
```

### Migrasi dari v1 (Node.js)

Jika sebelumnya Anda menjalankan AwanDrive v1:

- **Lewat `install.sh`**: jalankan ulang `install.sh` — skrip akan mengganti kode v1 di `/opt/awandrive` dengan biner v2 tanpa menyentuh `/opt/awandrive/data`.
- **Lewat Docker / manual**: arahkan `DATA_DIR` ke folder `data/` lama yang berisi `db.json` dan `uploads/`.
- Saat pertama kali menyala, AwanDrive 2 otomatis mengimpor seluruh pengguna, folder, file, tanda bintang, dan tautan berbagi publik (`/s/:token`) ke `awandrive.db`, lalu mengubah nama `db.json` menjadi `db.json.v1-imported`.
- Hash kata sandi `scrypt` dari v1 tetap dikenali saat login dan langsung di-upgrade secara transparan ke **Argon2id**.

---

## Pembaruan Versi

**Installer / systemd:** cukup jalankan ulang `install.sh` (tambahkan argumen yang sama jika memakai domain/Nginx):

```bash
curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash -s -- drive.domainanda.com
```

**Docker:**

```bash
cd awandrive
git pull
docker compose up -d --build
```

Data di `data/` dan pengaturan di `.env` tidak akan tertimpa.

---

## Perintah Operasional

| Tujuan | systemd | Docker |
| ------ | ------- | ------ |
| Cek status | `sudo systemctl status awandrive` | `docker compose ps` |
| Lihat log langsung | `sudo journalctl -u awandrive -f` | `docker compose logs -f` |
| Restart | `sudo systemctl restart awandrive` | `docker compose restart` |
| Stop | `sudo systemctl stop awandrive` | `docker compose down` |
| Cek versi | `/opt/awandrive/awandrive --version` | `docker compose exec awandrive awandrive --version` |
| Health check | `curl http://127.0.0.1:3000/api/health` | sama |

---

## Pemecahan Masalah

| Gejala | Penyebab & Solusi |
| ------ | ----------------- |
| `502 Bad Gateway` dari Caddy/Nginx | Layanan AwanDrive berhenti atau port berbeda. Cek `sudo journalctl -u awandrive -n 50` dan pastikan `PORT` di `.env` sama dengan konfigurasi proxy. |
| `413 Request Entity Too Large` | Naikkan `client_max_body_size` (Nginx) / `max_size` (Caddy) **dan** `MAX_UPLOAD_MB` di `.env`. |
| Error `403 Permintaan lintas situs ditolak` saat login | Jika di balik reverse proxy (Caddy/Nginx/Cloudflare), pastikan `TRUST_PROXY=true` di `.env` dan proxy meneruskan header `Host` dan `X-Forwarded-Proto`. |
| Tidak bisa diakses via `IP:3000` | `HOST` diset ke `127.0.0.1` atau port `3000` belum dibuka di UFW / firewall VPS. |
| `EACCES` / gagal menulis ke `data/` | Instalasi systemd: `sudo chown -R awandrive:awandrive /opt/awandrive/data`. Docker: pastikan image dibangun ulang (`docker compose up -d --build`) agar `docker-entrypoint.sh` memperbaiki kepemilikan `./data`. |
| Tombol "Daftar" hilang / ditolak | `ALLOW_REGISTRATION=false`. Tambah pengguna baru melalui **Avatar → Kelola pengguna** sebagai admin. |
| Lupa kata sandi satu-satunya admin | Untuk sementara ubah `ALLOW_REGISTRATION=true`, restart, buat akun baru, atau atur ulang kata sandi pengguna lama lewat database setelah menghentikan server. |

Butuh bantuan? Buka [Issue di GitHub](https://github.com/adisaputra7/awandrive/issues).
