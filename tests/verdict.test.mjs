// Tes logika vonis 2026-12-18 (tidak terlalu yakin): dedup ECMWF/MET,
// rentang utama ketat, jam lemah terpisah, keyakinan tinggi ketat,
// model gagal total, kesetaraan port monitoring/sweep.mjs, dan
// pemetaan label + jam utama monitoring/summarize.mjs.
// Infoplaza fallback dites di tests/infoplaza.test.mjs (tetap jalan).

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildVerdict,
  groupStats,
  groupValues,
  isMainHour,
  isWeakHour,
} from "../app/verdict.mjs";
import {
  buildVerdict as sweepBuildVerdict,
  groupStats as sweepGroupStats,
} from "../../monitoring/sweep.mjs";
import {
  firstRainHour,
  verdictCategory,
} from "../../monitoring/summarize.mjs";

const DATE = "2026-12-18";

// Jam sintetis: models mentah 5 kolom + prob best_match. agreement/
// medianMm sengaja diisi nilai lama (5 model) untuk membuktikan
// buildVerdict menghitung ulang dari models.
function hour(hh, models, prob, stale = {}) {
  return {
    time: `${DATE}T${String(hh).padStart(2, "0")}:00`,
    prob,
    models: {
      ecmwf_ifs: null,
      gfs_seamless: null,
      icon_seamless: null,
      jma_seamless: null,
      metno_seamless: null,
      ...models,
    },
    agreement: stale.agreement ?? 5,
    medianMm: stale.medianMm ?? 99,
  };
}

const dry = (hh, prob = 5) =>
  hour(
    hh,
    { ecmwf_ifs: 0, gfs_seamless: 0, icon_seamless: 0, jma_seamless: 0, metno_seamless: 0 },
    prob,
  );

test("dedup ECMWF/MET: satu kelompok, median/agreement tidak dobel", () => {
  // ECMWF=MET=10 identik; kelompok = [10, 0, 0, 0] -> median 0,
  // agreement 1. Hitungan 5 model lama akan memberi median 0 juga
  // tapi agreement 2; kasus kedua membedakan median.
  const a = groupStats({
    ecmwf_ifs: 10, metno_seamless: 10, gfs_seamless: 0, icon_seamless: 0, jma_seamless: 0,
  });
  assert.equal(a.agreement, 1);
  assert.equal(a.medianMm, 0);
  // Kelompok [4, 1, 2, 3] -> median 2.5; 5 model [4,4,1,2,3] -> 3.
  const b = groupStats({
    ecmwf_ifs: 4, metno_seamless: 4, gfs_seamless: 1, icon_seamless: 2, jma_seamless: 3,
  });
  assert.equal(b.agreement, 4);
  assert.equal(b.medianMm, 2.5);
  assert.equal(b.spreadMm, 3);
});

test("MET Norway hanya fallback bila ECMWF null", () => {
  assert.deepEqual(
    groupValues({ ecmwf_ifs: null, metno_seamless: 7, gfs_seamless: 1, icon_seamless: 2, jma_seamless: 3 }),
    [7, 1, 2, 3],
  );
  assert.deepEqual(
    groupValues({ ecmwf_ifs: 5, metno_seamless: 7, gfs_seamless: 1, icon_seamless: 2, jma_seamless: 3 }),
    [5, 1, 2, 3],
  );
  assert.deepEqual(
    groupValues({ ecmwf_ifs: null, metno_seamless: null, gfs_seamless: 1, icon_seamless: null, jma_seamless: 3 }),
    [null, 1, null, 3],
  );
});

test("jam 0,1 mm tidak masuk rentang utama, jadi jam lemah", () => {
  const h = hour(14, { ecmwf_ifs: 0.1, gfs_seamless: 0.1, icon_seamless: 0.1, jma_seamless: 0.1, metno_seamless: 0.1 }, 90);
  assert.equal(isMainHour(h), false);
  assert.equal(isWeakHour(h), true);
  const v = buildVerdict([dry(10), h, dry(18)], DATE);
  assert.equal(v.label, "Kemungkinan kecil/gerimis");
  assert.equal(v.range, null);
  assert.deepEqual(v.weakBlocks, ["14:00"]);
});

