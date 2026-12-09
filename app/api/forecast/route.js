import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const MODELS = [
  { key: "ecmwf_ifs", label: "ECMWF" },
  { key: "gfs_seamless", label: "GFS" },
  { key: "icon_seamless", label: "ICON" },
  { key: "jma_seamless", label: "JMA" },
  { key: "metno_seamless", label: "MET Norway" },
];

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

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
  // 2) Open-Meteo 5 model: hanya jumlah hujan (mm) per jam, untuk median.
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

  const [best, models, bmkg] = await Promise.all([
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
  ]);

  if (!best) {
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
    const known = perModel.filter((v) => v !== null);
    const medianMm = known.length ? median(known) : null;
    const agreement = perModel.filter((v) => v !== null && v >= 0.1).length;
    hours.push({
      time: t,
      temp: best.hourly.temperature_2m?.[i] ?? null,
      // % hujan: Open-Meteo best_match (satu model), bukan konsensus.
      prob: best.hourly.precipitation_probability?.[i] ?? null,
      precipBest: best.hourly.precipitation?.[i] ?? null,
      weatherCode: best.hourly.weather_code?.[i] ?? null,
      models: Object.fromEntries(MODELS.map((m, j) => [m.key, perModel[j]])),
      // mm: MEDIAN 5 model (konsensus), bukan rata-rata.
      medianMm,
      // Jumlah model (dari 5) yang memberi hujan >= 0,1 mm.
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

  // BMKG: ratakan struktur cuaca (array per hari -> array per 3 jam).
  let bmkgOut = null;
  if (bmkg) {
    const lokasi = bmkg.lokasi || bmkg.data?.[0]?.lokasi || null;
    const flat = [];
    for (const day of bmkg.data || []) {
      for (const block of day.cuaca || []) {
        for (const item of block || []) {
          if (item) flat.push(item);
        }
      }
    }
    bmkgOut = {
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
    errors: Object.keys(errors).length ? errors : null,
  });
}
