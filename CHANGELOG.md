# Changelog

## [2.0.0] - 2026-12-17

Rilis besar: backend ditulis ulang dengan Rust dan antarmuka didesain ulang total.

### Performa
- Backend Rust (axum + tokio + SQLite) dalam **satu file biner ±3,5 MB** — frontend sudah tertanam di dalamnya.
- RAM saat berjalan **±5–12 MB** (v1 Node.js: 54 MB idle, 300+ MB saat membuka daftar file besar).
- Daftar file 13× lebih cepat dan 16× lebih kecil: isi dokumen tidak lagi ikut dikirim; cukup cuplikan 200 karakter.
- Tanpa Tailwind/Lucide dari CDN: CSS & ikon lokal (±25 KB gzip), tidak ada kompilasi CSS di browser.
- Metadata di SQLite (WAL) dengan indeks, bukan menulis ulang `db.json` setiap perubahan.

### Keamanan
- Perbaikan **stored XSS**: file HTML/SVG yang diunggah tidak pernah lagi dieksekusi di origin aplikasi; jenis MIME ditentukan server dan semua konten pengguna dikirim dengan `Content-Security-Policy: sandbox`.
- Sesi memakai cookie `HttpOnly; SameSite=Strict` yang disimpan di server (bisa dicabut), bukan token di `localStorage`/URL.
- Perlindungan CSRF berbasis Origin/Sec-Fetch-Site, pembatasan percobaan login, CSP ketat, `X-Frame-Options`, `Referrer-Policy`.
- Password di-hash dengan **Argon2id**; hash scrypt v1 tetap diterima lalu di-upgrade otomatis.
- Tautan berbagi bisa diberi masa berlaku dan dibuat ulang (tautan lama langsung mati).
- Unit systemd dengan sandboxing ketat; installer memverifikasi checksum SHA-256.

### Fitur & UX
- Desain baru yang lebih lega dan nyaman: tema Sistem/Terang/Gelap, kepadatan Nyaman/Ringkas, responsif penuh di HP.
- Seleksi banyak item (klik, Ctrl/⌘, Shift, seret) dengan bilah aksi massal; menu klik-kanan.
- Seret item ke folder/breadcrumb untuk memindahkan; seret file atau folder dari komputer untuk mengunggah.
- Antrean unggah per file dengan progres & tombol batal.
- Pratinjau gambar/video/audio/PDF/teks dengan navigasi sebelumnya/berikutnya; editor dengan `Ctrl/⌘+S`; pratinjau Markdown.
- Pencarian isi dokumen di server; pintasan keyboard lengkap (`?`).
- Setelan akun: ganti nama, ganti kata sandi, daftar sesi aktif, keluarkan perangkat lain.
- Panel admin: tambah pengguna, atur kuota, peran, nonaktifkan, reset kata sandi, hapus.
- Sampah dikosongkan otomatis setelah 30 hari (bisa diatur).

### Migrasi dari v1
- Data v1 (`data/db.json` + `data/uploads`) diimpor otomatis saat pertama kali dijalankan. Akun, file, bintang, dan tautan berbagi tetap utuh.
- `JWT_SECRET` tidak lagi digunakan dan aman dihapus.

## [1.0.0] - 2026-12-16
- Rilis awal (Node.js).
