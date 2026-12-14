"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// 13 kota preset sekitar Magelang, urutan jarak terdekat dari Magelang
// (spec §2, D4); label nama pendek (D5); Magelang default (D3).
// Koordinat Open-Meteo Geocoding API; adm4 BMKG terverifikasi (§3/§3.5)
// — pakai apa adanya, jangan "dikoreksi" ke penomoran Kemendagri (§3.3).
const PRESETS = [
  { name: "Magelang", lat: -7.47056, lon: 110.21778, adm4: "33.71.03.1004" },
  { name: "Borobudur", lat: -7.60111, lon: 110.20444, adm4: "33.08.02.2011" },
  { name: "Temanggung", lat: -7.31917, lon: 110.19278, adm4: "33.23.03.1001" },
  { name: "Yogyakarta", lat: -7.80139, lon: 110.36472, adm4: "34.71.10.1001" },
  { name: "Wonosobo", lat: -7.35889, lon: 109.90306, adm4: "33.07.09.1021" },
  { name: "Salatiga", lat: -7.33194, lon: 110.49278, adm4: "33.73.01.1003" },
  { name: "Boyolali", lat: -7.53306, lon: 110.59583, adm4: "33.09.05.1002" },
  { name: "Purworejo", lat: -7.71139, lon: 110.01028, adm4: "33.06.06.1017" },
  { name: "Klaten", lat: -7.70583, lon: 110.60639, adm4: "33.10.25.1003" },
  { name: "Semarang", lat: -6.99306, lon: 110.42083, adm4: "33.74.01.1010" },
  { name: "Solo", lat: -7.55611, lon: 110.83167, adm4: "33.72.03.1006" },
  { name: "Ngaglik", lat: -7.70384, lon: 110.42703, adm4: "34.04.12.2004" },
  { name: "Kebumen", lat: -7.66861, lon: 109.65361, adm4: "33.05.12.1024" },
];

function hourLabel(t) {
  return t.slice(11, 16);
}

