// Infoplaza (server-side saja) — pembanding/fallback HANYA untuk Magelang
// dan Ngaglik. Key dibaca route dari process.env.INFOPLAZA_API_KEY dan
// diteruskan ke sini; key tidak pernah masuk respons client, log, atau
// pesan error. Tanpa key / gagal / timeout: fungsi ini mengembalikan
// infoplaza null dan halaman berjalan normal dari Open-Meteo+BMKG.
//
// Fakta API (uji CEO 2026-12-14): GET /v1/weather/forecast?lat=&lon=,
// header X-API-Key, 1 kredit/call, free 5.000 kredit/bulan. Respons
// {success, meta, data{location, timezone, currently, minutely (12x5
// menit), daypartly, hourly (48 jam mulai besok 00:00 WIB), daily (5)}}.
// precipProbability fraksi 0-1; hourly precipIntensity mm/jam; daily dan
// daypartly precipIntensity total mm per hari/periode (jumlah daypartly
// satu tanggal = total daily tanggal itu). Cloudflare memblokir
// User-Agent generik (403/1010) — UA deskriptif wajib.
//
// Cache: fetch Next revalidate 3600 detik. URL memakai koordinat kanonis
// per adm4 (bukan lat/lon dari query) supaya hanya ada 2 entri cache dan
// kredit maks ~2x24x31 = 1.488/bulan, di bawah kuota free. Di Next
// 14.2.18 revalidate eksplisit per-fetch tetap masuk Data Cache walau
// route force-dynamic (patch-fetch: revalidate > 0 = cacheable).

export const INFOPLAZA_TARGETS = {
  "33.71.03.1004": { name: "Magelang", lat: -7.4706, lon: 110.2178 },
  "34.04.12.2004": { name: "Ngaglik", lat: -7.70384, lon: 110.42703 },
};

const INFOPLAZA_UA =
  "PrediksiCuacaCuy/1.0 (+https://prediksicuy.vercel.app)";
const INFOPLAZA_TIMEOUT_MS = 8000;
export const INFOPLAZA_REVALIDATE_SECONDS = 3600;

function numOrNull(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

// Fraksi 0-1 -> persen bulat. Nilai di luar rentang dijepit, bukan
// ditebak sebagai persen yang sudah jadi.
function probPct(v) {
  const n = numOrNull(v);
  if (n == null) return null;
  return Math.round(Math.min(Math.max(n, 0), 1) * 100);
}

const formatters = new Map();
function epochToLocal(epochSec, timeZone) {
  const n = numOrNull(epochSec);
  if (n == null) return null;
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, fmt);
  }
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date(n * 1000)).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

function heaviestOf(hourly) {
  let best = null;
  for (const h of hourly) {
    if (h.mmPerHour == null) continue;
    if (!best || h.mmPerHour > best.mmPerHour) best = h;
  }
  return best
    ? {
        timeLocal: best.timeLocal,
        date: best.timeLocal.slice(0, 10),
        mmPerHour: best.mmPerHour,
        probPct: best.probPct,
        temp: best.temp,
      }
    : null;
}