test("rentang utama butuh agreement + median + prob sekaligus", () => {
  // agreement 4/4, median 1, prob 49 -> bukan utama.
  const lowProb = hour(14, { ecmwf_ifs: 1, gfs_seamless: 1, icon_seamless: 1, jma_seamless: 1 }, 49);
  assert.equal(isMainHour(lowProb), false);
  // prob 50 -> utama.
  assert.equal(isMainHour({ ...lowProb, prob: 50 }), true);
  // median 0,4 (< 0,5) walau prob 95 -> bukan utama.
  const lowMedian = hour(14, { ecmwf_ifs: 0.4, gfs_seamless: 0.4, icon_seamless: 0.4, jma_seamless: 0.4 }, 95);
  assert.equal(isMainHour(lowMedian), false);
  // agreement 2/4 walau median besar + prob 95 -> bukan utama.
  const lowAgreement = hour(14, { ecmwf_ifs: 5, gfs_seamless: 5, icon_seamless: 0, jma_seamless: 0 }, 95);
  assert.equal(isMainHour(lowAgreement), false);
  // prob null: median >= 1,0 lolos, median 0,6 tidak.
  const noProb = hour(14, { ecmwf_ifs: 1, gfs_seamless: 1, icon_seamless: 1, jma_seamless: 0 }, null);
  assert.equal(isMainHour(noProb), true);
  const noProbLow = hour(14, { ecmwf_ifs: 0.6, gfs_seamless: 0.6, icon_seamless: 0.6, jma_seamless: 0 }, null);
  assert.equal(isMainHour(noProbLow), false);
});

test("jam lemah terpisah dari rentang utama di vonis", () => {
  const main14 = hour(14, { ecmwf_ifs: 2, gfs_seamless: 2, icon_seamless: 2, jma_seamless: 2 }, 70);
  const main15 = hour(15, { ecmwf_ifs: 2, gfs_seamless: 2, icon_seamless: 2, jma_seamless: 2 }, 70);
  const weak11 = hour(11, { ecmwf_ifs: 0.1, gfs_seamless: 0.1, icon_seamless: 0.1, jma_seamless: 0.1 }, 39);
  const weak20 = hour(20, { ecmwf_ifs: 0.1, gfs_seamless: 0, icon_seamless: 0, jma_seamless: 0.1 }, 74);
  const v = buildVerdict([weak11, main14, main15, weak20], DATE);
  assert.equal(v.range, "14:00–15:00");
  assert.deepEqual(v.blocks, ["14:00–15:00"]);
  assert.deepEqual(v.weakBlocks, ["11:00", "20:00"]);
  assert.match(v.basis, /gerimis\/hujan ringan: 11:00, 20:00 WIB/);
  assert.match(v.basis, /konvektif bisa bergeser beberapa km/);
  assert.match(v.label, /^Kemungkinan hujan — keyakinan /);
});

test("keyakinan tinggi hanya bila semua syarat ketat lolos", () => {
  const base = { ecmwf_ifs: 3, gfs_seamless: 3, icon_seamless: 2, jma_seamless: 4, metno_seamless: 3 };
  // 4/4, prob 85, spread 2, median 3 -> tinggi.
  const ok = buildVerdict([hour(14, base, 85)], DATE);
  assert.equal(ok.label, "Kemungkinan hujan — keyakinan tinggi");
  assert.equal(ok.level, "high");
  // Gagal satu-satu -> bukan tinggi.
  const cases = [
    hour(14, { ...base, jma_seamless: 0 }, 85), // agreement 3/4
    hour(14, base, 79), // prob < 80
    hour(14, { ...base, jma_seamless: 6 }, 85), // spread 4 > 2
    hour(14, { ecmwf_ifs: 1.5, gfs_seamless: 1.5, icon_seamless: 1.5, jma_seamless: 1.5 }, 85), // median < 2
    hour(14, base, null), // prob null tidak bisa tinggi
  ];
  for (const c of cases) {
    const v = buildVerdict([c], DATE);
    assert.notEqual(v.level, "high", JSON.stringify(c));
    assert.notEqual(v.label, "Kemungkinan hujan — keyakinan tinggi");
  }
});

