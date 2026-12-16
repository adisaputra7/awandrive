# Panduan Instalasi di Server / VPS Sendiri

Panduan ini untuk memasang **AwanDrive** di server Anda sendiri — VPS (DigitalOcean, Vultr, Linode, Contabo, Biznet Gio, IDCloudHost, Niagahoster, dll.), server fisik di kantor, *home server*, NAS dengan Docker, atau Raspberry Pi.

**Daftar isi**

- [Spesifikasi Minimum](#spesifikasi-minimum)
- [Persiapan Server](#persiapan-server)
- [Opsi A — Docker Compose (direkomendasikan)](#opsi-a--docker-compose-direkomendasikan)
- [Opsi B — Installer Otomatis Ubuntu / Debian](#opsi-b--installer-otomatis-ubuntu--debian)
- [Opsi C — Instalasi Manual (systemd)](#opsi-c--instalasi-manual-systemd)
- [Domain & HTTPS](#domain--https)
- [Cloudflare Tunnel (tanpa buka port)](#cloudflare-tunnel-tanpa-buka-port)
- [Konfigurasi `.env`](#konfigurasi-env)
- [Pengamanan Setelah Instalasi](#pengamanan-setelah-instalasi)
- [Backup & Restore](#backup--restore)
- [Pembaruan Versi](#pembaruan-versi)
- [Perintah Operasional](#perintah-operasional)
- [Pemecahan Masalah](#pemecahan-masalah)

---

## Spesifikasi Minimum

| Komponen | Minimum | Disarankan |
| -------- | ------- | ---------- |
| CPU | 1 vCPU | 1–2 vCPU |
| RAM | 512 MB | 1 GB |
| Disk | 5 GB + kapasitas file | SSD sesuai kebutuhan |
| OS | Ubuntu 20.04+ / Debian 11+ / OS apa pun dengan Docker | Ubuntu 22.04 / 24.04 LTS |
| Arsitektur | x86_64 atau ARM64 | — |
| Software | Node.js 18+ **atau** Docker | — |

---

## Persiapan Server

Masuk ke server via SSH, perbarui sistem, dan pasang Git:

```bash
ssh root@IP-SERVER-ANDA

sudo apt update && sudo apt upgrade -y
sudo apt install -y git
```

Buka port yang dibutuhkan pada firewall (UFW):

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp       # HTTP  (Nginx)
sudo ufw allow 443/tcp      # HTTPS (Nginx + Let's Encrypt)
# sudo ufw allow 3000/tcp   # hanya jika ingin akses langsung tanpa Nginx
sudo ufw enable
```

> [!NOTE]
> Banyak penyedia VPS juga punya firewall di panel web (Security Group). Pastikan port 80/443 (atau 3000) dibuka di sana juga.

---

## Opsi A — Docker Compose (direkomendasikan)

Cocok untuk semua distro Linux, NAS (Synology/QNAP/Unraid/CasaOS), dan server yang sudah memakai Docker.

### 1. Pasang Docker (jika belum)

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # agar bisa menjalankan docker tanpa sudo (login ulang setelahnya)
```

### 2. Unduh & jalankan AwanDrive

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
cp .env.example .env
```

Edit `.env` — minimal isi `JWT_SECRET` dengan string acak:

```bash
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env
nano .env    # sesuaikan kuota, batas unggah, dll.
```

Jalankan:

```bash
docker compose up -d --build
```

Cek status:

```bash
docker compose ps
curl http://127.0.0.1:3000/api/health
# {"ok":true,"mode":"vps","allowRegistration":true,"maxUploadMB":1024}
```

Akses di **http://IP-SERVER-ANDA:3000** lalu daftarkan akun admin pertama.

> [!TIP]
> Seluruh data tersimpan di folder `./data` di host, sehingga aman walaupun container dihapus/dibangun ulang.

---

## Opsi B — Installer Otomatis Ubuntu / Debian

Skrip [`deploy/install-vps.sh`](../deploy/install-vps.sh) akan melakukan semuanya dalam satu perintah:

1. Memasang Node.js 20 LTS (jika belum ada)
2. Membuat user sistem `awandrive` (tanpa akses login)
3. Menyalin aplikasi ke `/opt/awandrive` dan membuat `.env` dengan `JWT_SECRET` acak
4. Mendaftarkan layanan **systemd** (otomatis menyala saat reboot, restart otomatis bila crash)
5. (Opsional) Mengonfigurasi **Nginx** sebagai *reverse proxy* untuk domain Anda

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive

# Dengan domain (Nginx otomatis dikonfigurasi):
sudo bash deploy/install-vps.sh drive.domainanda.com

# Atau tanpa domain:
sudo bash deploy/install-vps.sh
```

> [!IMPORTANT]
> Installer menyetel `HOST=127.0.0.1` (hanya bisa diakses lewat Nginx). Jika Anda memasang **tanpa domain** dan ingin akses langsung via `http://IP:3000`, ubah `HOST=0.0.0.0` di `/opt/awandrive/.env` lalu jalankan `sudo systemctl restart awandrive`.

Gunakan port lain dengan variabel `PORT`:

```bash
sudo PORT=8080 bash deploy/install-vps.sh drive.domainanda.com
```

---

## Opsi C — Instalasi Manual (systemd)

Jika ingin mengontrol setiap langkah sendiri (misalnya di distro non-Debian):

```bash
# 1. Pasang Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# 2. Buat user sistem & salin aplikasi
sudo useradd --system --create-home --shell /usr/sbin/nologin awandrive
git clone https://github.com/adisaputra7/awandrive.git /tmp/awandrive
sudo mkdir -p /opt/awandrive
sudo cp -r /tmp/awandrive/{package.json,src,public,deploy,.env.example} /opt/awandrive/
sudo cp /opt/awandrive/.env.example /opt/awandrive/.env

# 3. Edit konfigurasi
sudo nano /opt/awandrive/.env
#   HOST=127.0.0.1
#   DATA_DIR=/opt/awandrive/data
#   JWT_SECRET=<hasil: openssl rand -hex 32>

# 4. Atur kepemilikan & izin
sudo chown -R awandrive:awandrive /opt/awandrive
sudo chmod 600 /opt/awandrive/.env

# 5. Pasang layanan systemd
sudo cp /opt/awandrive/deploy/awandrive.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now awandrive
sudo systemctl status awandrive
```

---

## Domain & HTTPS

### 1. Arahkan domain

Di panel DNS penyedia domain Anda, buat **A record**:

| Type | Name | Value |
| ---- | ---- | ----- |
| A | `drive` | `IP-SERVER-ANDA` |

### 2. Konfigurasi Nginx

Jika belum menggunakan installer otomatis:

```bash
sudo apt install -y nginx
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/awandrive
sudo sed -i 's/drive.contohdomain.com/drive.domainanda.com/' /etc/nginx/sites-available/awandrive
sudo ln -sf /etc/nginx/sites-available/awandrive /etc/nginx/sites-enabled/awandrive
sudo nginx -t && sudo systemctl reload nginx
```

> [!NOTE]
> Konfigurasi contoh sudah menyertakan `client_max_body_size 1024M` dan `proxy_request_buffering off` agar unggahan besar dialirkan langsung ke AwanDrive. Sesuaikan nilai `client_max_body_size` dengan `MAX_UPLOAD_MB`.

### 3. Aktifkan HTTPS gratis (Let's Encrypt)

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d drive.domainanda.com
```

Certbot akan memperbarui sertifikat secara otomatis. Uji pembaruan dengan `sudo certbot renew --dry-run`.

### Alternatif: Caddy (HTTPS otomatis)

```caddyfile
drive.domainanda.com {
    reverse_proxy 127.0.0.1:3000
    request_body {
        max_size 1GB
    }
}
```

---

## Cloudflare Tunnel (tanpa buka port)

Cocok untuk *home server*, PC kantor, atau jaringan tanpa IP publik. Tidak perlu membuka port di router.

```bash
# 1. Pasang cloudflared (Debian/Ubuntu)
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o cloudflared.deb
sudo dpkg -i cloudflared.deb

# 2. Login & buat tunnel
cloudflared tunnel login
cloudflared tunnel create awandrive
cloudflared tunnel route dns awandrive drive.domainanda.com

# 3. Jalankan tunnel ke AwanDrive
cloudflared tunnel run --url http://127.0.0.1:3000 awandrive
```

Untuk menjalankannya sebagai layanan permanen, lihat [dokumentasi Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/).

> [!WARNING]
> Paket gratis Cloudflare membatasi ukuran satu request hingga **100 MB**. Jika butuh unggahan lebih besar, gunakan Nginx + Let's Encrypt di VPS.

---

## Konfigurasi `.env`

| Variabel | Default | Deskripsi |
| -------- | ------- | --------- |
| `PORT` | `3000` | Port HTTP tempat server berjalan |
| `HOST` | `0.0.0.0` | Alamat bind. Gunakan `127.0.0.1` bila di balik Nginx/Caddy |
| `DATA_DIR` | `./data` | Lokasi database metadata (`db.json`) & file unggahan |
| `JWT_SECRET` | *(otomatis)* | Kunci HMAC-SHA256 token login. Kosong = dibuat otomatis di `DATA_DIR/.jwt_secret` |
| `DEFAULT_QUOTA_MB` | `5120` | Kuota penyimpanan untuk **akun baru** (MB) |
| `MAX_UPLOAD_MB` | `1024` | Batas ukuran per file unggahan (MB) |
| `ALLOW_REGISTRATION` | `true` | `false` = menutup pendaftaran publik (akun pertama selalu bisa dibuat) |

Setelah mengubah `.env`, jalankan ulang layanan:

```bash
sudo systemctl restart awandrive      # instalasi systemd
docker compose up -d                  # instalasi Docker
```

---

## Pengamanan Setelah Instalasi

1. **Buat akun admin** segera setelah instalasi — akun pertama otomatis menjadi admin.
2. **Tutup pendaftaran publik** bila server untuk pribadi/tim internal:

   ```bash
   sudo sed -i 's/^ALLOW_REGISTRATION=.*/ALLOW_REGISTRATION=false/' /opt/awandrive/.env
   sudo systemctl restart awandrive
   ```

3. **Selalu gunakan HTTPS** bila diakses dari internet.
4. **`JWT_SECRET` acak & panjang** (installer sudah membuatnya otomatis).
5. **Batasi izin folder data**: `sudo chmod 700 /opt/awandrive/data`.
6. Baca juga [SECURITY.md](../SECURITY.md).

---

## Backup & Restore

Semua data AwanDrive berada di satu folder (`DATA_DIR`):

```text
data/
├── db.json        # metadata pengguna, folder & file
├── .jwt_secret    # kunci sesi (jika JWT_SECRET kosong)
└── uploads/       # file fisik
```

### Backup manual

```bash
# Instalasi systemd
sudo tar -czf awandrive-backup-$(date +%F).tar.gz -C /opt/awandrive data

# Instalasi Docker (dari folder proyek)
tar -czf awandrive-backup-$(date +%F).tar.gz data
```

### Backup otomatis harian (cron)

```bash
sudo mkdir -p /var/backups/awandrive
echo '0 2 * * * root tar -czf /var/backups/awandrive/data-$(date +\%F).tar.gz -C /opt/awandrive data && find /var/backups/awandrive -name "*.tar.gz" -mtime +14 -delete' | sudo tee /etc/cron.d/awandrive-backup
```

> [!TIP]
> Sinkronkan folder backup ke penyimpanan lain (rclone ke S3/Backblaze/Google Drive) agar aman dari kerusakan server.

### Restore

```bash
sudo systemctl stop awandrive
sudo tar -xzf awandrive-backup-2026-12-16.tar.gz -C /opt/awandrive
sudo chown -R awandrive:awandrive /opt/awandrive/data
sudo systemctl start awandrive
```

---

## Pembaruan Versi

**Docker:**

```bash
cd awandrive
git pull
docker compose up -d --build
```

**Installer / systemd:**

```bash
cd awandrive          # folder hasil git clone
git pull
sudo cp -r package.json src public deploy /opt/awandrive/
sudo chown -R awandrive:awandrive /opt/awandrive
sudo systemctl restart awandrive
```

> [!NOTE]
> Pembaruan tidak menyentuh folder `data/` maupun file `.env`, sehingga file dan akun Anda tetap aman. Tetap disarankan melakukan backup sebelum update.

---

## Perintah Operasional

| Tujuan | systemd | Docker |
| ------ | ------- | ------ |
| Status | `sudo systemctl status awandrive` | `docker compose ps` |
| Log langsung | `sudo journalctl -u awandrive -f` | `docker compose logs -f` |
| Restart | `sudo systemctl restart awandrive` | `docker compose restart` |
| Stop | `sudo systemctl stop awandrive` | `docker compose down` |
| Health check | `curl http://127.0.0.1:3000/api/health` | sama |

---

## Pemecahan Masalah

| Gejala | Penyebab & Solusi |
| ------ | ----------------- |
| `502 Bad Gateway` dari Nginx | Layanan AwanDrive mati. Cek `sudo journalctl -u awandrive -n 50`. |
| `413 Request Entity Too Large` | Naikkan `client_max_body_size` di Nginx **dan** `MAX_UPLOAD_MB` di `.env`. |
| Tidak bisa diakses via `IP:3000` | `HOST` masih `127.0.0.1` atau port belum dibuka di firewall/panel VPS. |
| `EACCES: permission denied` pada `data/` | Instalasi systemd: `sudo chown -R awandrive:awandrive /opt/awandrive`. Docker: entrypoint otomatis memperbaiki izin folder `./data`; pastikan image sudah dibangun ulang (`docker compose up -d --build`). |
| Semua pengguna ter-logout setelah restart | `JWT_SECRET` berubah. Tetapkan nilai permanen di `.env`. |
| Tombol "Daftar Akun" ditolak | `ALLOW_REGISTRATION=false`. Ubah sementara ke `true` bila ingin menambah akun. |
| Tampilan tanpa gaya / ikon hilang | Antarmuka memuat Tailwind CSS & Lucide dari CDN — pastikan browser pengguna terhubung ke internet. |

Butuh bantuan? Buka [Issue di GitHub](https://github.com/adisaputra7/awandrive/issues).
