# Kebijakan Keamanan (Security Policy)

## Versi yang Didukung

| Versi | Status Dukungan |
| ----- | --------------- |
| 1.0.x | Didukung aktif  |

## Praktik Keamanan Self-Hosted di VPS

1. Selalu jalankan AwanDrive di balik **HTTPS (TLS/SSL)** menggunakan Nginx + Certbot atau Cloudflare Tunnel.
2. Tetapkan `JWT_SECRET` acak minimal 64 karakter heksadesimal pada `.env`.
3. Jika VPS hanya dipakai pribadi/internal setelah akun pertama dibuat, ubah `ALLOW_REGISTRATION=false` pada `.env` agar publik tidak dapat mendaftarkan akun baru.
4. Pastikan folder `DATA_DIR` memiliki izin akses terbatas (`chmod 700`) hanya untuk user sistem `awandrive`.

## Melaporkan Celah Keamanan

Jika Anda menemukan celah keamanan, mohon jangan membuka Issue publik terlebih dahulu. Kirimkan laporan detail melalui fitur **GitHub Security Advisories** ("Report a vulnerability") pada tab *Security* repositori ini.