// Normalisasi respons mentah Infoplaza menjadi struktur internal.
// Melempar Error generik (tanpa secret) bila bentuk respons tidak valid.
export function normalizeInfoplaza(json, nowMs = Date.now()) {
  const data = json && typeof json === "object" ? json.data : null;
  if (!data || typeof data !== "object" || json.success === false) {
    throw new Error("respons Infoplaza tidak valid");
  }
  const timeZone =
    typeof data.timezone === "string" && data.timezone
      ? data.timezone
      : "Asia/Jakarta";
  const nowLocal = epochToLocal(nowMs / 1000, timeZone);
  const todayStr = nowLocal.slice(0, 10);
  const tomorrowStr = addDays(todayStr, 1);

  const hourly = (Array.isArray(data.hourly) ? data.hourly : [])
    .map((h) => ({
      epoch: numOrNull(h?.time),
      timeLocal: epochToLocal(h?.time, timeZone),
      temp: numOrNull(h?.temperature),
      probPct: probPct(h?.precipProbability),
      mmPerHour: numOrNull(h?.precipIntensity),
    }))
    .filter((h) => h.timeLocal);

  const daily = (Array.isArray(data.daily) ? data.daily : [])
    .map((d) => {
      const local = epochToLocal(d?.time, timeZone);
      return {
        date: local ? local.slice(0, 10) : null,
        tempMax: numOrNull(d?.temperatureHigh),
        tempMin: numOrNull(d?.temperatureLow),
        // Total hujan sehari (mm/hari), BUKAN mm/jam.
        totalMm: numOrNull(d?.precipIntensity),
        probPct: probPct(d?.precipProbability),
      };
    })
    .filter((d) => d.date);

  const daypartly = (Array.isArray(data.daypartly) ? data.daypartly : [])
    .map((p) => {
      const local = epochToLocal(p?.time, timeZone);
      return {
        date: local ? local.slice(0, 10) : null,
        name: typeof p?.name === "string" ? p.name : null,
        // Total hujan per periode (mm), BUKAN mm/jam.
        totalMm: numOrNull(p?.precipIntensity),
        probPct: probPct(p?.precipProbability),
        temp: numOrNull(p?.temperature),
      };
    })
    .filter((p) => p.date && p.name);

  // Nowcast sejam ke depan dari minutely (slot 5 menit). Entri yang
  // sudah lewat (mis. respons cache) dibuang; bila semua lewat,
  // nowcast dinyatakan tidak tersedia, bukan diisi angka lama.
  const minutely = (Array.isArray(data.minutely) ? data.minutely : [])
    .map((m) => ({
      epoch: numOrNull(m?.time),
      timeLocal: epochToLocal(m?.time, timeZone),
      mmPerHour: numOrNull(m?.precipIntensity),
      probPct: probPct(m?.precipProbability),
    }))
    .filter((m) => m.timeLocal && m.epoch != null)
    .sort((a, b) => a.epoch - b.epoch);
  const upcoming = minutely
    .filter((m) => m.epoch * 1000 >= nowMs - 5 * 60 * 1000)
    .slice(0, 12);
  // Field precip yang hilang (null) TIDAK boleh dibaca 0/kering: maks
  // hanya atas nilai nyata, null bila semua hilang, dan nowcast hanya
  // available bila ada minimal satu nilai precip nyata. Total approx
  // null bila ada slot tanpa intensitas (jumlah parsial menyesatkan).
  const nowcastMm = upcoming
    .map((m) => m.mmPerHour)
    .filter((v) => v != null);
  const nowcastProb = upcoming
    .map((m) => m.probPct)
    .filter((v) => v != null);
  const nowcast =
    upcoming.length && (nowcastMm.length || nowcastProb.length)
      ? {
          available: true,
          fromLocal: upcoming[0].timeLocal,
          toLocal: epochToLocal(
            upcoming[upcoming.length - 1].epoch + 300,
            timeZone,
          ),
          maxMmPerHour: nowcastMm.length ? Math.max(...nowcastMm) : null,
          maxProbPct: nowcastProb.length ? Math.max(...nowcastProb) : null,
          // Intensitas mm/jam x durasi slot 5 menit = perkiraan total mm.
          totalMmApprox:
            nowcastMm.length === upcoming.length
              ? Math.round(
                  upcoming.reduce((s, m) => s + (m.mmPerHour * 5) / 60, 0) *
                    10,
                ) / 10
              : null,
          firstRainLocal:
            upcoming.find((m) => m.mmPerHour != null && m.mmPerHour >= 0.1)
              ?.timeLocal ?? null,
        }
      : { available: false };

  // Sisa sore-malam: daypartly evening hari ini + night bertanggal
  // besok (night dini hari setelah evening itu; jumlah daypartly satu
  // tanggal = total daily, jadi night besok adalah penutup malam ini).
  const tonightParts = [
    daypartly.find((p) => p.date === todayStr && p.name === "evening"),
    daypartly.find((p) => p.date === tomorrowStr && p.name === "night"),
  ].filter(Boolean);
  // Sama seperti nowcast: total/peluang yang hilang tetap null (belum
  // tersedia), bukan 0. Total hanya bila semua bagian punya nilai.
  const tonightProb = tonightParts
    .map((p) => p.probPct)
    .filter((v) => v != null);
  const tonight = tonightParts.length
    ? {
        totalMm: tonightParts.every((p) => p.totalMm != null)
          ? Math.round(
              tonightParts.reduce((s, p) => s + p.totalMm, 0) * 10,
            ) / 10
          : null,
        maxProbPct: tonightProb.length ? Math.max(...tonightProb) : null,
      }
    : null;

  const futureHourly = hourly.filter(
    (h) => h.epoch == null || h.epoch * 1000 >= nowMs - 60 * 60 * 1000,
  );

  return {
    source: "Infoplaza",
    locationName:
      typeof data.location === "string" && data.location
        ? data.location
        : null,
    latitude: numOrNull(data.latitude),
    longitude: numOrNull(data.longitude),
    timezone: timeZone,
    // Waktu data menurut Infoplaza (currently.time), untuk kejujuran
    // umur cache di panel — bukan waktu request kita.
    dataTimeLocal: epochToLocal(data.currently?.time, timeZone),
    currentlyTemp: numOrNull(data.currently?.temperature),
    nowcast,
    tonight,
    heaviest48h: heaviestOf(futureHourly),
    heaviestTomorrow: heaviestOf(
      hourly.filter((h) => h.timeLocal.slice(0, 10) === tomorrowStr),
    ),
    tomorrow: daily.find((d) => d.date === tomorrowStr) || null,
    hourly,
    daily,
    daypartly,
  };
}

