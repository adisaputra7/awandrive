# Kebijakan Keamanan

## Versi yang didukung

| Versi | Status |
| ----- | ------ |
| 2.x   | ✅ Didukung aktif |
| 1.x   | ❌ Tidak didukung — segera perbarui (lihat CHANGELOG, v1 memiliki celah stored XSS) |

## Desain keamanan AwanDrive 2

| Lapisan | Perlindungan |
| ------- | ------------ |
| Bahasa | Rust (aman memori), tanpa `unsafe` di kode aplikasi |
| Password | Argon2id (m = 19 MiB, t = 2, p = 1), dijalankan di thread pool terbatas agar tidak bisa dipakai untuk DoS memori |
| Sesi | Token acak 256-bit; hanya hash SHA-256 yang disimpan di database; cookie `HttpOnly; SameSite=Strict` (+ `Secure` di HTTPS); dapat dicabut (logout, ganti password, "keluarkan perangkat lain", admin menonaktifkan akun) |
| CSRF | Cookie SameSite=Strict + pemeriksaan header `Origin` / `Sec-Fetch-Site` pada setiap request yang mengubah data |
| Brute force | Pembatasan percobaan login & pendaftaran per IP (IPv6 per /64) dan per email (jendela 15 menit); memori pembatas dibatasi agar tidak bisa dibanjiri |
| IP klien di balik proxy | Hanya entri `X-Forwarded-For` yang ditambahkan proxy Anda sendiri yang dipercaya (dihitung dari kanan, sesuai `TRUST_PROXY`); `X-Real-IP` dan entri buatan klien diabaikan |
| Konten pengguna | Jenis MIME ditentukan server dari ekstensi (tidak percaya klien); HTML/JS/SVG tidak pernah dieksekusi di origin aplikasi; semua respons file memakai `Content-Security-Policy: sandbox`, `nosniff`, dan `Content-Disposition` yang aman |
| Aplikasi web | CSP ketat (`script-src 'self'`, tanpa CDN pihak ketiga), `X-Frame-Options: DENY`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, HSTS saat diakses lewat HTTPS |
| Kuota & integritas | Kuota diperiksa secara atomik saat file disimpan (unggahan paralel tidak bisa melampauinya); dokumen disimpan atomik (file sementara + `fsync` + rename) dengan deteksi konflik edit; thumbnail divalidasi dari *magic bytes* (JPEG/PNG/WebP) dan dikirim dengan CSP sandbox |
| Ketahanan server | Batas waktu header HTTP 20 detik (anti-slowloris), maks. 1024 koneksi, unggahan macet diputus setelah 2 menit, pencarian & daftar file dibatasi jumlah paralelnya, shutdown bertahap |
| File system | Nama file disanitasi; file fisik disimpan dengan nama acak; tidak ada path traversal |
| Tautan berbagi | Token acak 144-bit, bisa diberi masa berlaku dan dibuat ulang kapan saja; otomatis nonaktif bila item atau salah satu folder induknya ada di Sampah, atau akun pemilik dinonaktifkan; penelusuran subfolder tidak pernah bisa keluar dari folder yang dibagikan |
| Server | Unit systemd dengan `ProtectSystem=strict`, `NoNewPrivileges`, `MemoryDenyWriteExecute`, filter syscall, tanpa capability; container Docker berjalan sebagai user non-root |
| Distribusi | Installer memverifikasi checksum SHA-256 biner rilis |

## Praktik terbaik saat self-hosting

1. **Gunakan HTTPS** bila AwanDrive dapat diakses dari internet (installer dengan domain memasang Caddy + Let's Encrypt otomatis).
2. Setelah akun admin dibuat, set `ALLOW_REGISTRATION=false`. Tambahkan pengguna lewat **Setelan → Pengguna**.
3. Jika di balik reverse proxy, set `TRUST_PROXY=true` dan `HOST=127.0.0.1` agar rate limiting memakai IP asli klien dan port aplikasi tidak terbuka langsung. Bila ada dua proxy berantai (mis. Cloudflare dengan awan oranye → Nginx/Caddy), set `TRUST_PROXY=2`. Jangan aktifkan `TRUST_PROXY` bila AwanDrive diakses langsung tanpa proxy: klien bisa memalsukan IP-nya.
4. Batasi akses folder data: `chmod 750 /opt/awandrive/data` (installer melakukannya otomatis).
5. Lakukan backup rutin folder `data/` dan simpan di lokasi lain.
6. Selalu jalankan versi terbaru — menjalankan ulang installer akan memperbarui biner.

## Melaporkan celah keamanan

Mohon **jangan** membuka Issue publik. Gunakan fitur **GitHub Security Advisories** ("Report a vulnerability") di tab *Security* repositori ini. Sertakan langkah reproduksi dan dampak yang Anda temukan. Kami akan merespons secepatnya.
