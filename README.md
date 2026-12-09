# Kantor Cuaca — Web

Dashboard prakiraan cuaca live untuk Sukoharjo, Kota Yogyakarta, dan Kota
Magelang (plus pencarian lokasi lain). Versi web mandiri dari dashboard
Kantor Cuaca — siap di-push ke GitHub dan di-deploy ke Vercel.

## Sumber data (live, tanpa API key, tanpa database)

| Data | Sumber | Keterangan |
|---|---|---|
| Peluang hujan % | Open-Meteo `best_match` | **Satu model saja** — ditampilkan apa adanya dan selalu diberi label "Open-Meteo". % **tidak** dirata-ratakan antar-model. |
| Jumlah hujan (mm) | Open-Meteo, 5 model: ECMWF, GFS, ICON, JMA, MET Norway | **Median** per jam (bukan rata-rata). Kesepakatan = jumlah model yang memberi hujan ≥ 0,1 mm. |
| Suhu & prakiraan harian | Open-Meteo `best_match` | |
| Prakiraan resmi per 3 jam | BMKG `api.bmkg.go.id/publik/prakiraan-cuaca` | Kategori (Hujan Ringan/Sedang/…) + mm per 3 jam. BMKG **tidak mengeluarkan %**. Hanya untuk Sukoharjo (33.11.04.1012), Yogyakarta (34.71.10.1001), Magelang (33.71.03.1004). |
| Radar hujan live | Windy embed (animasi 1 jam terakhir) | Muat ulang otomatis tiap 10 menit + tombol manual. Umpan radar Indonesia ke pihak ketiga sering kosong — peta kosong **bukan berarti tidak ada hujan**. Radar resmi BMKG hanya di aplikasi Info BMKG. |
| Pencarian lokasi | Open-Meteo Geocoding API | |

Semua data diambil **live saat halaman dibuka** lewat API route Next.js
(`app/api/forecast` dan `app/api/search`) yang mem-proxy Open-Meteo/BMKG.
Tidak ada database, tidak ada cron, tidak ada API key.

## Menjalankan lokal

```bash
npm install
npm run dev      # buka http://localhost:3000
npm run build    # cek build produksi
npm start        # jalankan hasil build
```

## Deploy ke Vercel (akun pribadi)

1. Push repo ini ke GitHub pribadi (mis. `PerlXHI/kantor-cuaca-web`).
2. Di Vercel (akun pribadi / tim pribadi): **Add New → Project → Import**
   repo tersebut. Framework terdeteksi otomatis sebagai **Next.js**.
3. Tidak perlu environment variable. Klik **Deploy**.

Setiap push ke `main` akan men-deploy otomatis.

## Struktur

```
app/
  layout.js            # shell HTML + metadata
  globals.css          # seluruh styling (tanpa framework CSS)
  page.js              # dashboard (client component): vonis, radar,
                       #   grafik + tabel per jam, rincian per model,
                       #   harian 4 hari, BMKG, teknik baca
  api/
    forecast/route.js  # proxy Open-Meteo (best + 5 model) & BMKG;
                       #   hitung median mm + kesepakatan model
    search/route.js    # proxy geocoding Open-Meteo
```

## Catatan kejujuran data

- % hujan adalah probabilitas **satu model Open-Meteo**. Yang konsensus
  antar-model hanya jumlah hujan (mm, median). Jangan menulis bahwa %
  adalah rata-rata konsensus — itu tidak benar.
- Model prakiraan di Indonesia sering menampilkan hujan 1–3 jam lebih dini
  dan terlalu sering gerimis; vonis di halaman sudah mencantumkan catatan ini.
- Radar Windy mengandalkan umpan pihak ketiga yang untuk Indonesia sering
  kosong; selalu cek juga prakiraan BMKG dan kondisi di luar.
