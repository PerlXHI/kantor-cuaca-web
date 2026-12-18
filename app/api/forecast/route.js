import { NextResponse } from "next/server";
import {
  buildInfoplazaFallback,
  fetchInfoplaza,
  publicInfoplaza,
} from "./infoplaza.mjs";
import { groupStats } from "../../verdict.mjs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const MODELS = [
  { key: "ecmwf_ifs", label: "ECMWF" },
  { key: "gfs_seamless", label: "GFS" },
  { key: "icon_seamless", label: "ICON" },
  { key: "jma_seamless", label: "JMA" },
  { key: "metno_seamless", label: "MET Norway" },
];

async function fetchJson(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// yr.no / MET Norway (Locationforecast 2.0, endpoint `complete`) — sumber
// PEMBANDING saja (Opsi A, §9.4): bukan input Vonis. Syarat ToS MET Norway:
// koordinat 4 desimal, User-Agent pengenal aplikasi, hormati header Expires
// (cache di memori — jangan fetch ulang sebelum kedaluwarsa). Bila gagal /
// 403, seksi pembanding disembunyikan (fallback §5); Vonis tidak ikut gagal.
// Catatan live 2026-12-09: untuk Jawa, API tidak mengembalikan
// probability_of_precipitation (hanya wilayah Nordik) — field itu diambil
// bila ada, null bila tidak ada.
const YRNO_UA = "PrediksiCuacaCuy/1.0 (prediksicuy.vercel.app)";
const yrnoCache = new Map(); // key "lat,lon" (4 desimal) -> { expiresAt, data }

async function fetchYrno(lat, lon, days) {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = yrnoCache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.data;
  const url =
    "https://api.met.no/weatherapi/locationforecast/2.0/complete" +
    `?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": YRNO_UA },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const expires = res.headers.get("expires");
    const parsed = expires ? Date.parse(expires) : NaN;
    const expiresAt = Number.isFinite(parsed)
      ? parsed
      : Date.now() + 30 * 60 * 1000;
    const until = Date.now() + days * 24 * 60 * 60 * 1000;
    const timeseries = (json.properties?.timeseries || [])
      .filter((t) => {
        const ms = Date.parse(t.time);
        return Number.isFinite(ms) && ms <= until;
      })
      .map((t) => ({
        time: t.time,
        temp: t.data?.instant?.details?.air_temperature ?? null,
        precip1h:
          t.data?.next_1_hours?.details?.precipitation_amount ?? null,
        prob1h:
          t.data?.next_1_hours?.details?.probability_of_precipitation ??
          null,
        precip6h:
          t.data?.next_6_hours?.details?.precipitation_amount ?? null,
        prob6h:
          t.data?.next_6_hours?.details?.probability_of_precipitation ??
          null,
        symbol:
          t.data?.next_1_hours?.summary?.symbol_code ??
          t.data?.next_6_hours?.summary?.symbol_code ??
          null,
      }));
    const data = {
      fetchedAt: new Date().toISOString(),
      expires: expires || null,
      timeseries,
    };
    if (yrnoCache.size > 50) yrnoCache.clear();
    yrnoCache.set(key, { expiresAt, data });
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// BMKG: ratakan struktur cuaca (array per hari -> array per 3 jam).
// Dipakai jalur normal dan jalur fallback Infoplaza.
function transformBmkg(bmkg) {
  if (!bmkg) return null;
  const lokasi = bmkg.lokasi || bmkg.data?.[0]?.lokasi || null;
  const flat = [];
  for (const day of bmkg.data || []) {
    for (const block of day.cuaca || []) {
      for (const item of block || []) {
        if (item) flat.push(item);
      }
    }
  }
  return {
    lokasi,
    cuaca: flat.map((c) => ({
      // Normalisasi ke format ISO ("T") agar perbandingan string
      // dengan nowLocal di client bekerja (" " < "T" secara leksikal).
      localDatetime: c.local_datetime
        ? String(c.local_datetime).replace(" ", "T")
        : null,
      utcDatetime: c.utc_datetime || null,
      temp: c.t ?? null,
      humidity: c.hu ?? null,
      windSpeed: c.ws ?? null,
      windDir: c.wd ?? null,
      rainMm: c.tp ?? null,
      category: c.weather_desc || null,
      categoryEn: c.weather_desc_en || null,
      image: c.image || null,
    })),
  };
}

// GET /api/forecast?lat=-7.68&lon=110.83&adm4=33.11.04.1012&days=4
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const lat = parseFloat(searchParams.get("lat") || "");
  const lon = parseFloat(searchParams.get("lon") || "");
  const adm4 = (searchParams.get("adm4") || "").trim() || null;
  const days = Math.min(
    Math.max(parseInt(searchParams.get("days") || "4", 10) || 4, 1),
    7,
  );
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return NextResponse.json(
      { error: "Parameter lat dan lon wajib diisi." },
      { status: 400 },
    );
  }

  const errors = {};
  const fetchedAt = new Date().toISOString();

  // 1) Open-Meteo best_match: prob %, suhu, hujan, harian.
  //    % hujan di sini adalah probabilitas model tunggal Open-Meteo
  //    (best_match) — BUKAN rata-rata antar-model.
  const bestUrl =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${lat}&longitude=${lon}` +
    "&hourly=temperature_2m,precipitation_probability,precipitation,weather_code" +
    "&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max" +
    `&timezone=auto&forecast_days=${days}`;
  // 2) Open-Meteo 5 model mentah: hanya jumlah hujan (mm) per jam.
  //    Agreement/median dihitung dari 4 kelompok independen (ECMWF/
  //    MET Norway satu kelompok) di app/verdict.mjs groupStats.
  const modelsUrl =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${lat}&longitude=${lon}` +
    "&hourly=precipitation" +
    "&models=ecmwf_ifs,gfs_seamless,icon_seamless,jma_seamless,metno_seamless" +
    `&timezone=auto&forecast_days=${days}`;
  // 3) BMKG resmi (bila ada kode adm4): kategori + mm per 3 jam. Tanpa %.
  const bmkgUrl = adm4
    ? `https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=${encodeURIComponent(adm4)}`
    : null;

  const [best, models, bmkg, yrno, infoplazaResult] = await Promise.all([
    fetchJson(bestUrl).catch((e) => {
      errors.openmeteo = String(e.message || e);
      return null;
    }),
    fetchJson(modelsUrl).catch((e) => {
      errors.models = String(e.message || e);
      return null;
    }),
    bmkgUrl
      ? fetchJson(bmkgUrl).catch((e) => {
          errors.bmkg = String(e.message || e);
          return null;
        })
      : Promise.resolve(null),
    fetchYrno(lat, lon, days).catch((e) => {
      errors.yrno = String(e.message || e);
      return null;
    }),
    // 4) Infoplaza: pembanding/fallback HANYA Magelang + Ngaglik
    //    (digate adm4 di modulnya). Key server-side dari env; tanpa
    //    env fitur nonaktif diam-diam. Kegagalannya tidak pernah
    //    menjatuhkan vonis utama — dicatat ringkas di log server
    //    tanpa secret, panelnya saja yang tidak tampil.
    fetchInfoplaza({ adm4, apiKey: process.env.INFOPLAZA_API_KEY }),
  ]);

  if (infoplazaResult.error) {
    console.error(`infoplaza: ${infoplazaResult.error}`);
  }
  const infoplaza = infoplazaResult.infoplaza;

  if (!best) {
    // Fallback nyata: Open-Meteo best_match gagal total, tetapi
    // Infoplaza hidup untuk Magelang/Ngaglik -> 200 berlabel
    // eksplisit, bukan 502 dan bukan menyamar konsensus 4 kelompok model.
    if (infoplaza) {
      return NextResponse.json(
        buildInfoplazaFallback({
          infoplaza,
          fetchedAt,
          bmkg: transformBmkg(bmkg),
          yrno,
          errors,
        }),
      );
    }
    return NextResponse.json(
      { error: "Gagal mengambil data Open-Meteo.", errors, fetchedAt },
      { status: 502 },
    );
  }

  // Gabungkan per jam: median mm + kesepakatan antar-model.
  const hours = [];
  const modelTimes = models?.hourly?.time || [];
  const modelByTime = new Map();
  modelTimes.forEach((t, i) => {
    const values = MODELS.map((m) => {
      const arr = models.hourly[`precipitation_${m.key}`];
      const v = Array.isArray(arr) ? arr[i] : null;
      return typeof v === "number" ? v : null;
    });
    modelByTime.set(t, values);
  });

  (best.hourly?.time || []).forEach((t, i) => {
    const perModel = modelByTime.get(t) || MODELS.map(() => null);
    const modelsObj = Object.fromEntries(
      MODELS.map((m, j) => [m.key, perModel[j]]),
    );
    // 4 kelompok independen: ECMWF utama, MET Norway fallback bila
    // ECMWF null; GFS, ICON, JMA. Tabel per-model tetap 5 kolom mentah.
    const { medianMm, agreement } = groupStats(modelsObj);
    hours.push({
      time: t,
      temp: best.hourly.temperature_2m?.[i] ?? null,
      // % hujan: Open-Meteo best_match (satu model), bukan konsensus.
      prob: best.hourly.precipitation_probability?.[i] ?? null,
      precipBest: best.hourly.precipitation?.[i] ?? null,
      weatherCode: best.hourly.weather_code?.[i] ?? null,
      models: modelsObj,
      // mm: MEDIAN 4 kelompok model independen, bukan rata-rata.
      medianMm,
      // Jumlah kelompok model (dari 4) yang memberi hujan >= 0,1 mm.
      agreement,
    });
  });

  const daily = (best.daily?.time || []).map((t, i) => ({
    date: t,
    tempMax: best.daily.temperature_2m_max?.[i] ?? null,
    tempMin: best.daily.temperature_2m_min?.[i] ?? null,
    precipSum: best.daily.precipitation_sum?.[i] ?? null,
    // % maks harian: Open-Meteo best_match, bukan konsensus.
    probMax: best.daily.precipitation_probability_max?.[i] ?? null,
  }));

  const bmkgOut = transformBmkg(bmkg);

  return NextResponse.json({
    fetchedAt,
    // Jam lokal di lokasi (wall-clock), untuk membandingkan dengan jam prakiraan.
    nowLocal: new Date(
      Date.now() + (best.utc_offset_seconds ?? 25200) * 1000,
    )
      .toISOString()
      .slice(0, 16),
    utcOffsetSeconds: best.utc_offset_seconds ?? 25200,
    timezone: best.timezone || "Asia/Jakarta",
    models: MODELS,
    hours,
    daily,
    bmkg: bmkgOut,
    yrno: yrno || null,
    // Aditif: field infoplaza hanya ada bila datanya ada (Magelang/
    // Ngaglik + key terpasang + fetch berhasil). Preset lain dan
    // keadaan tanpa key: bentuk respons persis seperti sebelumnya.
    ...(infoplaza ? { infoplaza: publicInfoplaza(infoplaza) } : {}),
    errors: Object.keys(errors).length ? errors : null,
  });
}
