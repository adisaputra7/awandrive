# Changelog

## [2.1.0] - 2026-12-17

Rilis pengerasan: menutup beberapa celah keamanan, membuat server lebih tahan beban dan hemat memori, serta menambah fitur yang paling sering dibutuhkan sehari-hari.

### Keamanan
- **Pembatasan login tidak bisa lagi diakali dengan header palsu.** Di balik proxy, IP klien kini diambil dari entri `X-Forwarded-For` paling kanan (yang ditambahkan proxy Anda), bukan `X-Real-IP` yang diteruskan apa adanya oleh Caddy. Sebelumnya 40 tebakan sandi dengan IP palsu tetap lolos; kini diblokir setelah 30. Alamat IPv6 dibatasi per prefiks /64. Untuk dua proxy berantai (mis. Cloudflare → Nginx) set `TRUST_PROXY=2`.
- **Tautan berbagi ikut mati bila folder induknya dibuang ke Sampah** atau akun pemiliknya dinonaktifkan, dan hidup kembali saat dipulihkan. Sebelumnya file di dalam folder yang sudah dibuang tetap bisa diunduh lewat tautannya.
- **Kuota tidak bisa dilampaui dengan unggahan paralel.** Ruang dipesan di awal unggahan dan diperiksa ulang secara atomik saat file disimpan (sebelumnya 12 MB bisa masuk ke kuota 10 MB).
- Perlindungan **slowloris**: header HTTP harus selesai dikirim dalam 20 detik, koneksi dibatasi 1024, dan unggahan yang macet lebih dari 2 menit diputus.
- Header **HSTS** dikirim otomatis saat diakses lewat HTTPS.
- Nilai kuota, ukuran unggahan, dan masa simpan Sampah dibatasi agar tidak bisa meluap (overflow); kedalaman folder dibatasi 64 tingkat.
- Menyimpan dokumen kini atomik (tulis ke file sementara + `fsync` + rename), sehingga isi lama tidak pernah setengah tertimpa bila server mati di tengah jalan.

### Stabilitas & memori
- Diukur dengan biner rilis (musl), 5.000 item, 50 permintaan daftar file sekaligus:

  | | 2.0.0 | 2.1.0 |
  | --- | --- | --- |
  | Puncak RAM | 110 MB | **23 MB** |
  | Latensi rata-rata `/api/items` | 83 ms | **21 ms** |
  | Ukuran respons `/api/items` | 2,7 MB | **196 KB** (gzip) |
  | Puncak RAM, 20 pencarian sekaligus | 34 MB | **11 MB** |

- Daftar file dikirim terkompresi gzip, diserialisasi di luar thread async, dan dibatasi 4 sekaligus agar lonjakan permintaan tidak melipatgandakan memori.
- Pencarian isi dokumen dibatasi 2 sekaligus dan berhenti bila klien membatalkan.
- Memori rate limiter dibatasi (maks. 20.000 kunci) sehingga banjir percobaan login tidak membuat RAM terus naik.
- Shutdown bertahap: saat `SIGTERM`, unduhan/unggahan yang berjalan diberi waktu 10 detik, lalu database di-checkpoint. Unit systemd memakai `LimitNOFILE=65536`; Docker Compose memakai `stop_grace_period: 20s`.
- Pemeliharaan berkala menjalankan `PRAGMA optimize` dan checkpoint WAL.
- Halaman tautan publik hanya membaca 8 KB pertama file teks untuk pratinjau dan menampilkan maksimal 1.000 item per folder.

### Fitur & UX
- **Thumbnail gambar**: dibuat oleh browser saat mengunggah (WebP 480 px, dengan cadangan JPEG untuk Safari; maks. 256 KB, biasanya hanya puluhan KB), sehingga tampilan grid tidak lagi mengunduh foto berukuran penuh. Gambar lama dibuatkan thumbnail otomatis saat pertama kali tampil.
- **Tombol Back browser/HP berfungsi**: folder dan menu punya URL sendiri (`#/folder/…`, `#/starred`, …), bisa di-bookmark dan bertahan saat reload. Back menutup dialog atau menu samping lebih dulu, bukan meninggalkan aplikasi.
- **Folder yang dibagikan bisa ditelusuri** hingga subfolder, lengkap dengan breadcrumb, tanpa pernah bisa keluar dari folder yang dibagikan.
- Halaman tautan publik mengikuti tema gelap sistem operasi.
- **Konflik edit terdeteksi**: bila dokumen sudah diubah di tab/perangkat lain, editor bertanya dulu sebelum menimpa.
- Unggahan yang gagal karena jaringan bisa **diulang** (per file atau sekaligus); antrean menampilkan progres total dan tetap ringan untuk ratusan file.
- Banner saat koneksi terputus; data dimuat ulang otomatis saat online kembali atau saat tab dibuka lagi setelah lama ditinggal.
- Aksi massal memperbarui tampilan secara lokal tanpa memuat ulang seluruh daftar; rendering daftar besar tidak lagi O(n²).
- Membintangi atau membagikan file tidak lagi mengubah tanggal "Terakhir diubah".
- Memulihkan item yang folder induknya masih di Sampah kini memindahkannya ke Drive Saya (sebelumnya item "hilang").

### API
- Baru: `GET`/`PUT /api/files/:id/thumb`, `GET /s/:token/d/:folderId`, `GET /s/:token/f/:fileId`.
- `PUT /api/files/:id/content` menerima `baseUpdatedAt` dan membalas `409` bila dokumen sudah berubah.
- `POST /api/items/bulk` kini mengembalikan `items` (item yang berubah), `removed`, dan `usedBytes`.
- Item memiliki kolom `hasThumb`. Skema database naik ke versi 2 (migrasi otomatis).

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
