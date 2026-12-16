# Panduan Instalasi di PC / Laptop Sendiri

Panduan ini untuk Anda yang ingin menjalankan **AwanDrive** di komputer pribadi — **Windows**, **macOS**, atau **Linux** — misalnya sebagai *cloud* rumahan, penyimpanan file kantor kecil di jaringan lokal (LAN), atau sekadar mencoba sebelum dipasang di server.

> [!TIP]
> AwanDrive **tidak punya dependensi eksternal**. Anda tidak perlu menjalankan `npm install` — cukup Node.js 18 atau lebih baru.

**Daftar isi**

- [Persyaratan](#persyaratan)
- [Windows](#windows)
- [macOS](#macos)
- [Linux (Ubuntu / Debian / Fedora / Arch)](#linux-ubuntu--debian--fedora--arch)
- [Alternatif: Docker Desktop](#alternatif-docker-desktop)
- [Akses dari HP / Laptop Lain di Jaringan yang Sama](#akses-dari-hp--laptop-lain-di-jaringan-yang-sama)
- [Menjalankan Otomatis Saat Komputer Menyala](#menjalankan-otomatis-saat-komputer-menyala)
- [Akses dari Internet Tanpa IP Publik](#akses-dari-internet-tanpa-ip-publik)
- [Pembaruan & Backup](#pembaruan--backup)
- [Pemecahan Masalah](#pemecahan-masalah)

---

## Persyaratan

| Komponen | Minimum | Catatan |
| -------- | ------- | ------- |
| Sistem operasi | Windows 10/11, macOS 12+, Linux 64-bit | Raspberry Pi OS (64-bit) juga bisa |
| Node.js | **18.x atau lebih baru** (disarankan versi LTS terbaru) | Unduh di [nodejs.org](https://nodejs.org/) |
| RAM | 256 MB kosong | Unggahan dialirkan (*streaming*) langsung ke disk |
| Disk | Sesuai kebutuhan file Anda | File tersimpan di folder `data/` |
| Git | Opsional | Bisa juga unduh ZIP dari GitHub |

---

## Windows

### 1. Pasang Node.js

1. Buka [nodejs.org](https://nodejs.org/) lalu unduh installer **LTS** (`.msi`).
2. Jalankan installer, klik **Next** sampai selesai (biarkan opsi *Add to PATH* tercentang).
3. Buka **PowerShell** atau **Command Prompt**, lalu cek:

   ```powershell
   node -v
   ```

   Pastikan muncul `v18.x.x` atau lebih tinggi.

   Alternatif dengan **winget**:

   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```

### 2. Unduh AwanDrive

**Dengan Git:**

```powershell
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
```

**Tanpa Git:** buka https://github.com/adisaputra7/awandrive → tombol hijau **Code** → **Download ZIP**, ekstrak, lalu buka folder hasil ekstrak di PowerShell (klik kanan di folder → *Open in Terminal*).

### 3. (Opsional) Salin file konfigurasi

```powershell
copy .env.example .env
```

Buka `.env` dengan Notepad bila ingin mengubah port, kuota, atau batas unggah. Tanpa `.env` pun aplikasi tetap jalan dengan pengaturan bawaan.

### 4. Jalankan

```powershell
npm start
```

Jika berhasil, akan muncul:

```text
====================================================
 AwanDrive Self-Hosted Cloud Server Aktif!
 URL Lokal : http://0.0.0.0:3000
 Data Dir  : C:\Users\Anda\awandrive\data
====================================================
```

Buka browser ke **http://localhost:3000**, klik **Daftar Akun**, dan buat akun pertama — akun ini otomatis menjadi **admin**.

> [!NOTE]
> Saat pertama kali dijalankan, Windows Defender Firewall mungkin menanyakan izin akses jaringan untuk Node.js. Pilih **Private networks** jika ingin AwanDrive bisa diakses dari HP/laptop lain di Wi‑Fi rumah.

Untuk menghentikan server, tekan `Ctrl + C` di jendela terminal.

---

## macOS

### 1. Pasang Node.js

Pilih salah satu:

```bash
# Dengan Homebrew (disarankan)
brew install node

# Atau unduh installer .pkg dari https://nodejs.org/
```

Cek versinya:

```bash
node -v
```

### 2. Unduh & jalankan

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
cp .env.example .env      # opsional
npm start
```

Buka **http://localhost:3000** lalu daftarkan akun admin pertama.

> [!NOTE]
> macOS mungkin menampilkan dialog *"Do you want the application node to accept incoming network connections?"* — pilih **Allow** agar bisa diakses dari perangkat lain di jaringan lokal.

---

## Linux (Ubuntu / Debian / Fedora / Arch)

### 1. Pasang Node.js

```bash
# Ubuntu / Debian (Node.js 20 LTS dari NodeSource)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git

# Fedora
sudo dnf install -y nodejs git

# Arch / Manjaro
sudo pacman -S nodejs npm git
```

### 2. Unduh & jalankan

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
cp .env.example .env      # opsional
npm start
```

Buka **http://localhost:3000**.

> [!TIP]
> Ingin AwanDrive jalan permanen di Linux (auto-start saat boot)? Gunakan installer systemd di [INSTALL-SERVER.md](./INSTALL-SERVER.md#opsi-b--installer-otomatis-ubuntu--debian) — skrip yang sama juga bekerja di PC desktop Ubuntu/Debian.

---

## Alternatif: Docker Desktop

Jika Anda sudah memakai [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows/macOS) atau Docker Engine (Linux):

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
cp .env.example .env          # Windows PowerShell: copy .env.example .env
docker compose up -d --build
```

Buka **http://localhost:3000**. Data tersimpan di folder `./data` di dalam folder proyek.

Perintah berguna:

```bash
docker compose logs -f        # melihat log
docker compose down           # menghentikan
docker compose up -d --build  # menjalankan ulang setelah update kode
```

---

## Akses dari HP / Laptop Lain di Jaringan yang Sama

Secara bawaan AwanDrive mendengarkan di `HOST=0.0.0.0`, artinya bisa diakses dari perangkat lain di Wi‑Fi/LAN yang sama.

1. Cari alamat IP lokal komputer Anda:

   | OS | Perintah |
   | -- | -------- |
   | Windows | `ipconfig` → lihat **IPv4 Address** (mis. `192.168.1.10`) |
   | macOS | `ipconfig getifaddr en0` |
   | Linux | `hostname -I` |

2. Dari HP atau laptop lain, buka `http://192.168.1.10:3000` (ganti dengan IP Anda).

3. Jika tidak bisa terbuka, pastikan firewall mengizinkan port `3000`:

   ```powershell
   # Windows (PowerShell sebagai Administrator)
   New-NetFirewallRule -DisplayName "AwanDrive" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
   ```

   ```bash
   # Ubuntu dengan UFW
   sudo ufw allow 3000/tcp
   ```

> [!IMPORTANT]
> Jika hanya ingin diakses dari komputer itu sendiri, ubah `HOST=127.0.0.1` di file `.env`.

---

## Menjalankan Otomatis Saat Komputer Menyala

### Windows — dengan PM2

```powershell
npm install -g pm2 pm2-windows-startup
cd C:\path\ke\awandrive
pm2 start src/server.js --name awandrive
pm2 save
pm2-startup install
```

### macOS — dengan PM2 atau launchd

```bash
npm install -g pm2
cd ~/awandrive
pm2 start src/server.js --name awandrive
pm2 save
pm2 startup        # jalankan perintah sudo yang ditampilkan
```

### Linux — dengan systemd

Gunakan skrip `sudo bash deploy/install-vps.sh` (lihat [INSTALL-SERVER.md](./INSTALL-SERVER.md)), atau PM2 seperti di atas.

> [!NOTE]
> PM2 menjalankan server dari folder proyek, sehingga file `.env` dan folder `data/` dibaca dari folder tersebut. Pastikan Anda `cd` ke folder AwanDrive sebelum `pm2 start`.

---

## Akses dari Internet Tanpa IP Publik

Kebanyakan koneksi internet rumahan tidak memiliki IP publik (CGNAT). Cara termudah agar AwanDrive di PC bisa diakses dari mana saja:

**Cloudflare Tunnel (gratis, otomatis HTTPS):**

```bash
# Uji cepat — mendapatkan URL acak *.trycloudflare.com
cloudflared tunnel --url http://localhost:3000
```

Untuk domain sendiri yang permanen, ikuti panduan di [INSTALL-SERVER.md → Cloudflare Tunnel](./INSTALL-SERVER.md#cloudflare-tunnel-tanpa-buka-port).

**Alternatif lain:** [Tailscale](https://tailscale.com/) (jaringan privat antar-perangkat Anda) — cukup pasang Tailscale di PC & HP, lalu akses `http://nama-pc:3000`.

> [!WARNING]
> Begitu AwanDrive bisa diakses dari internet, **segera** set `ALLOW_REGISTRATION=false` setelah akun admin dibuat, dan gunakan `JWT_SECRET` acak yang panjang. Lihat [SECURITY.md](../SECURITY.md).

---

## Pembaruan & Backup

### Memperbarui ke versi terbaru

```bash
cd awandrive
git pull
# lalu jalankan ulang: Ctrl+C → npm start  (atau: pm2 restart awandrive)
```

### Backup

Semua data ada di **satu folder**: `data/`

| Isi | Fungsi |
| --- | ------ |
| `data/db.json` | Metadata pengguna, folder, dan file |
| `data/uploads/` | File fisik hasil unggahan |
| `data/.jwt_secret` | Kunci sesi login (dibuat otomatis bila `JWT_SECRET` kosong) |

Cukup salin seluruh folder `data/` ke hard disk eksternal / cloud lain. Untuk memulihkan, letakkan kembali folder tersebut lalu jalankan ulang server.

---

## Pemecahan Masalah

| Masalah | Solusi |
| ------- | ------ |
| `'node' is not recognized` / `command not found: node` | Node.js belum terpasang atau terminal belum dibuka ulang setelah instalasi. |
| `Error: listen EADDRINUSE :::3000` | Port 3000 dipakai aplikasi lain. Ubah `PORT=3001` di `.env`. |
| Tampilan berantakan / ikon tidak muncul | Antarmuka memuat Tailwind CSS & ikon Lucide dari CDN — pastikan browser terhubung ke internet. |
| Tidak bisa diakses dari HP | Cek IP lokal, pastikan satu jaringan Wi‑Fi, dan izinkan port di firewall. |
| Lupa kata sandi admin | Hentikan server, buat akun baru dengan mengaktifkan `ALLOW_REGISTRATION=true`, atau hapus `data/db.json` (⚠️ menghapus seluruh metadata). |
| Unggahan gagal "melebihi batas" | Naikkan `MAX_UPLOAD_MB` atau `DEFAULT_QUOTA_MB` di `.env`, lalu jalankan ulang. |

Masih bermasalah? Buka [Issue di GitHub](https://github.com/adisaputra7/awandrive/issues).
