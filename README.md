<div align="center">

# ☁️ AwanDrive

**Cloud storage pribadi ala Google Drive — pasang sendiri di PC, server kantor, atau VPS Anda.**

Ringan · Tanpa dependensi eksternal · Multi-user · 100% open source

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Docker Ready](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)](./docs/INSTALL-SERVER.md#opsi-a--docker-compose-direkomendasikan)
[![CI](https://github.com/adisaputra7/awandrive/actions/workflows/ci.yml/badge.svg)](https://github.com/adisaputra7/awandrive/actions/workflows/ci.yml)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)

[Fitur](#-fitur-utama) · [Tangkapan Layar](#-tangkapan-layar) · [Mulai Cepat](#-mulai-cepat) · [Pasang di PC](./docs/INSTALL-PC.md) · [Pasang di Server](./docs/INSTALL-SERVER.md) · [Konfigurasi](#%EF%B8%8F-konfigurasi)

<img src="docs/images/drive-grid-light.png" alt="Tampilan utama AwanDrive" width="900">

</div>

---

## ✨ Fitur Utama

| | Fitur | Keterangan |
|---|---|---|
| 👥 | **Multi-user & login JWT** | Password di-*hash* dengan `scrypt`. Akun pertama otomatis menjadi **admin**; pendaftaran publik bisa dikunci. |
| ⚡ | **Unggah streaming hemat RAM** | Multi-file, unggah folder bertingkat, *drag & drop*, dan *progress bar*. Data langsung dialirkan ke disk. |
| 🖼️ | **Pratinjau & editor di browser** | Pratinjau gambar, pemutar audio/video (*HTTP Range 206*), editor teks / Markdown / CSV / JSON. |
| 🔗 | **Tautan berbagi publik** | Halaman `/s/:token` dengan pratinjau & tombol unduh — penerima tidak perlu login. |
| 🗂️ | **Manajemen file lengkap** | Folder bertingkat, *breadcrumbs*, pencarian, filter kategori, Grid/List, bintang, pindah, Sampah + pulihkan. |
| 📊 | **Kuota per pengguna** | Batas penyimpanan & ukuran unggah dapat diatur lewat `.env`. |
| 🌙 | **Mode gelap & responsif** | Nyaman di desktop, tablet, maupun HP. |
| 📦 | **Tanpa `npm install`** | Dibangun murni dengan pustaka standar Node.js 18+. Cocok untuk VPS 512 MB & Raspberry Pi. |

---

## 📸 Tangkapan Layar

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/login.png" alt="Halaman login"><br>
      <sub><b>Halaman masuk & pendaftaran</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/drive-detail-panel.png" alt="Panel detail file"><br>
      <sub><b>Panel detail & deskripsi file</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/drive-list-dark.png" alt="Tampilan daftar mode gelap"><br>
      <sub><b>Tampilan daftar — mode gelap</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/editor-markdown-dark.png" alt="Editor Markdown"><br>
      <sub><b>Editor dokumen langsung di browser</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/preview-image.png" alt="Pratinjau gambar"><br>
      <sub><b>Pratinjau gambar</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/public-share.png" alt="Halaman berbagi publik"><br>
      <sub><b>Halaman tautan berbagi publik (<code>/s/:token</code>)</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/images/install-guide-pc.png" alt="Panduan pasang sendiri di aplikasi"><br>
      <sub><b>Panduan "Pasang Sendiri" di dalam aplikasi</b></sub>
    </td>
    <td align="center">
      <img src="docs/images/drive-grid-dark.png" alt="Tampilan grid mode gelap"><br>
      <sub><b>Tampilan grid — mode gelap</b></sub>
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

Pilih cara yang paling sesuai. Setelah berjalan, buka alamatnya di browser lalu klik **Daftar Akun** — akun pertama otomatis menjadi **admin**.

### 💻 Di PC / Laptop (Windows, macOS, Linux)

Cukup pasang [Node.js 18+](https://nodejs.org/), lalu:

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
npm start
```

Buka **http://localhost:3000**. Tidak perlu `npm install`.

➡️ Panduan lengkap (Windows/macOS/Linux, akses dari HP, auto-start, akses dari internet): **[docs/INSTALL-PC.md](./docs/INSTALL-PC.md)**

### 🐳 Dengan Docker (PC atau Server)

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
cp .env.example .env
docker compose up -d --build
```

Buka **http://IP-ANDA:3000**. Data tersimpan persisten di folder `./data`.

### 🖥️ Di Server / VPS Ubuntu-Debian (installer 1 perintah)

Memasang Node.js 20, user sistem, layanan **systemd**, dan **Nginx** reverse proxy sekaligus:

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
sudo bash deploy/install-vps.sh drive.domainanda.com   # atau tanpa domain: sudo bash deploy/install-vps.sh

# HTTPS gratis (setelah domain mengarah ke IP server)
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d drive.domainanda.com
```

➡️ Panduan lengkap (Docker, systemd manual, Nginx/Caddy, Cloudflare Tunnel, backup, update): **[docs/INSTALL-SERVER.md](./docs/INSTALL-SERVER.md)**

### Mana yang cocok untuk saya?

| Kebutuhan | Rekomendasi |
| --------- | ----------- |
| Coba-coba / pemakaian pribadi di laptop | 💻 `npm start` |
| Cloud rumahan / kantor kecil di jaringan lokal | 💻 PC + PM2, atau 🐳 Docker |
| Server publik dengan domain & HTTPS | 🖥️ Installer VPS + Certbot |
| NAS (Synology, QNAP, Unraid, CasaOS) | 🐳 Docker |
| PC rumah tanpa IP publik tapi ingin diakses dari luar | 💻/🐳 + Cloudflare Tunnel / Tailscale |

---

## ⚙️ Konfigurasi

Salin `.env.example` menjadi `.env` lalu sesuaikan. Semua variabel bersifat opsional.

| Variabel | Default | Deskripsi |
| -------- | ------- | --------- |
| `PORT` | `3000` | Port HTTP server |
| `HOST` | `0.0.0.0` | Alamat bind (`127.0.0.1` jika di balik Nginx) |
| `DATA_DIR` | `./data` | Lokasi database metadata & file unggahan |
| `JWT_SECRET` | *(otomatis)* | Kunci token login. Kosong = dibuat otomatis di `data/.jwt_secret` |
| `DEFAULT_QUOTA_MB` | `5120` | Kuota per pengguna baru (MB) — `5120` = 5 GB |
| `MAX_UPLOAD_MB` | `1024` | Batas ukuran per file (MB) — `1024` = 1 GB |
| `ALLOW_REGISTRATION` | `true` | Ubah ke `false` setelah akun admin dibuat untuk server pribadi |

> [!IMPORTANT]
> Jika AwanDrive dapat diakses dari internet: gunakan **HTTPS**, isi `JWT_SECRET` dengan string acak panjang, dan set `ALLOW_REGISTRATION=false` setelah akun Anda dibuat. Lihat [SECURITY.md](./SECURITY.md).

---

## 💾 Backup

Semua data ada di satu folder — `data/` (atau sesuai `DATA_DIR`):

```text
data/
├── db.json        # metadata pengguna, folder & file
├── .jwt_secret    # kunci sesi (jika JWT_SECRET kosong)
└── uploads/       # file fisik
```

Salin folder tersebut secara berkala untuk backup. Contoh backup otomatis harian ada di [INSTALL-SERVER.md → Backup & Restore](./docs/INSTALL-SERVER.md#backup--restore).

---

## 🔌 REST API Singkat

Semua endpoint `/api/*` (kecuali auth & health) memerlukan header `Authorization: Bearer <token>`.

| Metode | Endpoint | Fungsi |
| ------ | -------- | ------ |
| `GET` | `/api/health` | Status server |
| `POST` | `/api/auth/register` · `/api/auth/login` | Daftar / masuk → mendapatkan token |
| `GET` | `/api/auth/me` | Info akun & pemakaian kuota |
| `GET` | `/api/items` | Daftar semua file & folder milik pengguna |
| `POST` | `/api/folders` | Buat folder |
| `POST` | `/api/docs` | Buat dokumen teks |
| `POST` | `/api/files/upload` | Unggah file (body biner, header `X-File-Name`, `X-Parent-Id`) |
| `GET` / `PUT` | `/api/files/:id/content` | Unduh/stream (mendukung `Range`) / simpan isi teks |
| `PATCH` / `DELETE` | `/api/items/:id` | Ubah nama, pindah, bintang, sampah, bagikan / hapus permanen |
| `DELETE` | `/api/trash` | Kosongkan Sampah |
| `GET` | `/s/:token` · `/s/:token/download` | Halaman & unduhan tautan publik |

Contoh unggah via `curl`:

```bash
TOKEN=$(curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@contoh.id","password":"rahasia123"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')

curl -X POST http://localhost:3000/api/files/upload \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-File-Name: laporan.pdf" \
  -H "Content-Type: application/pdf" \
  --data-binary @laporan.pdf
```

---

## 🗂️ Struktur Proyek

```text
awandrive/
├── src/
│   ├── server.js        # HTTP server, REST API, streaming upload/download, halaman berbagi /s/:token
│   ├── db.js            # Penyimpanan metadata JSON atomik (tulis-temp-lalu-rename)
│   ├── auth.js          # Hash password scrypt & token JWT HS256
│   └── config.js        # Pembaca .env & pengelola secret
├── public/
│   ├── index.html       # Antarmuka web (Tailwind CSS + Lucide icons via CDN)
│   └── app.js           # Logika aplikasi frontend
├── deploy/
│   ├── install-vps.sh       # Installer otomatis Ubuntu/Debian (systemd + Nginx)
│   ├── awandrive.service    # Unit systemd
│   ├── nginx.conf.example   # Contoh reverse proxy Nginx
│   └── docker-entrypoint.sh # Entrypoint Docker (perbaiki izin folder data)
├── docs/
│   ├── INSTALL-PC.md        # Panduan instalasi di PC / laptop
│   ├── INSTALL-SERVER.md    # Panduan instalasi di server / VPS
│   └── images/              # Tangkapan layar
├── tests/api.test.js    # Uji integrasi (npm test)
├── Dockerfile · docker-compose.yml · .env.example
└── LICENSE · SECURITY.md · CONTRIBUTING.md
```

---

## 🧑‍💻 Pengembangan

```bash
npm run dev    # jalankan dengan auto-reload (node --watch)
npm test       # jalankan uji integrasi
```

Kontribusi sangat diterima! Baca [CONTRIBUTING.md](./CONTRIBUTING.md) sebelum membuat *pull request*.

---

## 📄 Lisensi

Dirilis di bawah [MIT License](./LICENSE) — bebas digunakan, dimodifikasi, dan di-*hosting* untuk keperluan pribadi, komunitas, maupun komersial.

<div align="center">
<sub>Dibuat dengan ❤️ untuk komunitas self-hosting Indonesia.</sub>
</div>
