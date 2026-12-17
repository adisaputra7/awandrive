<div align="center">

# ☁️ AwanDrive

**Cloud storage pribadi ala Google Drive — satu file biner, super ringan, aman, dan nyaman dipakai di PC maupun server sendiri.**

Dibangun dengan Rust · RAM ~6 MB · Tanpa dependensi eksternal · Tanpa CDN · 100% open source

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Rust](https://img.shields.io/badge/Built%20with-Rust-dea584?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Docker Ready](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)](./docs/INSTALL-SERVER.md#opsi-b--docker-compose)
[![CI](https://github.com/adisaputra7/awandrive/actions/workflows/ci.yml/badge.svg)](https://github.com/adisaputra7/awandrive/actions/workflows/ci.yml)
[![Single Binary](https://img.shields.io/badge/Binary-~4%20MB-16a34a.svg)](https://github.com/adisaputra7/awandrive/releases/latest)
[![Zero CDN](https://img.shields.io/badge/Frontend-Zero%20CDN-6366f1.svg)](./public)

[Fitur](#-fitur-utama) · [Performa](#-performa-v1-vs-v2) · [Tangkapan Layar](#-tangkapan-layar) · [Mulai Cepat](#-mulai-cepat) · [Pasang di PC](./docs/INSTALL-PC.md) · [Pasang di Server](./docs/INSTALL-SERVER.md) · [Keamanan](#-keamanan)

<img src="docs/images/drive-grid-light.png" alt="Tampilan utama AwanDrive 2" width="900">

</div>

---

## ✨ Fitur Utama

### Nyaman Dipakai (UI & UX)
- **Antarmuka lega & responsif**: Tampilan Grid dan Daftar (*List*), tema **Ikuti Sistem / Terang / Gelap**, serta kepadatan **Nyaman / Ringkas** — rapi di desktop, tablet, maupun HP.
- **Seleksi & aksi massal**: Pilih satu atau banyak file/folder (klik, `Ctrl/⌘+Klik`, `Shift+Klik`, atau `Ctrl/⌘+A`), lalu pindahkan, beri bintang, unduh, atau hapus sekaligus.
- **Seret untuk unggah & pindah**: Seret file atau folder bertingkat dari komputer untuk mengunggah, atau seret item ke folder/`breadcrumb` untuk memindahkan.
- **Antrean unggah interaktif**: Progres per file & total secara *real-time* (3 unggahan paralel), tombol batal, dan **ulangi** bila koneksi sempat putus.
- **Thumbnail ringan**: Gambar di grid memakai thumbnail kecil yang dibuat browser saat mengunggah, bukan foto ukuran penuh — hemat kuota data di HP.
- **Tombol Back berfungsi seperti aplikasi asli**: Setiap folder punya URL sendiri (bisa di-*bookmark*); Back menutup dialog/menu lebih dulu.
- **Menu klik-kanan & pintasan keyboard**: Menu konteks cepat, navigasi panah, `/` atau `Ctrl/⌘+K` untuk mencari, `F2` ganti nama, `S` bintang, `I` detail, `?` bantuan.
- **Pratinjau & editor terpadu**: Gambar, video/audio (*HTTP Range* + *ETag*), PDF, pembaca **Markdown** rapi, serta editor teks/kode (`Ctrl/⌘+S`) dengan navigasi file *sebelumnya/berikutnya* dan **deteksi konflik** bila dokumen diubah di perangkat lain.

### Siap Pakai untuk Pribadi maupun Tim
- **Multi-user & manajemen admin**: Akun pertama otomatis menjadi admin. Admin bisa menambah pengguna, mengatur kuota per akun, mengubah peran, menonaktifkan akun, hingga reset kata sandi.
- **Tautan berbagi publik (`/s/:token`)**: Bagikan file atau folder dengan masa berlaku opsional (1/7/30 hari atau permanen) dan tombol buat ulang tautan. Penerima bisa menelusuri subfolder; tautan otomatis nonaktif saat item dibuang ke Sampah.
- **Pencarian instan & isi dokumen**: Pencarian nama/deskripsi instan di browser sekaligus pencarian isi dokumen teks di server.
- **Sampah otomatis**: Item di Sampah dapat dipulihkan dan otomatis dibersihkan setelah 30 hari (dapat diatur).

### Ringan & Mandiri
- **Satu file biner ±4 MB**: Backend Rust (`axum` + `tokio` + SQLite WAL) sekaligus menyematkan seluruh aset web terkompresi gzip — tanpa Node.js, tanpa Python, tanpa database terpisah, dan **tanpa CDN eksternal**.

---

## ⚡ Performa (v1 vs v2)

Diukur di perangkat yang sama dengan **1.500 item** (1.000 file teks + 500 folder) lalu unggah & unduh file **300 MB**:

| Metrik | v1 (Node.js) | v2 (Rust) | Peningkatan |
| ------ | ------------ | --------- | ----------- |
| **RAM saat idle** | 54,4 MB | **5,6 MB** | **~9,7× lebih hemat** |
| **RAM setelah 1.500 item & buka daftar** | 304,0 MB | **11,9 MB** | **~25,5× lebih hemat** |
| **Ukuran payload `/api/items`** | 11,1 MB | **693 KB** | **~16,4× lebih kecil** |
| **Latensi `/api/items` (p50)** | 57,3 ms | **4,5 ms** | **~12,7× lebih cepat** |
| **Peak RAM saat transfer 300 MB** | 271,6 MB | **12,9 MB** | **~21× lebih hemat** |
| **Kebutuhan runtime / aset** | Node.js + CDN | **1 biner ±4 MB, 0 CDN** | **Offline-ready** |

---

## 📸 Tangkapan Layar

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/login.png" alt="Halaman masuk"><br>
      <sub><b>Halaman masuk & pendaftaran</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/drive-grid-dark.png" alt="Tampilan grid mode gelap"><br>
      <sub><b>Tampilan grid — mode gelap</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/drive-list-dark.png" alt="Tampilan daftar mode gelap"><br>
      <sub><b>Tampilan daftar — mode gelap</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/drive-selection.png" alt="Seleksi banyak item"><br>
      <sub><b>Seleksi banyak item & bilah aksi massal</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/drive-detail-panel.png" alt="Panel detail item"><br>
      <sub><b>Panel detail & deskripsi item</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/context-menu.png" alt="Menu klik kanan"><br>
      <sub><b>Menu klik-kanan dengan pintasan</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/viewer-markdown-dark.png" alt="Pembaca Markdown"><br>
      <sub><b>Pembaca Markdown mode gelap</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/editor-dark.png" alt="Editor dokumen"><br>
      <sub><b>Editor teks & kode di browser</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/preview-image.png" alt="Pratinjau gambar"><br>
      <sub><b>Pratinjau gambar dengan navigasi cepat</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/upload-panel.png" alt="Antrean unggahan"><br>
      <sub><b>Antrean unggah paralel & progres per file</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/share-dialog.png" alt="Dialog berbagi tautan"><br>
      <sub><b>Pengaturan tautan berbagi & masa berlaku</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/public-share.png" alt="Halaman berbagi publik"><br>
      <sub><b>Halaman tautan publik (<code>/s/:token</code>)</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/settings-users.png" alt="Kelola pengguna"><br>
      <sub><b>Manajemen pengguna & kuota (Admin)</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/settings-security.png" alt="Keamanan dan sesi"><br>
      <sub><b>Keamanan akun, kata sandi & sesi aktif</b></sub>
    </td>
  </tr>
</table>

<details>
<summary><b>📱 Tampilan di HP</b></summary>
<br>
<p align="center">
  <img src="docs/images/mobile-drive.png" alt="AwanDrive di HP" width="260">
  &nbsp;&nbsp;
  <img src="docs/images/mobile-menu.png" alt="Menu samping di HP" width="260">
</p>
</details>

---

## 🚀 Mulai Cepat

Setelah berjalan, buka alamatnya di browser dan buat akun pertama — **akun pertama otomatis menjadi administrator**.

### 💻 Di PC / Laptop (Windows, macOS, Linux)

Unduh biner sesuai OS Anda di **[Releases](https://github.com/adisaputra7/awandrive/releases/latest)**, lalu jalankan (tanpa instalasi apa pun):

- **Windows**: ekstrak `.zip` → klik dua kali `awandrive.exe` → buka `http://localhost:3000`
- **macOS / Linux**:
  ```bash
  tar -xzf awandrive-*.tar.gz
  ./awandrive
  ```

➡️ Panduan lengkap (Windows, macOS, Linux, akses dari HP via Wi‑Fi, nyala otomatis saat boot, akses dari internet): **[docs/INSTALL-PC.md](./docs/INSTALL-PC.md)**

### 🖥️ Di Server / VPS Linux (1 perintah)

Mengunduh biner resmi, verifikasi checksum SHA-256, membuat user sistem & layanan `systemd` terisolasi, serta memasang **Caddy** dengan **HTTPS otomatis**:

```bash
# Dengan domain + HTTPS otomatis (Caddy):
curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash -s -- drive.domainanda.com

# Dengan domain + Nginx (--nginx):
curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash -s -- drive.domainanda.com --nginx

# Tanpa domain (port 3000):
curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash
```

➡️ Panduan lengkap (Docker, systemd manual, Caddy/Nginx, Cloudflare Tunnel, backup, update): **[docs/INSTALL-SERVER.md](./docs/INSTALL-SERVER.md)**

### 🐳 Dengan Docker Compose

Image *multi-stage* berbasis Alpine (~15 MB) lengkap dengan perbaikan izin folder `./data` otomatis:

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
cp .env.example .env
docker compose up -d --build
```

### Mana yang cocok untuk saya?

| Kebutuhan | Rekomendasi |
| --------- | ----------- |
| Coba langsung atau pakai pribadi di laptop | 💻 Unduh biner di **Releases** → `./awandrive` |
| Cloud rumahan / kantor kecil di jaringan lokal | 💻 PC + Task Scheduler / `launchd`, atau 🐳 Docker |
| Server VPS dengan domain & HTTPS otomatis | 🖥️ `install.sh drive.domainanda.com` (Caddy) |
| NAS (Synology, QNAP, Unraid, CasaOS) | 🐳 `docker compose up -d` |
| PC/server rumah tanpa IP publik, diakses dari luar | 💻/🐳 + Tailscale atau Cloudflare Tunnel |

---

## 🔒 Keamanan

AwanDrive 2 dirancang dengan prinsip *defense-in-depth* (detail lengkap di [SECURITY.md](./SECURITY.md)):

- **Anti Stored XSS**: Tipe MIME ditentukan server dari ekstensi; file HTML/SVG/teks tidak pernah dieksekusi di origin aplikasi dan selalu dikirim dengan `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, dan `Content-Disposition` aman.
- **Autentikasi & Sesi**: Kata sandi di-*hash* dengan **Argon2id** (parameter OWASP); sesi memakai token acak 256-bit yang hash SHA-256-nya disimpan di SQLite dengan cookie `HttpOnly; SameSite=Strict` dan bisa dicabut kapan saja (logout, ganti sandi, atau keluar semua perangkat lain).
- **Proteksi CSRF & Brute Force**: Validasi header `Origin` / `Sec-Fetch-Site` serta *rate limiting* percobaan login per IP & email.
- **CSP Ketat & Zero CDN**: `script-src 'self'` tanpa skrip pihak ketiga, `X-Frame-Options: DENY`, serta isolasi proses `systemd` (`ProtectSystem=strict`, `MemoryDenyWriteExecute`, tanpa capability root).

---

## ⚙️ Konfigurasi

Salin [`.env.example`](./.env.example) menjadi `.env` di folder tempat Anda menjalankan `awandrive` (semua variabel opsional):

| Variabel | Default | Deskripsi |
| -------- | ------- | --------- |
| `PORT` | `3000` | Port HTTP server |
| `HOST` | `0.0.0.0` | Alamat bind (`127.0.0.1` jika di balik Caddy/Nginx) |
| `DATA_DIR` | `./data` | Lokasi database SQLite & folder `uploads/` |
| `DEFAULT_QUOTA_MB` | `5120` | Kuota per pengguna baru dalam MB (`5120` = 5 GB) |
| `MAX_UPLOAD_MB` | `1024` | Batas ukuran per file dalam MB (`1024` = 1 GB) |
| `ALLOW_REGISTRATION` | `true` | Ubah ke `false` setelah akun admin dibuat untuk server pribadi |
| `TRUST_PROXY` | `false` | Set `true` bila di balik Caddy, Nginx, atau Cloudflare Tunnel; isi `2` bila ada dua proxy berantai (mis. Cloudflare → Nginx) |
| `COOKIE_SECURE` | `auto` | Flag `Secure` pada cookie sesi (`auto`, `true`, `false`) |
| `TRASH_RETENTION_DAYS` | `30` | Hari sebelum item di Sampah dihapus otomatis (`0` = nonaktif) |
| `SESSION_DAYS` | `30` | Masa berlaku sesi login dalam hari (`1`–`365`) |

---

## 💾 Backup & Migrasi dari v1

Seluruh data ada di dalam satu folder (`DATA_DIR`):

```text
data/
├── awandrive.db       # database SQLite (pengguna, folder, file, sesi)
├── awandrive.db-wal   # write-ahead log
├── awandrive.db-shm   # shared memory index
└── uploads/           # file fisik
```

Salin seluruh folder `data/` secara berkala untuk backup (lihat panduan backup otomatis dengan `sqlite3 .backup` di [docs/INSTALL-SERVER.md](./docs/INSTALL-SERVER.md#backup-restore--migrasi-dari-v1)).

> [!NOTE]
> **Pengguna v1 (Node.js)**: Arahkan AwanDrive 2 ke folder `data/` yang lama — `db.json` diimpor otomatis ke SQLite beserta seluruh akun, file, bintang, dan tautan berbagi publik. Hash `scrypt` lama tetap diterima dan di-upgrade otomatis ke Argon2id saat login.

---

## 🔌 REST API Ringkas

Browser menggunakan cookie sesi `HttpOnly`. Untuk CLI, skrip, atau integrasi, kirim `issueToken: true` saat login untuk memperoleh Bearer token:

```bash
TOKEN=$(curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@contoh.id","password":"passwordAman123","issueToken":true}' \
  | sed -E 's/.*"token":"([^"]+)".*/\1/')

curl -X POST http://localhost:3000/api/files/upload \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-File-Name: laporan.pdf" \
  --data-binary @laporan.pdf
```

| Metode | Endpoint | Fungsi |
| ------ | -------- | ------ |
| `GET` | `/api/health` | Status server & info konfigurasi publik |
| `POST` | `/api/auth/register` · `/api/auth/login` · `/api/auth/logout` | Daftar / masuk / keluar |
| `GET` / `PATCH` | `/api/auth/me` | Profil akun, kuota & daftar sesi aktif |
| `POST` | `/api/auth/password` · `/api/auth/logout-others` | Ganti kata sandi / keluarkan sesi lain |
| `GET` | `/api/items` | Daftar file & folder milik pengguna |
| `POST` | `/api/items/bulk` | Aksi massal (`move`, `star`, `unstar`, `trash`, `restore`, `delete`); respons berisi item yang berubah |
| `POST` | `/api/folders` · `/api/docs` | Buat folder / dokumen teks |
| `POST` | `/api/files/upload` | Unggah streaming (`X-File-Name`, `X-Parent-Id`, `X-Relative-Path`) |
| `GET` / `PUT` | `/api/files/:id/content` | Unduh/stream (`Range`, `ETag`) / simpan isi teks (`baseUpdatedAt` → 409 bila sudah diubah di tempat lain) |
| `GET` / `PUT` | `/api/files/:id/thumb` | Thumbnail gambar (dibuat browser; JPEG/PNG/WebP ≤ 256 KB) |
| `PATCH` / `DELETE` | `/api/items/:id` | Ubah metadata/tautan berbagi / hapus permanen |
| `GET` | `/api/search?q=...` | Pencarian isi dokumen teks di server |
| `DELETE` | `/api/trash` | Kosongkan Sampah |
| `GET` / `POST` | `/api/admin/users` | Daftar & tambah pengguna (Admin) |
| `PATCH` / `DELETE` | `/api/admin/users/:id` | Ubah kuota/peran/status/sandi atau hapus pengguna (Admin) |
| `GET` | `/s/:token` · `/s/:token/raw` · `/s/:token/download` | Halaman publik, pratinjau & unduhan tautan berbagi |
| `GET` | `/s/:token/d/:folderId` · `/s/:token/f/:fileId` | Telusuri subfolder & unduh file di dalam folder yang dibagikan |

---

## 🗂️ Struktur Proyek

```text
awandrive/
├── src/
│   ├── main.rs          # Runtime tokio, router axum, header keamanan, pemeliharaan
│   ├── api.rs           # REST API (auth, items, bulk, search, admin)
│   ├── files.rs         # Unggah streaming, unduh Range/ETag, editor teks
│   ├── share.rs         # Halaman tautan berbagi publik /s/{token}
│   ├── auth.rs          # Argon2id, sesi cookie, CSRF, rate limiter
│   ├── db.rs            # Skema SQLite, query & impor data v1
│   ├── mime.rs          # Deteksi jenis file sisi server
│   ├── assets.rs        # Penyematan aset frontend terkompresi gzip
│   ├── config.rs        # Pembaca .env & variabel environment
│   └── util.rs          # Sanitasi nama, ID, formatting, error & respons JSON gzip
├── public/              # index.html, app.css, app.js, icons.svg, favicon.svg, manifest
├── deploy/              # install.sh, install-vps.sh, awandrive.service, Caddy/Nginx, entrypoint
├── docs/                # INSTALL-PC.md, INSTALL-SERVER.md, images/
├── tests/api.test.js    # Uji integrasi black-box terhadap biner
├── Cargo.toml · Dockerfile · docker-compose.yml · .env.example
└── LICENSE · CHANGELOG.md · SECURITY.md · CONTRIBUTING.md
```

---

## 🧑‍💻 Pengembangan

```bash
# Jalankan backend Rust (baca aset public/ langsung dari disk saat mengembangkan UI)
AWANDRIVE_DEV_ASSETS=./public cargo run

# Jalankan lint & tes unit Rust
cargo fmt --check
cargo clippy --release --locked -- -D warnings
cargo test --release --locked

# Bangun biner rilis & jalankan uji integrasi black-box (butuh Node.js 18+)
cargo build --release --locked
node --test tests/api.test.js
```

Baca [CONTRIBUTING.md](./CONTRIBUTING.md) untuk panduan lengkap sebelum mengirim *pull request*.

---

## 📄 Lisensi

Dirilis di bawah [MIT License](./LICENSE) — bebas digunakan, dimodifikasi, dan di-*hosting* untuk keperluan pribadi, komunitas, maupun komersial.

<div align="center">
<sub>Dibuat dengan ❤️ untuk komunitas self-hosting Indonesia.</sub>
</div>
