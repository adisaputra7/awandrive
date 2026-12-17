# Panduan Kontribusi

Terima kasih telah ingin berkontribusi pada AwanDrive! 🎉

## Menyiapkan lingkungan pengembangan

Kebutuhan: [Rust](https://rustup.rs) (stable) dan Node.js 18+ (hanya untuk menjalankan uji integrasi).

```bash
git clone https://github.com/adisaputra7/awandrive.git
cd awandrive
cargo run                      # server di http://localhost:3000
```

### Mengembangkan frontend tanpa kompilasi ulang

Frontend (`public/`) tertanam di dalam biner. Saat mengubah HTML/CSS/JS, jalankan server dengan:

```bash
AWANDRIVE_DEV_ASSETS=./public cargo run
```

File di `public/` akan dibaca langsung dari disk — cukup muat ulang browser.

## Struktur kode

| Path | Isi |
| ---- | --- |
| `src/main.rs` | Runtime, router, server HTTP (batas koneksi, timeout header, shutdown bertahap), header keamanan, tugas pemeliharaan |
| `src/api.rs` | Handler REST API (auth, item, admin) |
| `src/files.rs` | Unggah streaming + reservasi kuota, unduh dengan Range/ETag, editor teks (deteksi konflik), thumbnail |
| `src/share.rs` | Halaman tautan publik `/s/{token}`, termasuk menelusuri subfolder |
| `src/auth.rs` | Argon2id, sesi cookie, CSRF, IP klien di balik proxy, rate limiting (memori terbatas) |
| `src/db.rs` | Skema & migrasi SQLite, query (termasuk rantai induk via CTE rekursif), impor data v1 |
| `src/mime.rs` | Deteksi jenis file (sisi server) |
| `src/util.rs` | Sanitasi nama, ID, error, respons JSON ber-gzip |
| `src/config.rs` · `src/assets.rs` | Pembaca `.env` · aset frontend tertanam |
| `public/` | `index.html`, `app.css` (design system), `app.js`, `icons.svg` |
| `tests/api.test.js` | Uji integrasi black-box terhadap biner |

## Sebelum membuat Pull Request

```bash
cargo fmt
cargo clippy --release -- -D warnings
cargo test
cargo build --release && node --test tests/api.test.js
```

## Prinsip

- **Ringan**: tanpa framework frontend, tanpa CDN, hindari dependensi baru kecuali benar-benar perlu.
- **Aman**: jangan pernah percaya input klien (nama file, MIME type, path); setiap respons berisi konten pengguna harus melalui `files::serve_file`.
- **Nyaman**: target sentuh ≥ 40 px, dukung keyboard, hormati `prefers-reduced-motion`, teks bahasa Indonesia yang jelas.
- Gunakan [Conventional Commits](https://www.conventionalcommits.org/id/) (`feat:`, `fix:`, `docs:` ...).