// Bentuk yang boleh ke client: ringkasan panel saja, tanpa array mentah.
export function publicInfoplaza(infoplaza) {
  if (!infoplaza) return null;
  const { hourly, daily, daypartly, ...summary } = infoplaza;
  return summary;
}

function sanitizeError(error, apiKey) {
  if (error?.name === "AbortError") return "timeout";
  let message = String(error?.message || error || "gagal");
  if (apiKey) message = message.split(apiKey).join("[redacted]");
  return message.slice(0, 120);
}

// Ambil Infoplaza untuk adm4 yang berhak. Tidak pernah melempar:
// { infoplaza, error, skipped }. skipped = bukan 2 lokasi itu atau
// tidak ada key (fitur nonaktif diam-diam, nol panggilan).
export async function fetchInfoplaza({
  adm4,
  apiKey,
  fetchImpl = fetch,
  nowMs = Date.now(),
  timeoutMs = INFOPLAZA_TIMEOUT_MS,
} = {}) {
  // Gate kepemilikan eksplisit: lookup polos mewarisi prototype, jadi
  // adm4=constructor/toString/__proto__ harus TIDAK lolos (nol panggilan).
  const target =
    typeof adm4 === "string" && Object.hasOwn(INFOPLAZA_TARGETS, adm4)
      ? INFOPLAZA_TARGETS[adm4]
      : null;
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!target || !key) {
    return { infoplaza: null, error: null, skipped: true };
  }
  const url =
    "https://api.infoplaza.com/v1/weather/forecast" +
    `?lat=${target.lat}&lon=${target.lon}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        "X-API-Key": key,
        "User-Agent": INFOPLAZA_UA,
        Accept: "application/json",
      },
      next: { revalidate: INFOPLAZA_REVALIDATE_SECONDS },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const infoplaza = normalizeInfoplaza(await res.json(), nowMs);
    const usable =
      infoplaza.nowcast.available ||
      infoplaza.heaviest48h ||
      infoplaza.tomorrow ||
      infoplaza.daily.length > 0;
    if (!usable) throw new Error("data Infoplaza kosong");
    return { infoplaza, error: null, skipped: false };
  } catch (error) {
    return {
      infoplaza: null,
      error: sanitizeError(error, key),
      skipped: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

// Badan respons fallback saat Open-Meteo best_match gagal total tetapi
// Infoplaza hidup. Bentuk hours/daily dibuat kompatibel secara aditif,
// tetapi agreement/medianMm/models TIDAK dikarang: agreement dan
// medianMm null, models kosong, mm Infoplaza di field precipMmPerHour
// sendiri, dan penanda fallback eksplisit di level atas.
export function buildInfoplazaFallback({
  infoplaza,
  fetchedAt,
  nowMs = Date.now(),
  bmkg = null,
  yrno = null,
  errors = null,
}) {
  const timeZone = infoplaza.timezone || "Asia/Jakarta";
  return {
    fetchedAt,
    nowLocal: epochToLocal(nowMs / 1000, timeZone),
    utcOffsetSeconds: 25200,
    timezone: timeZone,
    source: "infoplaza-fallback",
    fallback: {
      source: "Infoplaza",
      reason: "Open-Meteo tidak tersedia",
      locationName: infoplaza.locationName,
    },
    models: [],
    hours: infoplaza.hourly.map((h) => ({
      time: h.timeLocal,
      temp: h.temp,
      prob: h.probPct,
      precipMmPerHour: h.mmPerHour,
      weatherCode: null,
      models: {},
      medianMm: null,
      agreement: null,
    })),
    daily: infoplaza.daily.map((d) => ({
      date: d.date,
      tempMax: d.tempMax,
      tempMin: d.tempMin,
      precipSum: d.totalMm,
      probMax: d.probPct,
    })),
    bmkg,
    yrno: yrno || null,
    infoplaza: publicInfoplaza(infoplaza),
    errors: errors && Object.keys(errors).length ? errors : null,
  };
}
