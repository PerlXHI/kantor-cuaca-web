// Logika vonis murni (tanpa React/fetch) — dipakai app/page.js dan dites
// langsung di tests/verdict.test.mjs. monitoring/sweep.mjs adalah port
// setia file ini; ubah keduanya bersamaan.
//
// Perbaikan 2026-12-18 (vonis terlalu yakin):
// - Agreement & median dari 4 kelompok model independen. ECMWF dan
//   MET Norway satu kelompok (sering identik): ECMWF utama, MET Norway
//   hanya fallback bila ECMWF null. Kelompok lain: GFS, ICON, JMA.
// - Jam rentang utama ketat: agreement >= 3/4 DAN median >= 0,5 mm DAN
//   peluang jam itu >= 50% (peluang null -> median >= 1,0 mm).
// - Jam lemah (agreement >= 2 atau median >= 0,1 mm atau peluang >= 30%,
//   tapi tidak lolos utama) dipisah sebagai kemungkinan gerimis/hujan
//   ringan, tidak digabung ke rentang utama.
// - Keyakinan tinggi hanya bila agreement jam terderas 4/4, peluangnya
//   >= 80%, spread antar kelompok <= 2 mm, median jam terderas >= 2 mm.

function hourLabel(t) {
  return t.slice(11, 16);
}

