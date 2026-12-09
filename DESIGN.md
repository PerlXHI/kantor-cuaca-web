# DESIGN.md — Prediksi Cuaca Cuy

## Status

- Redesign UI selesai 2026-12-09, lolos finish review (verdict **ship**) setelah satu ronde perbaikan (5 item).
- Dasar prediksi **TIDAK berubah**: `buildVerdict`, `rainIntensity`, `wmoLabel`, `hourLabel`, `dayLabel` byte-identik dengan commit pra-redesign `c5f9c86a`; `app/api/*` tidak disentuh.

## Tokens

- Ground: paper `#F6EFE0`, paper-2 `#FCF8EC`, ink `#1B1611`, muted `#5C554A` (hanya di atas kertas, 6,4:1), hairline `#D8CDB2`, mustard `#E9A800`
- Kondisi: cerah `#F2C230`, berawan `#B7C2A6`, gerimis `#A9BFA9`, hujan `#8FAE9E`, lebat `#DD7A54` (hero + blok harian sama, `var(--terra)`)
- Bar per jam (pastel): 0 mm `#E4DAC0`, <2 `#BFD8B8`, 2–7 `#F2D38A`, 7–15 `#E8A583`, >15 `#DE8A7A` (skala sendiri + legenda)
- Alert: merah `#A31621` / deep `#7F0F1A` di atas krem `#FBEFE6` (6,9:1)
- Type: Oswald 600/700 (display, maks 6rem, tracking ≥ -0,02em), Barlow 400–700 (UI, angka tabular) — via `next/font/google` (subset latin + latin-ext, `display: swap`, variabel `--font-display`/`--font-sans` di `app/layout.js`); font diunduh saat build dan disajikan dari domain sendiri, tanpa dependensi runtime ke Google Fonts
- Radius: 6px untuk kontrol, 0 untuk bidang/blok; garis tinta 3px di atas tiap seksi

## Komponen

- Topbar: wordmark "PREDIKSI CUACA [CUY]" (CUY di blok mustard) + preset kota + pencarian + "Muat ulang" (satu baris di desktop)
- Hero: bidang full-bleed warna-kondisi + `SkyScene` SVG datar (matahari/awan/tetes/petir) + suhu raksasa + baris vonis + "Perlu payung?" + meta lokasi/waktu baca. Ilustrasi + latar ikut vonis hari ini saat hujan diprakirakan; hanya saat kering ikut kode cuaca jam berjalan. Petir di hero lebat berwarna krem (kuning kontrasnya buruk di atas terakota).
- Alert: banner merah-krem, hanya saat hujan lebat (jam terderas ≥ 7 mm atau BMKG "Lebat" 24 jam).
- Vonis: baris tipografis (label hari condensed + detail), tanpa kartu
- Harian: 4 blok warna per kondisi, glyph SVG + mm besar + suhu + peluang
- Per jam: bar pastel per intensitas + tabel beraturan + glyph kondisi; di HP semua 24 batang muat (flex, tanpa scroll), % hanya untuk jam hujan, label jam tiap 3 jam
- BMKG: tabel beraturan; badge tempat tanpa duplikasi (desa == kotkab tampil sekali)
- Cara baca: daftar berpeluru kotak mustard; Footer: sumber data
- States: hover mustard pada tombol/tautan, focus outline tinta 3px, loading/error/empty, seleksi mustard, scrollbar dan caret dari palet
- Gerak: satu momen (tetes hujan jatuh di hero), nonaktif bila `prefers-reduced-motion`

## Yang belum terverifikasi visual

- Hero/blok harian + banner saat kondisi "lebat" (belum ada hujan lebat saat verifikasi).
- Radar Windy di headless tampak gelap/kosong (artefak headless; sudah terverifikasi live di browser asli sebelumnya).
- Belum dicek di HP asli — hanya render headless 390px.
