# Panduan Instalasi di PC / Laptop Sendiri

Jalankan **AwanDrive** di komputer pribadi — **Windows**, **macOS**, atau **Linux** — sebagai cloud rumahan, penyimpanan file kantor kecil di jaringan lokal, atau sekadar mencoba sebelum dipasang di server.

> [!TIP]
> AwanDrive 2 hanyalah **satu file program (±3,5 MB)**. Tidak perlu memasang Node.js, database, atau apa pun. RAM yang dipakai hanya sekitar **5–15 MB**.

**Daftar isi**

- [Cara 1 — Unduh program siap pakai (paling mudah)](#cara-1--unduh-program-siap-pakai-paling-mudah)
  - [Windows](#windows)
  - [macOS](#macos)
  - [Linux](#linux)
- [Cara 2 — Docker Desktop](#cara-2--docker-desktop)
- [Cara 3 — Kompilasi dari kode sumber](#cara-3--kompilasi-dari-kode-sumber)
- [Langkah pertama setelah terpasang](#langkah-pertama-setelah-terpasang)
- [Akses dari HP / laptop lain di Wi-Fi yang sama](#akses-dari-hp--laptop-lain-di-wi-fi-yang-sama)
- [Menyala otomatis saat komputer hidup](#menyala-otomatis-saat-komputer-hidup)
- [Akses dari internet tanpa IP publik](#akses-dari-internet-tanpa-ip-publik)
- [Pengaturan, pembaruan & backup](#pengaturan-pembaruan--backup)
- [Pemecahan masalah](#pemecahan-masalah)

---

## Cara 1 — Unduh program siap pakai (paling mudah)

Buka halaman **[Releases](https://github.com/adisaputra7/awandrive/releases/latest)** lalu unduh file sesuai sistem Anda:

| Sistem | File |
| ------ | ---- |
| Windows 10/11 (64-bit) | `awandrive-x86_64-pc-windows-msvc.zip` |
| macOS Apple Silicon (M1/M2/M3/M4) | `awandrive-aarch64-apple-darwin.tar.gz` |
| macOS Intel | `awandrive-x86_64-apple-darwin.tar.gz` |
| Linux 64-bit (PC, server) | `awandrive-x86_64-unknown-linux-musl.tar.gz` |
| Linux ARM64 (Raspberry Pi 4/5 64-bit, STB armbian) | `awandrive-aarch64-unknown-linux-musl.tar.gz` |

### Windows

1. Ekstrak file `.zip` ke folder, misalnya `C:\AwanDrive`.
2. Klik dua kali **`awandrive.exe`**.
   - Jika muncul *"Windows protected your PC"*, klik **More info → Run anyway** (program belum ditandatangani digital).
   - Jika Windows Firewall bertanya, centang **Private networks** agar bisa diakses dari HP di Wi-Fi rumah.
3. Jendela hitam akan menampilkan:

   ```text
   ====================================================
    AwanDrive 2.0.0 aktif
    Buka      : http://localhost:3000
    Data      : C:\AwanDrive\data
   ====================================================
   ```

4. Buka **http://localhost:3000** di browser. Biarkan jendela hitam tetap terbuka selama AwanDrive dipakai (tutup jendela = server berhenti).

Lewat PowerShell juga bisa:

```powershell
cd C:\AwanDrive
.\awandrive.exe
```

### macOS

```bash
cd ~/Downloads
tar -xzf awandrive-aarch64-apple-darwin.tar.gz      # atau x86_64 untuk Mac Intel
mkdir -p ~/AwanDrive && mv awandrive ~/AwanDrive/
cd ~/AwanDrive
xattr -d com.apple.quarantine awandrive 2>/dev/null  # izinkan program yang diunduh dari internet
./awandrive
```

Buka **http://localhost:3000**. Jika macOS bertanya *"accept incoming network connections?"*, pilih **Allow**.

### Linux

```bash
curl -fsSLO https://github.com/adisaputra7/awandrive/releases/latest/download/awandrive-x86_64-unknown-linux-musl.tar.gz
tar -xzf awandrive-x86_64-unknown-linux-musl.tar.gz
mkdir -p ~/awandrive && mv awandrive ~/awandrive/ && cd ~/awandrive
./awandrive
```

Biner Linux bersifat *static* (musl), jadi berjalan di distro apa pun: Ubuntu, Debian, Fedora, Arch, Alpine, Raspberry Pi OS 64-bit, dll.

> [!TIP]
> Ingin AwanDrive berjalan permanen di Linux (otomatis menyala saat boot)? Gunakan installer di [INSTALL-SERVER.md](./INSTALL-SERVER.md) — cocok juga untuk PC desktop.

---

## Cara 2 — Docker Desktop

Jika sudah memakai [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows/macOS) atau Docker Engine (Linux):

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
docker compose up -d --build
```

Buka **http://localhost:3000**. Data tersimpan di folder `./data`. Image akhir hanya ±15 MB.

```bash
docker compose logs -f        # melihat log
docker compose down           # menghentikan
git pull && docker compose up -d --build   # memperbarui
```

---

## Cara 3 — Kompilasi dari kode sumber

Untuk pengembang atau arsitektur yang tidak tersedia di Releases.

1. Pasang Rust: https://rustup.rs (Windows: unduh `rustup-init.exe`; macOS/Linux: `curl https://sh.rustup.rs -sSf | sh`).
2. Kompilasi & jalankan:

   ```bash
   git clone https://github.com/adisaputra7/awandrive.git
   cd awandrive
   cargo build --release
   ./target/release/awandrive          # Windows: .\target\release\awandrive.exe
   ```

Kompilasi pertama memerlukan beberapa menit dan RAM ±1 GB; hasilnya satu file `awandrive` yang bisa disalin ke mana saja.

---

## Langkah pertama setelah terpasang

1. Buka AwanDrive di browser. Halaman **"Siapkan server Anda"** akan muncul.
2. Buat akun — **akun pertama otomatis menjadi administrator**.
3. Seret file dari komputer ke jendela browser untuk mengunggah, atau klik **Baru**.
4. Jika ada anggota keluarga/tim lain, tambahkan akun mereka lewat **Avatar → Kelola pengguna**, lalu tutup pendaftaran publik (`ALLOW_REGISTRATION=false`).
5. Tekan **`?`** untuk melihat semua pintasan keyboard.

<p align="center"><img src="images/login.png" alt="Halaman masuk" width="720"></p>

---

## Akses dari HP / laptop lain di Wi-Fi yang sama

Secara bawaan AwanDrive mendengarkan di `HOST=0.0.0.0`, artinya bisa dibuka dari perangkat lain di jaringan yang sama.

1. Cari alamat IP lokal komputer Anda:

   | OS | Perintah |
   | -- | -------- |
   | Windows | `ipconfig` → **IPv4 Address** (mis. `192.168.1.10`) |
   | macOS | `ipconfig getifaddr en0` |
   | Linux | `hostname -I` |

2. Dari HP, buka `http://192.168.1.10:3000`. Tampilan otomatis menyesuaikan layar HP.
3. Di HP, gunakan menu browser **"Tambahkan ke layar utama"** agar AwanDrive tampil seperti aplikasi.
4. Jika tidak bisa terbuka, izinkan port 3000 di firewall:

   ```powershell
   # Windows (PowerShell sebagai Administrator)
   New-NetFirewallRule -DisplayName "AwanDrive" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
   ```

   ```bash
   sudo ufw allow 3000/tcp    # Ubuntu
   ```

> [!IMPORTANT]
> Ingin hanya bisa diakses dari komputer itu sendiri? Buat file `.env` di folder AwanDrive berisi `HOST=127.0.0.1`.

---

## Menyala otomatis saat komputer hidup

### Windows — Task Scheduler

1. Buka **Task Scheduler** → **Create Basic Task…** → nama: `AwanDrive`.
2. Trigger: **When I log on** (atau *When the computer starts*).
3. Action: **Start a program** → Program: `C:\AwanDrive\awandrive.exe`, **Start in**: `C:\AwanDrive`.
4. Centang **Open the Properties dialog** → aktifkan **Run whether user is logged on or not** & **Hidden** agar tidak ada jendela.

### macOS — launchd

Buat file `~/Library/LaunchAgents/id.awandrive.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>id.awandrive</string>
  <key>ProgramArguments</key><array><string>/Users/NAMA_ANDA/AwanDrive/awandrive</string></array>
  <key>WorkingDirectory</key><string>/Users/NAMA_ANDA/AwanDrive</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
```

Lalu aktifkan: `launchctl load ~/Library/LaunchAgents/id.awandrive.plist`

### Linux — systemd

Gunakan installer: `curl -fsSL https://raw.githubusercontent.com/adisaputra7/awandrive/main/deploy/install.sh | sudo bash` (lihat [INSTALL-SERVER.md](./INSTALL-SERVER.md)).

---

## Akses dari internet tanpa IP publik

Kebanyakan internet rumahan tidak punya IP publik. Pilihan termudah:

**Tailscale (privat, gratis)** — pasang [Tailscale](https://tailscale.com/) di PC & HP, lalu buka `http://nama-pc:3000` dari mana saja. Hanya perangkat Anda yang bisa mengakses.

**Cloudflare Tunnel (publik, HTTPS otomatis)**:

```bash
cloudflared tunnel --url http://localhost:3000      # uji cepat: URL acak *.trycloudflare.com
```

Untuk domain permanen, lihat [INSTALL-SERVER.md → Cloudflare Tunnel](./INSTALL-SERVER.md#cloudflare-tunnel-tanpa-buka-port). Saat memakai tunnel, set `TRUST_PROXY=true` di `.env`.

> [!WARNING]
> Begitu AwanDrive bisa diakses dari internet, segera set `ALLOW_REGISTRATION=false` setelah akun admin dibuat. Lihat [SECURITY.md](../SECURITY.md).

---

## Pengaturan, pembaruan & backup

### Pengaturan

Buat file **`.env`** di folder tempat `awandrive` dijalankan (contoh lengkap: [`.env.example`](../.env.example)):

```ini
PORT=8080
DEFAULT_QUOTA_MB=20480
MAX_UPLOAD_MB=4096
ALLOW_REGISTRATION=false
```

Jalankan ulang AwanDrive setelah mengubah `.env`.

### Memperbarui

Unduh versi terbaru dari Releases dan timpa file `awandrive` / `awandrive.exe` yang lama. Data Anda tidak tersentuh.

### Backup

Semua data ada di **satu folder**: `data/`

| Isi | Fungsi |
| --- | ------ |
| `data/awandrive.db` (+ `-wal`, `-shm`) | Database akun, folder, file, sesi |
| `data/uploads/` | File fisik hasil unggahan |

Hentikan AwanDrive, lalu salin seluruh folder `data/` ke hard disk eksternal atau cloud lain. Untuk memulihkan, letakkan kembali folder tersebut.

> [!NOTE]
> Pengguna v1 (Node.js): cukup jalankan AwanDrive 2 di folder yang sama. File `data/db.json` lama diimpor otomatis — akun, file, dan tautan berbagi tetap utuh.

---

## Pemecahan masalah

| Masalah | Solusi |
| ------- | ------ |
| `tidak dapat membuka 0.0.0.0:3000: Address already in use` | Port 3000 dipakai aplikasi lain. Buat `.env` berisi `PORT=3001`. |
| Windows: jendela langsung tertutup | Jalankan lewat PowerShell (`.\awandrive.exe`) untuk melihat pesan error. |
| macOS: *"cannot be opened because the developer cannot be verified"* | Jalankan `xattr -d com.apple.quarantine awandrive`, atau klik kanan → **Open**. |
| Tidak bisa diakses dari HP | Pastikan satu Wi-Fi, gunakan IP lokal (bukan `localhost`), dan izinkan port di firewall. |
| Lupa kata sandi | Admin lain dapat mengatur ulang lewat **Kelola pengguna**. Jika satu-satunya admin, hubungi panduan di [INSTALL-SERVER.md → Pemecahan masalah](./INSTALL-SERVER.md#pemecahan-masalah). |
| Unggahan ditolak "melebihi batas" | Naikkan `MAX_UPLOAD_MB` di `.env`, atau kuota akun lewat **Kelola pengguna**. |

Masih bermasalah? Buka [Issue di GitHub](https://github.com/adisaputra7/awandrive/issues).