// Nilai 4 kelompok independen dari objek models mentah (5 kolom).
export function groupValues(models) {
  const m = models || {};
  const num = (v) => (typeof v === "number" ? v : null);
  return [
    num(m.ecmwf_ifs) ?? num(m.metno_seamless),
    num(m.gfs_seamless),
    num(m.icon_seamless),
    num(m.jma_seamless),
  ];
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Median + agreement (kelompok dengan hujan >= 0,1 mm) dari 4 kelompok.
export function groupStats(models) {
  const groups = groupValues(models);
  const known = groups.filter((v) => v !== null);
  return {
    groups,
    medianMm: known.length ? median(known) : null,
    agreement: groups.filter((v) => v !== null && v >= 0.1).length,
    spreadMm: known.length ? Math.max(...known) - Math.min(...known) : 0,
  };
}

// Samakan agreement/medianMm jam dengan hitungan 4 kelompok bila field
// models mentah ada (snapshot lama agreement/median-nya hitungan 5 model).
function enrichHour(h) {
  if (!h.models || typeof h.models !== "object") return h;
  const stats = groupStats(h.models);
  return { ...h, medianMm: stats.medianMm, agreement: stats.agreement };
}

export function isMainHour(h) {
  const e = enrichHour(h);
  if (!(e.agreement >= 3) || e.medianMm == null || e.medianMm < 0.5) {
    return false;
  }
  return e.prob == null ? e.medianMm >= 1.0 : e.prob >= 50;
}

export function isWeakHour(h) {
  if (isMainHour(h)) return false;
  const e = enrichHour(h);
  return (
    e.agreement >= 2 ||
    (e.medianMm != null && e.medianMm >= 0.1) ||
    (e.prob != null && e.prob >= 30)
  );
}

function contiguousBlocks(hoursList) {
  const blocks = [];
  let cur = [];
  for (const h of hoursList) {
    if (!cur.length) {
      cur = [h];
      continue;
    }
    const prevH = Number(cur[cur.length - 1].time.slice(11, 13));
    const thisH = Number(h.time.slice(11, 13));
    if (thisH === prevH + 1) cur.push(h);
    else {
      blocks.push(cur);
      cur = [h];
    }
  }
  if (cur.length) blocks.push(cur);
  return blocks;
}

function blockLabel(block) {
  return block.length > 1
    ? `${hourLabel(block[0].time)}–${hourLabel(block[block.length - 1].time)}`
    : hourLabel(block[0].time);
}

const CONVECTIVE_NOTE =
  "Hujan konvektif bisa bergeser beberapa km dari titik ini, jadi jam dan tempatnya belum tentu persis kena.";

// Vonis satu hari: rentang jam utama, jam lemah terpisah, jam paling
// deras, dan tingkat keyakinan. Bahasa kemungkinan, bukan kepastian.
export function buildVerdict(hours, dateStr) {
  const dayHours = hours
    .filter((h) => h.time.slice(0, 10) === dateStr)
    .map(enrichHour);
  if (!dayHours.length) return null;
  const mainHours = dayHours.filter(isMainHour);
  const weakHours = dayHours.filter(isWeakHour);
  const probMax = Math.max(...dayHours.map((h) => h.prob ?? 0));
  const totalMm = dayHours.reduce((s, h) => s + (h.medianMm || 0), 0);
  const weakBlocks = contiguousBlocks(weakHours).map(blockLabel);

  const blocks = contiguousBlocks(mainHours);
  const main = [...blocks].sort((a, b) => b.length - a.length)[0] || [];

  const heaviest = [...dayHours].sort(
    (a, b) => (b.medianMm || 0) - (a.medianMm || 0),
  )[0];

  // Fetch model gagal total (mis. kena batas/429) tapi best_match hidup:
  // tidak ada nilai model sama sekali. Itu data hilang, bukan kering —
  // jangan jatuh ke cabang "Kering"/"Kemungkinan kecil/gerimis" di bawah.
  const hasModelData = dayHours.some(
    (h) =>
      Object.values(h.models || {}).some((v) => v != null) ||
      h.medianMm != null,
  );
  if (!hasModelData) {
    return {
      label: "Vonis tidak tersedia",
      level: "low",
      basis:
        "Data kelompok model gagal dimuat (sumber kena batas/429). Angka peluang di bawah dari satu model saja — jangan jadikan vonis.",
      range: null,
      blocks: [],
      weakBlocks: [],
      heaviest,
      totalMm,
      probMax,
    };
  }

  if (!mainHours.length) {
    if (!weakHours.length && probMax < 30) {
      return {
        label: "Kering",
        level: "high",
        basis: `Peluang tertinggi dalam satu jam (satu model) cuma ${probMax}%, dan tidak ada jam yang diprediksi hujan.`,
        range: null,
        blocks: [],
        weakBlocks,
        heaviest,
        totalMm,
        probMax,
      };
    }
    return {
      label: "Kemungkinan kecil/gerimis",
      level: probMax >= 50 ? "medium" : "low",
      basis:
        `Belum ada jam yang cukup kuat untuk rentang hujan utama. ` +
        (weakBlocks.length
          ? `Kemungkinan gerimis/hujan ringan di luar rentang utama: ${weakBlocks.join(", ")} WIB. `
          : "") +
        `Peluang tertinggi dalam satu jam (satu model) ${probMax}%. ${CONVECTIVE_NOTE}`,
      range: null,
      blocks: [],
      weakBlocks,
      heaviest,
      totalMm,
      probMax,
    };
  }

  const spreadAtHeaviest = groupStats(heaviest.models).spreadMm;
  const heaviestProb = heaviest.prob ?? null;
  const highConfidence =
    heaviest.agreement >= 4 &&
    heaviestProb != null &&
    heaviestProb >= 80 &&
    spreadAtHeaviest <= 2 &&
    (heaviest.medianMm ?? 0) >= 2;

  let level, label;
  if (highConfidence) {
    level = "high";
    label = "Kemungkinan hujan — keyakinan tinggi";
  } else if (
    heaviest.agreement >= 3 &&
    (heaviestProb == null
      ? (heaviest.medianMm ?? 0) >= 1.0
      : heaviestProb >= 50)
  ) {
    level = "medium";
    label = "Kemungkinan hujan — keyakinan sedang";
  } else {
    level = "low";
    label = "Kemungkinan hujan — keyakinan rendah";
  }

  let basis =
    `${heaviest.agreement} dari 4 kelompok model memberi hujan di jam terderas` +
    (heaviestProb != null
      ? `, peluang jam itu ${heaviestProb}% (satu model).`
      : ".");
  if (spreadAtHeaviest > 2) {
    basis += ` Tapi kelompok-kelompok itu beda pendapat soal seberapa deras (selisih ${spreadAtHeaviest.toFixed(1)} mm).`;
  }
  if (weakBlocks.length) {
    basis += ` Di luar rentang utama, kemungkinan gerimis/hujan ringan: ${weakBlocks.join(", ")} WIB.`;
  }
  basis += ` ${CONVECTIVE_NOTE}`;

  return {
    label,
    level,
    basis,
    range:
      main.length > 1
        ? blockLabel(main)
        : main.length === 1
          ? `sekitar ${hourLabel(main[0].time)}`
          : null,
    // Blok utama terpanjang dulu (kompatibel tampilan "juga ...").
    blocks: [...blocks]
      .sort((a, b) => b.length - a.length)
      .map(blockLabel),
    weakBlocks,
    heaviest,
    totalMm,
    probMax,
  };
}
