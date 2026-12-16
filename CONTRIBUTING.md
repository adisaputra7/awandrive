# Panduan Kontribusi ke AwanDrive

Terima kasih telah berpartisipasi dalam pengembangan **AwanDrive**! Proyek ini bersifat open-source di bawah lisensi MIT agar siapa pun dapat mengelola penyimpanan cloud mandiri (*self-hosted*) di VPS masing-masing dengan ringan dan aman.

## Cara Berkontribusi

1. **Fork** repositori ini ke akun GitHub Anda.
2. Buat *branch* fitur atau perbaikan bug:
   ```bash
   git checkout -b feat/nama-fitur
   ```
3. Jalankan pengujian otomatis untuk memastikan seluruh endpoint API berfungsi normal:
   ```bash
   npm test
   ```
4. Buat *commit* dengan pesan yang jelas dan ajukan **Pull Request**.

## Prinsip Desain AwanDrive

- **Zero Native Build Dependencies**: Backend tetap menggunakan modul standar Node.js 18+ agar dapat dijalankan langsung di VPS berspesifikasi kecil (512 MB RAM) maupun container Alpine Linux tanpa kegagalan kompilasi C++.
- **Streaming I/O**: Unggah dan unduh file selalu dialirkan (*streamed*) langsung ke disk tanpa membebani memori RAM server.
- **Keamanan Utama**: Jangan pernah menyimpan kredensial mentah; gunakan *timing-safe comparison* dan cegah *path traversal* pada setiap operasi file.