function dayLabel(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return new Intl.DateTimeFormat("id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(dt);
}

function rainIntensity(mm) {
  if (mm == null || mm < 0.1) return "—";
  if (mm < 2) return "Ringan";
  if (mm < 7) return "Sedang";
  if (mm < 16) return "Lebat";
  return "Sangat lebat";
}

function wmoLabel(code) {
  const map = {
    0: "Cerah",
    1: "Cerah berawan",
    2: "Berawan",
    3: "Mendung",
    45: "Berkabut",
    48: "Berkabut",
    51: "Gerimis ringan",
    53: "Gerimis",
    55: "Gerimis lebat",
    61: "Hujan ringan",
    63: "Hujan sedang",
    65: "Hujan lebat",
    80: "Hujan ringan",
    81: "Hujan sedang",
    82: "Hujan lebat",
    95: "Hujan petir",
    96: "Hujan petir",
    99: "Hujan petir",
  };
  return map[code] ?? "—";
}

// Kondisi cuaca dalam 5 kata kunci visual: cerah, berawan, gerimis, hujan, lebat.
function conditionOfCode(code) {
  if (code == null) return "berawan";
  if (code === 0 || code === 1) return "cerah";
  if (code === 2 || code === 3 || code === 45 || code === 48) return "berawan";
  if (code === 51 || code === 53 || code === 55) return "gerimis";
  if (code === 95 || code === 96 || code === 99) return "lebat";
  return "hujan";
}

function intensityOf(mm) {
  if (mm == null || mm < 0.1) return "none";
  if (mm < 2) return "ringan";
  if (mm < 7) return "sedang";
  if (mm < 16) return "lebat";
  return "sangat";
}

function dayCondition(dateStr, hours) {
  const dayHours = hours.filter((h) => h.time.slice(0, 10) === dateStr);
  if (!dayHours.length) return "berawan";
  const maxMm = Math.max(...dayHours.map((h) => h.medianMm || 0));
  if (maxMm >= 7) return "lebat";
  if (maxMm >= 2) return "hujan";
  if (maxMm >= 0.1) return "gerimis";
  const noon =
    dayHours.find((h) => h.time.slice(11, 13) === "12") ||
    dayHours[Math.floor(dayHours.length / 2)];
  return conditionOfCode(noon?.weatherCode);
}

// Vonis satu hari: rentang jam hujan (≥3 dari 5 model memberi hujan),
// jam paling deras, dan tingkat keyakinan.
function buildVerdict(hours, dateStr) {
  const dayHours = hours.filter((h) => h.time.slice(0, 10) === dateStr);
  if (!dayHours.length) return null;
  const rainHours = dayHours.filter((h) => h.agreement >= 3);
  const probMax = Math.max(...dayHours.map((h) => h.prob ?? 0));
  const totalMm = dayHours.reduce((s, h) => s + (h.medianMm || 0), 0);

  // Blok jam hujan yang bersambung, ambil yang terpanjang.
  const blocks = [];
  let cur = [];
  for (const h of rainHours) {
    if (!cur.length) {
      cur = [h];
      continue;
    }
    const prev = cur[cur.length - 1];
    const prevH = Number(prev.time.slice(11, 13));
    const thisH = Number(h.time.slice(11, 13));
    if (thisH === prevH + 1) cur.push(h);
    else {
      blocks.push(cur);
      cur = [h];
    }
  }
  if (cur.length) blocks.push(cur);
  const main = blocks.sort((a, b) => b.length - a.length)[0] || [];

  const heaviest = [...dayHours].sort(
    (a, b) => (b.medianMm || 0) - (a.medianMm || 0),
  )[0];

  // Fetch 5 model gagal total (mis. kena batas/429) tapi best_match hidup:
  // agreement 0 dan medianMm null di semua jam. Itu data hilang, bukan
  // kering — jangan jatuh ke cabang "Kering"/"Kemungkinan kecil" di bawah.
  const hasModelData = dayHours.some((h) =>
    Object.values(h.models || {}).some((v) => v != null),
  );
  if (!hasModelData) {
    return {
      label: "Vonis tidak tersedia",
      level: "low",
      basis:
        "Data 5 model gagal dimuat (sumber kena batas/429). Angka peluang di bawah dari satu model saja — jangan jadikan vonis.",
      range: null,
      heaviest,
      totalMm,
      probMax,
    };
  }

  let level, label, basis;
  if (!rainHours.length) {
    if (probMax < 30) {
      level = "high";
      label = "Kering";
      basis = `Peluang hujan tertinggi cuma ${probMax}%, dan tidak ada jam yang diprediksi hujan.`;
    } else {
      level = "medium";
      label = "Kemungkinan kecil";
      basis = `Peluang hujan tertinggi ${probMax}%, tapi tidak ada jam yang diprediksi hujan.`;
    }
    return { label, level, basis, range: null, heaviest, totalMm, probMax };
  }

  const spreadAtHeaviest = (() => {
    const vals = Object.values(heaviest.models || {}).filter(
      (v) => v !== null,
    );
    return vals.length ? Math.max(...vals) - Math.min(...vals) : 0;
  })();

  if (heaviest.agreement >= 4 && (heaviest.prob ?? 0) >= 70 && spreadAtHeaviest <= 3) {
    level = "high";
    label = "Hujan — keyakinan tinggi";
  } else if (heaviest.agreement >= 3) {
    level = "medium";
    label = "Hujan — keyakinan sedang";
  } else {
    level = "low";
    label = "Hujan — keyakinan rendah";
  }
  basis =
    heaviest.agreement >= 4
      ? "Hampir semua sumber prakiraan sepakat akan hujan di jam terderas."
      : "Sebagian besar sumber prakiraan sepakat akan hujan di jam terderas.";
  if (spreadAtHeaviest > 3) {
    basis += ` Tapi sumber-sumber itu beda pendapat soal seberapa deras (selisih ${spreadAtHeaviest.toFixed(1)} mm).`;
  }

  return {
    label,
    level,
    basis,
    range:
      main.length > 1
        ? `${hourLabel(main[0].time)}–${hourLabel(main[main.length - 1].time)}`
        : main.length === 1
          ? `sekitar ${hourLabel(main[0].time)}`
          : null,
    blocks: blocks.map(
      (b) =>
        b.length > 1
          ? `${hourLabel(b[0].time)}–${hourLabel(b[b.length - 1].time)}`
          : hourLabel(b[0].time),
    ),
    heaviest,
    totalMm,
    probMax,
  };
}

// Glyph cuaca SVG datar, satu warna (currentColor). Tanpa emoji.
function Glyph({ kind, size = 40 }) {
  const p = { width: size, height: size, viewBox: "0 0 48 48", fill: "currentColor", "aria-hidden": true };
  if (kind === "cerah") {
    return (
      <svg {...p}>
        <circle cx="24" cy="24" r="10" />
        {Array.from({ length: 8 }).map((_, i) => {
          const a = (i * Math.PI) / 4;
          return (
            <line
              key={i}
              x1={24 + Math.cos(a) * 15}
              y1={24 + Math.sin(a) * 15}
              x2={24 + Math.cos(a) * 20}
              y2={24 + Math.sin(a) * 20}
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            />
          );
        })}
      </svg>
    );
  }
  const cloud = (
    <>
      <circle cx="17" cy="25" r="8" />
      <circle cx="27" cy="19" r="9" />
      <circle cx="36" cy="26" r="7" />
      <rect x="11" y="23" width="30" height="11" rx="5.5" />
    </>
  );
  if (kind === "berawan") return <svg {...p}>{cloud}</svg>;
  if (kind === "gerimis")
    return (
      <svg {...p}>
        {cloud}
        <circle cx="18" cy="41" r="1.8" />
        <circle cx="27" cy="43" r="1.8" />
        <circle cx="36" cy="41" r="1.8" />
      </svg>
    );
  if (kind === "lebat")
    return (
      <svg {...p}>
        {cloud}
        <polygon points="26,34 18,44 23,44 19,52 31,40 25,40 31,34" />
      </svg>
    );
  return (
    <svg {...p}>
      {cloud}
      <line x1="18" y1="38" x2="16" y2="44" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      <line x1="27" y1="38" x2="25" y2="44" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      <line x1="36" y1="38" x2="34" y2="44" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

// Ilustrasi langit datar untuk hero — berubah ikut kondisi.
function SkyScene({ condition }) {
  const ink = "#1b1611";
  const cream = "#fcf8ec";
  const cloud = (x, y, s, fill) => (
    <g transform={`translate(${x} ${y}) scale(${s})`} fill={fill}>
      <circle cx="0" cy="0" r="26" />
      <circle cx="26" cy="-13" r="30" />
      <circle cx="54" cy="0" r="24" />
      <rect x="-26" y="-2" width="106" height="30" rx="15" />
    </g>
  );
  const sun = (x, y, r, fill) => (
    <g fill={fill} stroke={fill} strokeWidth="7" strokeLinecap="round">
      <circle cx={x} cy={y} r={r} stroke="none" />
      {Array.from({ length: 8 }).map((_, i) => {
        const a = (i * Math.PI) / 4;
        return (
          <line
            key={i}
            x1={x + Math.cos(a) * (r + 13)}
            y1={y + Math.sin(a) * (r + 13)}
            x2={x + Math.cos(a) * (r + 26)}
            y2={y + Math.sin(a) * (r + 26)}
          />
        );
      })}
    </g>
  );
  const drops = (xs, y, cls) =>
    xs.map((x, i) => (
      <line
        key={i}
        className={`drop d${(i % 5) + 1}`}
        x1={x}
        y1={y}
        x2={x - 3}
        y2={y + 20}
        stroke={ink}
        strokeWidth="5"
        strokeLinecap="round"
      />
    ));
  return (
    <svg viewBox="0 0 420 240" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {condition === "cerah" && (
        <>
          {sun(300, 92, 46, ink)}
          {cloud(30, 168, 0.9, cream)}
        </>
      )}
      {condition === "berawan" && (
        <>
          {sun(300, 70, 26, ink)}
          {cloud(30, 110, 1.15, cream)}
          {cloud(210, 175, 0.8, cream)}
        </>
      )}
      {condition === "gerimis" && (
        <>
          {cloud(90, 92, 1.25, cream)}
          <g fill={ink}>
            <circle cx="90" cy="155" r="5" />
            <circle cx="120" cy="155" r="5" />
            <circle cx="150" cy="155" r="5" />
            <circle cx="180" cy="155" r="5" />
          </g>
        </>
      )}
      {condition === "hujan" && (
        <>
          {cloud(90, 82, 1.25, ink)}
          {drops([75, 110, 145, 180], 130)}
        </>
      )}
      {condition === "lebat" && (
        <>
          {cloud(90, 78, 1.25, ink)}
          <polygon points="178,108 152,158 168,158 154,198 198,138 180,138 196,108" fill={cream} />
          {drops([75, 105, 135], 130)}
        </>
      )}
    </svg>
  );
}

function WarnIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2 L23 21 H1 Z" fill="currentColor" />
      <rect x="11" y="8" width="2.4" height="7" fill="#fbefe6" />
      <circle cx="12.2" cy="18" r="1.4" fill="#fbefe6" />
    </svg>
  );
}

// Judul nowcast Infoplaza sejam ke depan, bahasa awam. Nilai precip
// yang hilang (null) dinyatakan belum bisa dipastikan, bukan kering:
// "Tidak hujan" hanya bila intensitas nyata < 0,1 mm/jam.
function nowcastHeadline(ip, short = false) {
  const n = ip?.nowcast;
  const suffix = short ? "" : " sejam ke depan";
  if (!n?.available)
    return short ? "Belum tersedia" : "Data sejam ke depan belum tersedia";
  if (n.maxMmPerHour != null && n.maxMmPerHour >= 0.1)
    return `Hujan ${rainIntensity(n.maxMmPerHour).toLowerCase()}${suffix}`;
  if (n.maxProbPct != null && n.maxProbPct >= 50)
    return `Mungkin gerimis tipis${suffix}`;
  if (n.maxMmPerHour != null) return `Tidak hujan${suffix}`;
  return short
    ? "Belum bisa dipastikan"
    : `Belum bisa dipastikan${suffix}`;
}

// Label periode daypartly Infoplaza dalam bahasa awam.
const DAYPART_LABEL = {
  morning: "Pagi",
  afternoon: "Siang",
  evening: "Malam",
  night: "Dini hari",
};

// Arah mata angin dari derajat kompas (0 = utara, searah jarum jam).
function compassLabel(bearing) {
  if (bearing == null) return null;
  const dirs = [
    "utara",
    "timur laut",
    "timur",
    "tenggara",
    "selatan",
    "barat daya",
    "barat",
    "barat laut",
  ];
  const normalized = ((bearing % 360) + 360) % 360;
  return dirs[Math.round(normalized / 45) % 8];
}

// Angka detail Infoplaza: null (field hilang) tampil "—", bukan 0.
function fmtDetail(v, digits = 1) {
  return v == null ? "—" : v.toFixed(digits);
}

export default function Home() {
  const [loc, setLoc] = useState(PRESETS[0]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [radarKey, setRadarKey] = useState(0);
  const reqId = useRef(0);

  const load = useCallback(async (l) => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        lat: String(l.lat),
        lon: String(l.lon),
        days: "4",
      });
      if (l.adm4) params.set("adm4", l.adm4);
      const res = await fetch(`/api/forecast?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      if (id !== reqId.current) return;
      setData(json);
    } catch (e) {
      if (id !== reqId.current) return;
      setError(String(e.message || e));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(loc);
  }, [loc, load]);

  // Radar: muat ulang otomatis tiap 10 menit.
  useEffect(() => {
    const t = setInterval(() => setRadarKey((k) => k + 1), 10 * 60 * 1000);
    return () => clearInterval(t);
  }, []);

  const pickLocation = (l) => {
    setLoc(l);
    setRadarKey((k) => k + 1);
  };

  const nowLocal = data?.nowLocal || "";
  const todayStr = nowLocal.slice(0, 10);
  const tomorrowDate = (() => {
    if (!todayStr) return "";
    const [y, m, d] = todayStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d + 1);
    const mm = String(dt.getMonth() + 1).padStart(2, "0");
    const dd = String(dt.getDate()).padStart(2, "0");
    return `${dt.getFullYear()}-${mm}-${dd}`;
  })();

  const hours = data?.hours || [];
  // Infoplaza: panel pembanding (Magelang/Ngaglik saja) atau, bila
  // Open-Meteo gagal total, sumber fallback berlabel eksplisit.
  // buildVerdict jalur normal tidak berubah dan tidak dipakai untuk
  // data fallback (tidak ada kesepakatan 5 model di sana).
  const infoplaza = data?.infoplaza || null;
  const isFallback = !!data?.fallback;
  const hourMm = (h) => (isFallback ? h.precipMmPerHour : h.medianMm);
  const next24 = hours.filter((h) => h.time >= nowLocal).slice(0, 24);
  const verdictToday =
    data && !isFallback
      ? buildVerdict(hours.filter((h) => h.time >= nowLocal), todayStr)
      : null;
  const verdictTomorrow =
    data && !isFallback ? buildVerdict(hours, tomorrowDate) : null;

  const windySrc =
    `https://embed.windy.com/embed2.html?lat=${loc.lat}&lon=${loc.lon}` +
    `&zoom=9&level=surface&overlay=rain&menu=&message=&marker=true&calendar=now` +
    `&pressure=&type=map&location=coordinates&detail=&metricWind=km%2Fh&metricTemp=%C2%B0C&radarRange=-1`;
  const windyFull = `https://www.windy.com/?rain,${loc.lat},${loc.lon},9`;

  const dailyTotals = {};
  for (const h of hours) {
    const d = h.time.slice(0, 10);
    dailyTotals[d] = (dailyTotals[d] || 0) + (h.medianMm || 0);
  }
  const maxMm24 = Math.max(0, ...next24.map((h) => hourMm(h) || 0));

  // Hero: ikuti vonis hari ini — kalau hujan diprakirakan, ilustrasi + latar
  // ikut hujan (bukan kondisi jam ini saja, supaya tidak kontradiksi).
  const nowHour = next24[0];
  const heroCond = isFallback
    ? (infoplaza?.nowcast?.maxMmPerHour ?? 0) >= 7
      ? "lebat"
      : (infoplaza?.nowcast?.maxMmPerHour ?? 0) >= 0.1
        ? "hujan"
        : "berawan"
    : verdictToday?.range
      ? (verdictToday.heaviest?.medianMm ?? 0) >= 7
        ? "lebat"
        : "hujan"
      : !nowHour
        ? "berawan"
        : conditionOfCode(nowHour.weatherCode);
  const tempNow = isFallback
    ? infoplaza?.currentlyTemp != null
      ? Math.round(infoplaza.currentlyTemp)
      : null
    : nowHour?.temp != null
      ? Math.round(nowHour.temp)
      : data?.daily?.[0]?.tempMax != null
        ? Math.round(data.daily[0].tempMax)
        : null;
  const heroLine = isFallback
    ? "Prakiraan cadangan Infoplaza"
    : !verdictToday
      ? ""
      : verdictToday.label === "Vonis tidak tersedia"
        ? "Prakiraan belum lengkap"
        : !verdictToday.range
          ? verdictToday.label === "Kering"
            ? "Tidak hujan hari ini"
            : "Mungkin hujan"
          : `Hujan ${verdictToday.range} WIB`;
  const umbrella = isFallback
    ? `${nowcastHeadline(infoplaza)} (Infoplaza).`
    : !verdictToday
      ? "Belum ada data."
      : verdictToday.label === "Vonis tidak tersedia"
        ? "Belum bisa dipastikan — data model gagal dimuat."
        : !verdictToday.range
          ? verdictToday.label === "Kering"
            ? "Tidak — hari ini kering."
            : `Mungkin — peluang hujan tertinggi ${verdictToday.probMax}%.`
          : `Ya — hujan jam ${verdictToday.range} WIB, paling deras jam ${hourLabel(verdictToday.heaviest.time)} WIB.`;

  // Banner hujan lebat: hanya bila diprakirakan hujan lebat hari ini.
  const modelHeavy = (verdictToday?.heaviest?.medianMm ?? 0) >= 7;
  const bmkgHeavy = !!data?.bmkg?.cuaca
    ?.filter((c) => c.localDatetime && c.localDatetime >= nowLocal)
    .slice(0, 8)
    .some((c) => /lebat/i.test(c.category || ""));
  const heavyAlert = modelHeavy || bmkgHeavy;
  const alertText = modelHeavy
    ? `Paling deras jam ${hourLabel(verdictToday.heaviest.time)} WIB (${(verdictToday.heaviest.medianMm ?? 0).toFixed(1)} mm — ${rainIntensity(verdictToday.heaviest.medianMm)}). Hati-hati di jalan, dan tunda jemuran.`
    : "BMKG memprakirakan hujan lebat dalam 24 jam ke depan. Hati-hati di jalan.";

  // Nama tempat BMKG: desa dan kotkab bisa sama ("Sukoharjo, Sukoharjo") —
  // tampilkan sekali saja.
  const bmkgPlace = (() => {
    const l = data?.bmkg?.lokasi;
    if (!l) return "";
    const parts = [l.desa || l.kecamatan || "", l.kotkab || ""].filter(Boolean);
    return parts
      .filter((p, i) => parts.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i)
      .join(", ");
  })();

  // Yr.no (pembanding): ubah waktu UTC ke jam lokal lokasi, tampilkan
  // 12 jam ke depan. Peluang hujan yr.no tidak tersedia untuk Jawa
  // (hanya wilayah Nordik) — kolomnya muncul hanya bila ada datanya.
  const yrnoRows = (() => {
    if (!data?.yrno?.timeseries) return [];
    const off = (data.utcOffsetSeconds ?? 25200) * 1000;
    return data.yrno.timeseries
      .map((t) => ({
        ...t,
        local: new Date(new Date(t.time).getTime() + off).toISOString().slice(0, 16),
      }))
      .filter((t) => t.local >= nowLocal)
      .slice(0, 12);
  })();
  const yrnoHasProb = yrnoRows.some((t) => t.prob1h != null);

  const readTime = data?.fetchedAt
    ? new Date(data.fetchedAt).toLocaleString("id-ID", {
        timeZone: data.timezone || "Asia/Jakarta",
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

  // Titik data Infoplaza bisa bergeser dari preset (mis. Ngaglik
  // terbaca sebagai Depok) — ditampilkan apa adanya supaya jujur.
  const infoplazaShifted =
    !!infoplaza?.locationName &&
    infoplaza.locationName.toLowerCase() !== loc.name.toLowerCase();
  const infoplazaDataTime = infoplaza?.dataTimeLocal
    ? hourLabel(infoplaza.dataTimeLocal)
    : null;
  // Seksi detail Infoplaza (di bawah BMKG resmi) hanya bila data
  // detailnya benar-benar ada; tanpa key / Infoplaza gagal, field
  // infoplaza absen dan seksi tidak tampil.
  const hasInfoplazaDetail = !!(
    infoplaza &&
    (infoplaza.currently ||
      infoplaza.minutely?.length ||
      infoplaza.hourly?.length ||
      infoplaza.daypartly?.length ||
      infoplaza.daily?.length)
  );
  const fallbackHourlyStart = isFallback && hours.length ? hours[0].time : null;
  // Di mode fallback banner sudah menjelaskan Open-Meteo gagal, tetapi
  // kegagalan sumber lain (BMKG/yr.no) tetap harus terlihat.
  const visibleErrors = Object.entries(data?.errors || {}).filter(
    ([k]) => !(isFallback && (k === "openmeteo" || k === "models")),
  );

  return (
    <main>
      <header className="topbar">
        <h1 className="wordmark">
          Prediksi Cuaca <span className="cuy">Cuy</span>
        </h1>
        <div className="loc-tools">
          {PRESETS.map((p) => (
            <button
              key={p.name}
              type="button"
              className={`btn ${loc.name === p.name && loc.adm4 === p.adm4 ? "active" : ""}`}
              onClick={() => pickLocation(p)}
            >
              {p.name}
            </button>
          ))}
          <button type="button" className="btn" onClick={() => load(loc)} disabled={loading}>
            {loading ? "Memuat…" : "Muat ulang"}
          </button>
        </div>
      </header>

      <p className="loc-line">
        Lokasi saat ini: <strong>{loc.name}</strong> · {loc.lat.toFixed(4)},{" "}
        {loc.lon.toFixed(4)}
      </p>
      {error && <div className="err">Gagal memuat data: {error}</div>}
      {visibleErrors.length > 0 && (
        <p className="small" style={{ color: "var(--alert-red)", margin: "10px 0 0" }}>
          Sebagian sumber gagal dibaca:{" "}
          {visibleErrors.map(([k, v]) => `${k}: ${v}`).join("; ")}
        </p>
      )}

      {loading && !data && <p className="loading">Memuat prakiraan…</p>}

      {data && (
        <>
          {heavyAlert && (
            <div className="alert" role="alert">
              <h2>
                <WarnIcon /> Hujan lebat hari ini
              </h2>
              <p>{alertText}</p>
            </div>
          )}

          <section className="hero" data-condition={heroCond} aria-label="Cuaca saat ini">
            <div className="hero-sky" aria-hidden="true">
              <SkyScene condition={heroCond} />
            </div>
            <div className="hero-inner">
              {tempNow != null && (
                <p className="hero-temp">
                  {tempNow}
                  <span className="deg">°</span>
                </p>
              )}
              <p className="hero-cond">{heroLine}</p>
              <p className="hero-advice">
                <strong>Perlu payung?</strong> {umbrella}
              </p>
              <p className="hero-meta">
                {loc.name} · {todayStr ? dayLabel(todayStr) : ""}
                {readTime ? ` · Dibaca ${readTime} WIB` : ""}
              </p>
            </div>
          </section>

          {isFallback && infoplaza && (
            <>
              <div className="note fallback-note" role="status">
                <strong>Sumber utama sedang tidak bisa dibaca.</strong>{" "}
                Prakiraan di bawah ini cadangan dari <strong>Infoplaza</strong>{" "}
                — satu sumber saja, bukan kesepakatan 5 model seperti
                biasanya. Titik datanya: {infoplaza.locationName || loc.name}
                {infoplazaShifted &&
                  ` (bergeser dari ${loc.name}, anggap gambaran area sekitarnya)`}
                .
              </div>

              <section className="block" aria-label="Vonis cadangan Infoplaza">
                <h2>
                  Vonis cadangan <span className="badge">Infoplaza</span>
                </h2>
                <div className="verdict-row">
                  <div className="verdict-day">
                    Hari ini
                    <span>{todayStr ? dayLabel(todayStr) : ""}</span>
                  </div>
                  <div className="verdict-body">
                    <p className="verdict-big">{nowcastHeadline(infoplaza)}</p>
                    {infoplaza.nowcast?.available ? (
                      <p>
                        Sejam ke depan ({hourLabel(infoplaza.nowcast.fromLocal)}
                        –{hourLabel(infoplaza.nowcast.toLocal)} WIB): peluang
                        hujan tertinggi{" "}
                        <strong>
                          {infoplaza.nowcast.maxProbPct != null
                            ? `${infoplaza.nowcast.maxProbPct}%`
                            : "belum tersedia"}
                        </strong>
                        , total hujan sekitar{" "}
                        <strong>
                          {infoplaza.nowcast.totalMmApprox != null
                            ? `${infoplaza.nowcast.totalMmApprox.toFixed(1)} mm`
                            : "belum tersedia"}
                        </strong>
                        .
                      </p>
                    ) : (
                      <p>Prakiraan sejam ke depan belum tersedia.</p>
                    )}
                    {infoplaza.tonight &&
                    (infoplaza.tonight.totalMm != null ||
                      infoplaza.tonight.maxProbPct != null) ? (
                      <p>
                        Sore–malam ini: total hujan sekitar{" "}
                        <strong>
                          {infoplaza.tonight.totalMm != null
                            ? `${infoplaza.tonight.totalMm.toFixed(1)} mm`
                            : "belum tersedia"}
                        </strong>
                        , peluang tertinggi{" "}
                        <strong>
                          {infoplaza.tonight.maxProbPct != null
                            ? `${infoplaza.tonight.maxProbPct}%`
                            : "belum tersedia"}
                        </strong>
                        .
                      </p>
                    ) : (
                      <p>Prakiraan sore–malam ini belum tersedia.</p>
                    )}
                    <p className="verdict-basis">
                      {fallbackHourlyStart
                        ? `Data per jam Infoplaza baru mulai ${dayLabel(fallbackHourlyStart.slice(0, 10))} ${hourLabel(fallbackHourlyStart)} WIB, jadi bacaan sisa hari ini hanya dari prakiraan sejam ke depan dan sore–malam di atas. Jam-jam lain hari ini sebelum sore (pagi sampai siang, di luar sejam ke depan) tidak tercakup data per jam dan tidak ikut dinilai.`
                        : "Data per jam Infoplaza belum tersedia untuk sisa hari ini."}
                    </p>
                  </div>
                </div>
                <div className="verdict-row">
                  <div className="verdict-day">
                    Besok
                    <span>{tomorrowDate ? dayLabel(tomorrowDate) : ""}</span>
                  </div>
                  <div className="verdict-body">
                    {infoplaza.tomorrow ? (
                      <>
                        <p className="verdict-big">
                          {infoplaza.tomorrow.probPct == null
                            ? "Belum bisa dipastikan besok"
                            : infoplaza.tomorrow.probPct >= 70
                              ? "Hujan besok"
                              : infoplaza.tomorrow.probPct >= 40
                                ? "Mungkin hujan besok"
                                : "Cenderung kering besok"}
                        </p>
                        <p>
                          Total hujan besok:{" "}
                          <strong>
                            {infoplaza.tomorrow.totalMm != null
                              ? `${infoplaza.tomorrow.totalMm.toFixed(1)} mm`
                              : "—"}
                          </strong>{" "}
                          · peluang hujan{" "}
                          <strong>{infoplaza.tomorrow.probPct ?? "—"}%</strong>
                          {infoplaza.tomorrow.tempMin != null &&
                            infoplaza.tomorrow.tempMax != null &&
                            ` · suhu ${infoplaza.tomorrow.tempMin.toFixed(0)}–${infoplaza.tomorrow.tempMax.toFixed(0)}°C`}
                        </p>
                        {infoplaza.heaviestTomorrow && (
                          <p>
                            Jam paling deras besok:{" "}
                            <strong>
                              {hourLabel(infoplaza.heaviestTomorrow.timeLocal)} WIB
                            </strong>{" "}
                            · {infoplaza.heaviestTomorrow.mmPerHour.toFixed(1)}{" "}
                            mm/jam ({rainIntensity(infoplaza.heaviestTomorrow.mmPerHour)})
                            · peluang {infoplaza.heaviestTomorrow.probPct ?? "—"}%
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="muted">Data besok belum tersedia.</p>
                    )}
                    <p className="verdict-basis">
                      Satu sumber (Infoplaza)
                      {infoplazaDataTime &&
                        `, data per ${infoplazaDataTime} WIB`}
                      . Jam hujan bisa molor 1–3 jam dari yang tertulis.
                    </p>
                  </div>
                </div>
              </section>
            </>
          )}

          {!isFallback && (
          <section className="block" aria-label="Vonis">
            <h2>Vonis</h2>
            {[
              { day: "Hari ini", date: todayStr, v: verdictToday },
              { day: "Besok", date: tomorrowDate, v: verdictTomorrow },
            ].map(({ day, date, v }) => (
              <div key={day} className="verdict-row">
                <div className="verdict-day">
                  {day}
                  <span>{date ? dayLabel(date) : ""}</span>
                </div>
                <div className="verdict-body">
                  {v ? (
                    <>
                      <p className="verdict-big">{v.label}</p>
                      <p className="verdict-conf">
                        Keyakinan{" "}
                        {v.level === "high"
                          ? "tinggi"
                          : v.level === "medium"
                            ? "sedang"
                            : "rendah"}
                      </p>
                      {v.range && (
                        <p>
                          Jam hujan paling mungkin: <strong>{v.range} WIB</strong>
                          {v.blocks && v.blocks.length > 1 && (
                            <span className="muted"> (juga {v.blocks.slice(1).join(", ")})</span>
                          )}
                        </p>
                      )}
                      <p>
                        Jam paling deras: <strong>{hourLabel(v.heaviest.time)} WIB</strong> ·{" "}
                        {(v.heaviest.medianMm ?? 0).toFixed(1)} mm (
                        {rainIntensity(v.heaviest.medianMm)})
                      </p>
                      <p>
                        Total {day === "Hari ini" ? "hari ini" : "besok"}:{" "}
                        <strong>{v.totalMm.toFixed(1)} mm</strong> · peluang tertinggi{" "}
                        <strong>{v.probMax}%</strong>
                      </p>
                      <p className="verdict-basis">{v.basis}</p>
                    </>
                  ) : (
                    <p className="muted">Tidak ada data untuk hari ini.</p>
                  )}
                </div>
              </div>
            ))}
            <p className="note-inline">
              Catatan: jam hujan di atas bisa molor 1–3 jam dari yang tertulis. % artinya seberapa
              yakin bakal hujan, mm artinya seberapa banyak hujannya — baca keduanya bareng
              (penjelasan lengkap di bawah).
            </p>
          </section>

          )}

          {!isFallback && infoplaza && (
            <section className="block" aria-label="Infoplaza pembanding">
              <h2>
                Infoplaza <span className="badge">Pembanding</span>
              </h2>
              <p className="small muted" style={{ marginTop: 0 }}>
                Prakiraan pembanding dari Infoplaza — bukan yang menentukan
                Vonis di atas. Titik datanya:{" "}
                <strong>{infoplaza.locationName || loc.name}</strong>
                {infoplaza.latitude != null && infoplaza.longitude != null &&
                  ` (${infoplaza.latitude.toFixed(3)}, ${infoplaza.longitude.toFixed(3)})`}
                {infoplazaShifted &&
                  ` — bergeser dari ${loc.name}, anggap ini gambaran area sekitarnya`}
                .
              </p>
              <div className="infoplaza-stats">
                <div className="stat">
                  <p className="stat-label">Sejam ke depan</p>
                  <p className="stat-value">{nowcastHeadline(infoplaza, true)}</p>
                  <p className="stat-sub">
                    {infoplaza.nowcast?.available
                      ? `${hourLabel(infoplaza.nowcast.fromLocal)}–${hourLabel(infoplaza.nowcast.toLocal)} WIB · peluang tertinggi ${infoplaza.nowcast.maxProbPct != null ? `${infoplaza.nowcast.maxProbPct}%` : "belum tersedia"} · total sekitar ${infoplaza.nowcast.totalMmApprox != null ? `${infoplaza.nowcast.totalMmApprox.toFixed(1)} mm` : "belum tersedia"}`
                      : "Belum tersedia saat ini."}
                  </p>
                </div>
                <div className="stat">
                  <p className="stat-label">Jam terderas 48 jam</p>
                  <p className="stat-value">
                    {infoplaza.heaviest48h
                      ? `${dayLabel(infoplaza.heaviest48h.date)} ${hourLabel(infoplaza.heaviest48h.timeLocal)} WIB`
                      : "Belum tersedia"}
                  </p>
                  <p className="stat-sub">
                    {infoplaza.heaviest48h
                      ? `${infoplaza.heaviest48h.mmPerHour.toFixed(1)} mm/jam (${rainIntensity(infoplaza.heaviest48h.mmPerHour)}) · peluang ${infoplaza.heaviest48h.probPct ?? "—"}%`
                      : "Belum tersedia saat ini."}
                  </p>
                </div>
                <div className="stat">
                  <p className="stat-label">Total hujan besok</p>
                  <p className="stat-value">
                    {infoplaza.tomorrow?.totalMm != null
                      ? `${infoplaza.tomorrow.totalMm.toFixed(1)} mm`
                      : "Belum tersedia"}
                  </p>
                  <p className="stat-sub">
                    {infoplaza.tomorrow
                      ? `${dayLabel(infoplaza.tomorrow.date)} · peluang hujan ${infoplaza.tomorrow.probPct ?? "—"}%`
                      : "Belum tersedia saat ini."}
                  </p>
                </div>
              </div>
              {infoplazaDataTime && (
                <p className="note-inline">
                  Data Infoplaza per {infoplazaDataTime} WIB, diperbarui
                  paling cepat sejam sekali.
                </p>
              )}
            </section>
          )}

          <section className="block" aria-label="Prakiraan harian">
            <h2>
              Prakiraan harian — {(data.daily || []).length} hari
              {isFallback && <span className="badge">Infoplaza</span>}
            </h2>
            <div className="days">
              {(data.daily || []).map((d) => {
                const cond = isFallback
                  ? (d.precipSum ?? 0) >= 10
                    ? "hujan"
                    : (d.precipSum ?? 0) >= 1
                      ? "gerimis"
                      : "berawan"
                  : dayCondition(d.date, hours);
                const totalMm = isFallback
                  ? d.precipSum
                  : dailyTotals[d.date] || 0;
                return (
                  <div key={d.date} className="day-block" data-condition={cond}>
                    <span className="day-glyph">
                      <Glyph kind={cond} size={36} />
                    </span>
                    <div className="dow">{dayLabel(d.date)}</div>
                    <div className="big">
                      {totalMm != null ? totalMm.toFixed(1) : "—"} <span>mm</span>
                    </div>
                    <div className="meta">
                      Suhu {d.tempMin != null ? d.tempMin.toFixed(0) : "—"}–
                      {d.tempMax != null ? d.tempMax.toFixed(0) : "—"}°C
                    </div>
                    <div className="meta">
                      {isFallback ? "Peluang hujan" : "Peluang tertinggi"}{" "}
                      {d.probMax != null ? `${d.probMax}%` : "—"}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="block" aria-label="Radar hujan live">
            <h2>
              Radar hujan live <span className="badge">Windy</span>
            </h2>
            <div className="row" style={{ marginBottom: 12 }}>
              <button type="button" className="btn" onClick={() => setRadarKey((k) => k + 1)}>
                Muat ulang radar
              </button>
              <span className="small muted">
                Memuat ulang otomatis tiap 10 menit. Animasi radar 1 jam terakhir.
              </span>
            </div>
            <div className="radar-frame">
              <iframe
                key={radarKey}
                title="Radar hujan live — Windy"
                src={windySrc}
                loading="lazy"
                allowFullScreen
              />
            </div>
            <div className="note">
              Jujur saja: umpan radar Indonesia ke pihak ketiga (termasuk Windy) sering kosong atau
              tidak tersedia — peta yang kosong <strong>bukan berarti tidak ada hujan</strong>. Radar
              resmi BMKG hanya tersedia di aplikasi <strong>Info BMKG</strong>.
            </div>
            <p className="small" style={{ margin: "12px 0 0" }}>
              <a href={windyFull} target="_blank" rel="noreferrer">
                Buka radar Windy layar penuh
              </a>
              {" · "}
              <a href="https://www.bmkg.go.id/" target="_blank" rel="noreferrer">
                Radar BMKG (aplikasi Info BMKG)
              </a>
            </p>
          </section>

          <section className="block" aria-label="Per jam">
            <h2>
              {isFallback
                ? "Per jam — Infoplaza"
                : "Per jam — 24 jam ke depan"}
              {isFallback && <span className="badge">Cadangan</span>}
            </h2>
            {isFallback && fallbackHourlyStart && (
              <p className="small muted" style={{ marginTop: 0 }}>
                Data per jam Infoplaza mulai{" "}
                {dayLabel(fallbackHourlyStart.slice(0, 10))}{" "}
                {hourLabel(fallbackHourlyStart)} WIB. Jam-jam sebelum itu
                tidak tercakup data per jam — lihat vonis cadangan di atas
                untuk sejam ke depan dan sore–malam ini.
              </p>
            )}
            <div className="chart" aria-hidden="true">
              {next24.map((h) => (
                <div
                  key={h.time}
                  className={`bar-col${(hourMm(h) ?? 0) >= 0.1 ? " rain" : ""}`}
                >
                  <div
                    className="bar"
                    data-intensity={intensityOf(hourMm(h))}
                    style={{ height: `${maxMm24 > 0 ? Math.max(2, ((hourMm(h) || 0) / maxMm24) * 100) : 2}%` }}
                    title={`${hourLabel(h.time)}: ${(hourMm(h) ?? 0).toFixed(1)} mm, peluang ${h.prob ?? "—"}%`}
                  />
                  <span className="prob">{h.prob ?? "—"}%</span>
                  <span className="hh">{hourLabel(h.time)}</span>
                </div>
              ))}
            </div>
            <p className="legend">
              Batang = jumlah hujan per jam (mm). Angka di bawah batang = peluang hujan %.
              <span className="swatch" style={{ background: "var(--bar-none)" }} />
              0 mm
              <span className="swatch" style={{ background: "var(--bar-ringan)" }} />
              di bawah 2 mm
              <span className="swatch" style={{ background: "var(--bar-sedang)" }} />
              2–7 mm
              <span className="swatch" style={{ background: "var(--bar-lebat)" }} />
              7–15 mm
              <span className="swatch" style={{ background: "var(--bar-sangat)" }} />
              di atas 15 mm
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Jam</th>
                    <th className="num">Suhu</th>
                    <th className="num">Peluang hujan</th>
                    <th className="num">Jumlah hujan</th>
                    {!isFallback && <th className="num">Sumber sepakat</th>}
                    {!isFallback && <th>Kondisi</th>}
                  </tr>
                </thead>
                <tbody>
                  {next24.map((h) => (
                    <tr key={h.time}>
                      <td>
                        {isFallback
                          ? `${dayLabel(h.time.slice(0, 10))} ${hourLabel(h.time)}`
                          : hourLabel(h.time)}
                      </td>
                      <td className="num">{h.temp != null ? `${h.temp.toFixed(1)}°C` : "—"}</td>
                      <td className="num">{h.prob != null ? `${h.prob}%` : "—"}</td>
                      <td className="num">
                        {hourMm(h) != null ? `${hourMm(h).toFixed(1)} mm` : "—"}
                      </td>
                      {!isFallback && (
                        <td className="num">{h.agreement} dari 5</td>
                      )}
                      {!isFallback && (
                        <td>
                          <span className="cell-glyph">
                            <Glyph kind={conditionOfCode(h.weatherCode)} size={18} />
                          </span>
                          {wmoLabel(h.weatherCode)}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="block" aria-label="BMKG resmi">
            <h2>
              BMKG resmi
              {bmkgPlace && <span className="badge">{bmkgPlace}</span>}
            </h2>
            {data.bmkg ? (
              <>
                <p className="small muted" style={{ marginTop: 0 }}>
                  Prakiraan resmi per 3 jam. BMKG tidak mengeluarkan angka % — yang ditampilkan
                  hanya kategori dan jumlah hujan.
                </p>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Waktu</th>
                        <th>Kategori</th>
                        <th className="num">Hujan / 3 jam</th>
                        <th className="num">Suhu</th>
                        <th className="num">Kelembapan</th>
                        <th className="num">Angin</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.bmkg.cuaca
                        .filter((c) => c.localDatetime && c.localDatetime >= nowLocal)
                        .slice(0, 16)
                        .map((c) => (
                          <tr key={c.localDatetime}>
                            <td>{c.localDatetime.slice(0, 10)} {c.localDatetime.slice(11, 16)}</td>
                            <td>{c.category || "—"}</td>
                            <td className="num">{c.rainMm != null ? `${c.rainMm} mm` : "—"}</td>
                            <td className="num">{c.temp != null ? `${c.temp}°C` : "—"}</td>
                            <td className="num">{c.humidity != null ? `${c.humidity}%` : "—"}</td>
                            <td className="num">
                              {c.windSpeed != null ? `${c.windSpeed} km/jam ${c.windDir || ""}` : "—"}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="muted">
                Data BMKG tidak tersedia untuk kota ini saat ini.{" "}
                {isFallback
                  ? "Prakiraan cadangan Infoplaza di atas tetap tampil."
                  : "Prakiraan Open-Meteo di atas tetap tampil penuh."}
              </p>
            )}
          </section>

          {hasInfoplazaDetail && (
            <section className="block" aria-label="Detail Infoplaza">
              <h2>
                Detail Infoplaza <span className="badge">Pembanding</span>
              </h2>
              <p className="small muted" style={{ marginTop: 0 }}>
                Rincian prakiraan dari Infoplaza — bukan yang menentukan
                Vonis di atas. Titik datanya:{" "}
                <strong>{infoplaza.locationName || loc.name}</strong>
                {infoplazaShifted &&
                  ` — bergeser dari ${loc.name}, anggap ini gambaran area sekitarnya`}
                .
                {infoplazaDataTime &&
                  ` Data per ${infoplazaDataTime} WIB, diperbarui paling cepat sejam sekali.`}{" "}
                Hujan per jam diukur dalam mm/jam; total per periode dan
                per hari adalah jumlah seluruh periode/hari itu, bukan
                per jam.
              </p>

              {infoplaza.currently && (
                <>
                  <h3 className="infoplaza-detail-title">
                    Kondisi sekarang
                  </h3>
                  <div className="infoplaza-stats infoplaza-current">
                    <div className="stat">
                      <p className="stat-label">Suhu</p>
                      <p className="stat-value">
                        {infoplaza.currently.temp != null
                          ? `${fmtDetail(infoplaza.currently.temp, 0)}°C`
                          : "—"}
                      </p>
                    </div>
                    <div className="stat">
                      <p className="stat-label">Terasa seperti</p>
                      <p className="stat-value">
                        {infoplaza.currently.feelsLike != null
                          ? `${fmtDetail(infoplaza.currently.feelsLike, 0)}°C`
                          : "—"}
                      </p>
                    </div>
                    <div className="stat">
                      <p className="stat-label">Kelembapan</p>
                      <p className="stat-value">
                        {infoplaza.currently.humidityPct ?? "—"}%
                      </p>
                    </div>
                    <div className="stat">
                      <p className="stat-label">Angin</p>
                      <p className="stat-value">
                        {infoplaza.currently.windKmh != null
                          ? `${fmtDetail(infoplaza.currently.windKmh)} km/jam`
                          : "—"}
                      </p>
                      <p className="stat-sub">
                        Arah{" "}
                        {compassLabel(infoplaza.currently.windBearing) ||
                          "—"}
                      </p>
                    </div>
                    <div className="stat">
                      <p className="stat-label">Tutupan awan</p>
                      <p className="stat-value">
                        {infoplaza.currently.cloudCoverPct ?? "—"}%
                      </p>
                    </div>
                    <div className="stat">
                      <p className="stat-label">Tekanan udara</p>
                      <p className="stat-value">
                        {infoplaza.currently.pressureHpa != null
                          ? `${fmtDetail(infoplaza.currently.pressureHpa)} hPa`
                          : "—"}
                      </p>
                    </div>
                    <div className="stat">
                      <p className="stat-label">Jarak pandang</p>
                      <p className="stat-value">
                        {infoplaza.currently.visibilityKm != null
                          ? `${fmtDetail(infoplaza.currently.visibilityKm)} km`
                          : "—"}
                      </p>
                    </div>
                  </div>
                </>
              )}

              <h3 className="infoplaza-detail-title">
                Sejam ke depan (per 5 menit)
              </h3>
              {infoplaza.minutely?.length ? (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Jam (WIB)</th>
                        <th className="num">Hujan (mm/jam)</th>
                        <th className="num">Peluang hujan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {infoplaza.minutely.map((m) => (
                        <tr key={m.timeLocal}>
                          <td>{hourLabel(m.timeLocal)}</td>
                          <td className="num">{fmtDetail(m.mmPerHour, 2)}</td>
                          <td className="num">
                            {m.probPct != null ? `${m.probPct}%` : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted">
                  Data per 5 menit belum tersedia saat ini.
                </p>
              )}

              <h3 className="infoplaza-detail-title">Per jam — 48 jam</h3>
              {infoplaza.hourly?.length ? (
                <>
                  <p className="small muted" style={{ marginTop: 0 }}>
                    Mulai {dayLabel(infoplaza.hourly[0].timeLocal.slice(0, 10))}{" "}
                    {hourLabel(infoplaza.hourly[0].timeLocal)} WIB. Jam-jam
                    sebelum itu tidak tercakup data per jam Infoplaza.
                  </p>
                  <div className="table-scroll table-scroll-tall">
                    <table>
                      <thead>
                        <tr>
                          <th>Waktu (WIB)</th>
                          <th className="num">Suhu</th>
                          <th className="num">Hujan (mm/jam)</th>
                          <th className="num">Peluang hujan</th>
                        </tr>
                      </thead>
                      <tbody>
                        {infoplaza.hourly.map((h) => (
                          <tr key={h.timeLocal}>
                            <td>
                              {dayLabel(h.timeLocal.slice(0, 10))}{" "}
                              {hourLabel(h.timeLocal)}
                            </td>
                            <td className="num">
                              {h.temp != null
                                ? `${fmtDetail(h.temp)}°C`
                                : "—"}
                            </td>
                            <td className="num">
                              {fmtDetail(h.mmPerHour)}
                            </td>
                            <td className="num">
                              {h.probPct != null ? `${h.probPct}%` : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <p className="muted">
                  Data per jam belum tersedia saat ini.
                </p>
              )}

              <h3 className="infoplaza-detail-title">
                Per periode (pagi, siang, malam, dini hari)
              </h3>
              {infoplaza.daypartly?.length ? (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Tanggal</th>
                        <th>Periode</th>
                        <th className="num">Suhu</th>
                        <th className="num">Total hujan (mm/periode)</th>
                        <th className="num">Peluang hujan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {infoplaza.daypartly.map((p) => (
                        <tr key={`${p.date}-${p.name}`}>
                          <td>{dayLabel(p.date)}</td>
                          <td>{DAYPART_LABEL[p.name] || p.name}</td>
                          <td className="num">
                            {p.temp != null
                              ? `${fmtDetail(p.temp, 0)}°C`
                              : "—"}
                          </td>
                          <td className="num">{fmtDetail(p.totalMm)}</td>
                          <td className="num">
                            {p.probPct != null ? `${p.probPct}%` : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted">
                  Data per periode belum tersedia saat ini.
                </p>
              )}

              <h3 className="infoplaza-detail-title">Harian — 5 hari</h3>
              {infoplaza.daily?.length ? (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Tanggal</th>
                        <th className="num">Suhu maks/min</th>
                        <th className="num">Total hujan (mm/hari)</th>
                        <th className="num">Peluang hujan</th>
                      </tr>
                    </thead>
                    <tbody>
                      {infoplaza.daily.map((d) => (
                        <tr key={d.date}>
                          <td>{dayLabel(d.date)}</td>
                          <td className="num">
                            {d.tempMax != null || d.tempMin != null
                              ? `${fmtDetail(d.tempMax, 0)}°C / ${fmtDetail(d.tempMin, 0)}°C`
                              : "—"}
                          </td>
                          <td className="num">{fmtDetail(d.totalMm)}</td>
                          <td className="num">
                            {d.probPct != null ? `${d.probPct}%` : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="muted">
                  Data harian belum tersedia saat ini.
                </p>
              )}
            </section>
          )}

          {data.yrno && (
            <section className="block" aria-label="Yr.no Norwegia">
              <h2>
                Yr.no (Norwegia) <span className="badge">Pembanding</span>
              </h2>
              <p className="small muted" style={{ marginTop: 0 }}>
                Prakiraan pembanding dari Norwegia — bukan yang menentukan{" "}
                {isFallback ? "Vonis cadangan" : "Vonis"} di atas.
              </p>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th className="num">Suhu</th>
                      <th className="num">Hujan / 1 jam</th>
                      {yrnoHasProb && <th className="num">Peluang hujan</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {yrnoRows.map((t) => (
                      <tr key={t.time}>
                        <td>
                          {t.local.slice(0, 10)} {t.local.slice(11, 16)}
                        </td>
                        <td className="num">{t.temp != null ? `${t.temp.toFixed(1)}°C` : "—"}</td>
                        <td className="num">
                          {t.precip1h != null ? `${t.precip1h.toFixed(1)} mm` : "—"}
                        </td>
                        {yrnoHasProb && (
                          <td className="num">{t.prob1h != null ? `${t.prob1h}%` : "—"}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small muted" style={{ margin: "12px 0 0" }}>
                Data from MET Norway (CC BY 4.0) —{" "}
                <a href="https://www.yr.no/" target="_blank" rel="noreferrer">
                  yr.no
                </a>
              </p>
            </section>
          )}

          <section className="block" aria-label="Cara baca halaman ini">
            <h2>Cara baca halaman ini</h2>
            <ul className="guide">
              <li>
                <strong>% (persen) = seberapa yakin bakal hujan.</strong> 100% artinya hampir
                pasti hujan. Tapi % bukan ukuran derasnya hujan.
              </li>
              <li>
                <strong>mm = seberapa banyak hujannya.</strong> 0,1–1,5 mm per jam itu gerimis
                atau hujan ringan, 2–6 mm sedang, 7–15 mm lebat, di atas 15 mm sangat lebat.
              </li>
              <li>
                <strong>Baca % dan mm bareng.</strong> % tinggi tapi mm kecil = gerimis hampir
                pasti turun. % rendah tapi mm besar = bisa hujan deras, tapi belum tentu kena
                kamu.
              </li>
              <li>
                <strong>Jam hujan bisa molor 1–3 jam</strong> dari yang tertulis di halaman ini.
              </li>
              <li>
                <strong>Untuk 0–3 jam ke depan, lihat radar di atas</strong> — itu lebih bisa
                dipercaya daripada angka prakiraan. BMKG adalah prakiraan resmi.
              </li>
            </ul>
          </section>

          <footer>
            <p>
              Sumber data:{" "}
              {!isFallback && (
                <>
                  <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>{" "}
                  (prakiraan &amp; peluang hujan) ·{" "}
                </>
              )}
              <a href="https://www.bmkg.go.id/" target="_blank" rel="noreferrer">BMKG</a>{" "}
              (prakiraan resmi) ·{" "}
              <a href="https://www.windy.com/" target="_blank" rel="noreferrer">Windy</a>{" "}
              (radar hujan live) ·{" "}
              <a href="https://www.yr.no/" target="_blank" rel="noreferrer">Yr.no</a>{" "}
              (pembanding, data MET Norway)
              {infoplaza && (
                <>
                  {" · "}
                  Infoplaza ({isFallback ? "prakiraan cadangan" : "pembanding"}{" "}
                  untuk Magelang dan Ngaglik)
                </>
              )}
              . Semua data diambil langsung dari sumber setiap kali halaman
              dibuka.
            </p>
          </footer>
        </>
      )}
    </main>
  );
}