test("tanpa jam utama/lemah dan probMax < 30 = Kering", () => {
  const v = buildVerdict([dry(9, 10), dry(14, 29)], DATE);
  assert.equal(v.label, "Kering");
  assert.equal(v.level, "high");
  assert.match(v.basis, /peluang tertinggi dalam satu jam \(satu model\)/i);
});

test("model gagal total tetap Vonis tidak tersedia", () => {
  const dead = [9, 14].map((hh) => ({
    time: `${DATE}T${String(hh).padStart(2, "0")}:00`,
    prob: 90,
    models: { ecmwf_ifs: null, gfs_seamless: null, icon_seamless: null, jma_seamless: null, metno_seamless: null },
    medianMm: null,
    agreement: 0,
  }));
  const v = buildVerdict(dead, DATE);
  assert.equal(v.label, "Vonis tidak tersedia");
  assert.equal(v.range, null);
});

test("port sweep.mjs identik perilakunya dengan modul situs", () => {
  const scenarios = [
    [dry(9), hour(14, { ecmwf_ifs: 3, gfs_seamless: 3, icon_seamless: 2, jma_seamless: 4, metno_seamless: 3 }, 85)],
    [hour(11, { ecmwf_ifs: 0.1, gfs_seamless: 0, icon_seamless: 0.1, jma_seamless: 2.42, metno_seamless: 0.1 }, 39),
     hour(14, { ecmwf_ifs: 5.4, gfs_seamless: 1.7, icon_seamless: 2.9, jma_seamless: 4.3, metno_seamless: 5.4 }, 91)],
    [dry(9, 10), dry(14, 20)],
    [{ time: `${DATE}T14:00`, prob: 90, models: { ecmwf_ifs: null, gfs_seamless: null, icon_seamless: null, jma_seamless: null, metno_seamless: null }, medianMm: null, agreement: 0 }],
  ];
  for (const hours of scenarios) {
    assert.deepEqual(sweepBuildVerdict(hours, DATE), buildVerdict(hours, DATE));
  }
  assert.deepEqual(
    sweepGroupStats({ ecmwf_ifs: 4, metno_seamless: 4, gfs_seamless: 1, icon_seamless: 2, jma_seamless: 3 }),
    groupStats({ ecmwf_ifs: 4, metno_seamless: 4, gfs_seamless: 1, icon_seamless: 2, jma_seamless: 3 }),
  );
});

test("summarize: label baru + lama terpetakan, jam mulai = jam utama", () => {
  assert.equal(verdictCategory({ label: "Kemungkinan hujan — keyakinan tinggi" }), "hujan-tinggi");
  assert.equal(verdictCategory({ label: "Kemungkinan hujan — keyakinan sedang" }), "hujan-sedang");
  assert.equal(verdictCategory({ label: "Kemungkinan hujan — keyakinan rendah" }), "hujan-rendah");
  assert.equal(verdictCategory({ label: "Kemungkinan kecil/gerimis" }), "kemungkinan-kecil");
  // Kompatibilitas snapshot lama.
  assert.equal(verdictCategory({ label: "Hujan — keyakinan sedang" }), "hujan-sedang");
  assert.equal(verdictCategory({ label: "Kemungkinan kecil" }), "kemungkinan-kecil");
  assert.equal(verdictCategory({ label: "Kering" }), "kering");
  assert.equal(verdictCategory({ label: "Vonis tidak tersedia" }), "tidak-tersedia");

  // Jam 11 lemah (0,1 mm, prob 39) tidak dihitung; jam utama 14.
  const hours = [
    hour(11, { ecmwf_ifs: 0.1, gfs_seamless: 0.1, icon_seamless: 0.1, jma_seamless: 0.1 }, 39),
    hour(14, { ecmwf_ifs: 2, gfs_seamless: 2, icon_seamless: 2, jma_seamless: 2 }, 70),
  ];
  assert.equal(firstRainHour(hours, DATE), 14);
  assert.equal(firstRainHour(hours.slice(0, 1), DATE), null);
});
