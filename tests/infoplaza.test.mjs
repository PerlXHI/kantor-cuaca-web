// Tes Infoplaza pembanding/fallback (Magelang + Ngaglik saja).
// Jalan lokal tanpa jaringan dan tanpa key asli:
//   npm test
// Route asli (app/api/forecast/route.js) diimpor dengan stub
// next/server; semua fetch upstream dimock; respons Infoplaza memakai
// fixture raw uji CEO 2026-12-14 19:48 WIB di tests/fixtures/.
// Date.now dibekukan ke waktu fixture supaya nowcast/besok deterministik.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";

register("./stub-loader.mjs", import.meta.url);

const { GET } = await import("../app/api/forecast/route.js");
const { fetchInfoplaza, normalizeInfoplaza, publicInfoplaza } =
  await import("../app/api/forecast/infoplaza.mjs");

const FIXTURE_NOW = Date.parse("2026-12-14T19:48:00+07:00");
const DUMMY_KEY = "test-dummy-key-bukan-asli";
const MAGELANG = { lat: -7.47056, lon: 110.21778, adm4: "33.71.03.1004" };
const NGAGLIK = { lat: -7.70384, lon: 110.42703, adm4: "34.04.12.2004" };
const YOGYAKARTA = { lat: -7.80139, lon: 110.36472, adm4: "34.71.10.1001" };

const fixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"),
  );
const MAGELANG_FIXTURE = fixture("magelang-20261214-1948.json");
const NGAGLIK_FIXTURE = fixture("ngaglik-20261214-1948.json");

function hourTimes() {
  const times = [];
  for (const day of ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"]) {
    for (let h = 0; h < 24; h++) {
      times.push(`${day}T${String(h).padStart(2, "0")}:00`);
    }
  }
  return times;
}

function openMeteoBest() {
  const time = hourTimes();
  const fill = (v) => time.map(() => v);
  return {
    utc_offset_seconds: 25200,
    timezone: "Asia/Jakarta",
    hourly: {
      time,
      temperature_2m: fill(28),
      precipitation_probability: fill(60),
      precipitation: fill(0.5),
      weather_code: fill(61),
    },
    daily: {
      time: ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"],
      temperature_2m_max: [32, 32, 31, 31],
      temperature_2m_min: [25, 25, 25, 25],
      precipitation_sum: [10, 20, 8, 5],
      precipitation_probability_max: [90, 100, 80, 70],
    },
  };
}

function openMeteoModels() {
  const time = hourTimes();
  const hourly = { time };
  for (const m of [
    "ecmwf_ifs",
    "gfs_seamless",
    "icon_seamless",
    "jma_seamless",
    "metno_seamless",
  ]) {
    hourly[`precipitation_${m}`] = time.map(() => 0.5);
  }
  return { hourly };
}

const BMKG = {
  lokasi: { desa: "Magelang", kotkab: "Kota Magelang" },
  data: [
    {
      cuaca: [
        [
          {
            local_datetime: "2026-12-14 20:00:00",
            t: 27,
            hu: 80,
            ws: 5,
            wd: "SE",
            tp: 1.2,
            weather_desc: "Hujan Ringan",
          },
        ],
      ],
    },
  ],
};

const YRNO = {
  properties: {
    timeseries: [
      {
        time: "2026-12-14T13:00:00Z",
        data: {
          instant: { details: { air_temperature: 28 } },
          next_1_hours: {
            details: { precipitation_amount: 0.4 },
            summary: { symbol_code: "rain" },
          },
        },
      },
    ],
  },
};

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    headers: { get: () => null },
  };
}

// Pasang mock fetch global + bekukan Date.now + tangkap console.error.
// Mengembalikan daftar panggilan {url, options} dan log error.
function installMock({ bestOk = true, infoplazaStatus = 200 } = {}) {
  const calls = [];
  const errorLogs = [];
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  const realError = console.error;
  Date.now = () => FIXTURE_NOW;
  console.error = (...args) => errorLogs.push(args.join(" "));
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    calls.push({ url: u, options });
    if (u.includes("api.infoplaza.com")) {
      if (infoplazaStatus !== 200) return jsonResponse({}, infoplazaStatus);
      return jsonResponse(
        u.includes("lat=-7.70384") ? NGAGLIK_FIXTURE : MAGELANG_FIXTURE,
      );
    }
    if (u.includes("api.open-meteo.com")) {
      if (u.includes("models=")) return jsonResponse(openMeteoModels());
      return bestOk
        ? jsonResponse(openMeteoBest())
        : jsonResponse({ reason: "rate limit" }, 429);
    }
    if (u.includes("api.bmkg.go.id")) return jsonResponse(BMKG);
    if (u.includes("api.met.no")) return jsonResponse(YRNO);
    throw new Error(`URL tidak dimock: ${u}`);
  };
  return {
    calls,
    errorLogs,
    infoplazaCalls: () => calls.filter((c) => c.url.includes("api.infoplaza.com")),
    restore() {
      globalThis.fetch = realFetch;
      Date.now = realNow;
      console.error = realError;
    },
  };
}

async function runGet(mock, loc, { withKey = true } = {}) {
  if (withKey) process.env.INFOPLAZA_API_KEY = DUMMY_KEY;
  else delete process.env.INFOPLAZA_API_KEY;
  try {
    const params = new URLSearchParams({
      lat: String(loc.lat),
      lon: String(loc.lon),
      adm4: loc.adm4,
      days: "4",
    });
    return await GET({ url: `http://localhost/api/forecast?${params}` });
  } finally {
    delete process.env.INFOPLAZA_API_KEY;
    mock.restore();
  }
}

test("normal Magelang: panel Infoplaza, header/cache benar, key tidak bocor", async () => {
  const mock = installMock();
  // lat/lon query sengaja digeser: Infoplaza wajib tetap koordinat
  // kanonis per adm4 (2 entri cache, kredit terbatas).
  const res = await runGet(mock, { ...MAGELANG, lat: 0, lon: 0 });
  assert.equal(res.status, 200);
  assert.equal(mock.infoplazaCalls().length, 1);
  const call = mock.infoplazaCalls()[0];
  assert.ok(call.url.includes("lat=-7.4706&lon=110.2178"), call.url);
  assert.equal(call.options.headers["X-API-Key"], DUMMY_KEY);
  assert.equal(
    call.options.headers["User-Agent"],
    "PrediksiCuacaCuy/1.0 (+https://prediksicuy.vercel.app)",
  );
  assert.equal(call.options.next.revalidate, 3600);
  assert.ok(call.options.signal, "timeout signal wajib ada");

  const ip = res.body.infoplaza;
  assert.ok(ip, "field infoplaza ada");
  assert.equal(ip.locationName, "Magelang");
  assert.equal(ip.dataTimeLocal, "2026-12-14T19:30");
  // Nowcast sejam: kering, 19:50-20:50 WIB.
  assert.equal(ip.nowcast.available, true);
  assert.equal(ip.nowcast.fromLocal, "2026-12-14T19:50");
  assert.equal(ip.nowcast.toLocal, "2026-12-14T20:50");
  assert.equal(ip.nowcast.maxMmPerHour, 0);
  assert.equal(ip.nowcast.maxProbPct, 0);
  assert.equal(ip.nowcast.totalMmApprox, 0);
  assert.equal(ip.nowcast.firstRainLocal, null);
  // Jam terderas 48 jam: mm/JAM, peluang fraksi 0,95 -> 95%.
  assert.equal(ip.heaviest48h.timeLocal, "2026-12-15T21:00");
  assert.equal(ip.heaviest48h.mmPerHour, 5.2);
  assert.equal(ip.heaviest48h.probPct, 95);
  // Besok: total mm/HARI (bukan mm/jam), peluang 1 -> 100%.
  assert.equal(ip.tomorrow.date, "2026-12-15");
  assert.equal(ip.tomorrow.totalMm, 24.8);
  assert.equal(ip.tomorrow.probPct, 100);
  // Jalur normal utuh: konsensus 5 model tetap ada.
  assert.equal(res.body.models.length, 5);
  assert.equal(typeof res.body.hours[0].agreement, "number");
  assert.ok(!JSON.stringify(res.body).includes(DUMMY_KEY));
  assert.deepEqual(mock.errorLogs, []);
});

test("normal Ngaglik: titik data Depok jujur, nowcast hujan", async () => {
  const mock = installMock();
  const res = await runGet(mock, NGAGLIK);
  assert.equal(res.status, 200);
  assert.equal(mock.infoplazaCalls().length, 1);
  assert.ok(mock.infoplazaCalls()[0].url.includes("lat=-7.70384&lon=110.42703"));
  const ip = res.body.infoplaza;
  assert.equal(ip.locationName, "Depok");
  assert.equal(ip.latitude, -7.763);
  assert.equal(ip.nowcast.maxMmPerHour, 0.73);
  assert.equal(ip.nowcast.maxProbPct, 100);
  assert.equal(ip.nowcast.totalMmApprox, 0.7);
  assert.equal(ip.nowcast.firstRainLocal, "2026-12-14T19:50");
  assert.equal(ip.tomorrow.totalMm, 24.8);
});

test("preset lain: nol panggilan Infoplaza, respons tanpa field infoplaza", async () => {
  const mock = installMock();
  const res = await runGet(mock, YOGYAKARTA);
  assert.equal(res.status, 200);
  assert.equal(mock.infoplazaCalls().length, 0);
  assert.ok(!("infoplaza" in res.body));
  assert.ok(!("fallback" in res.body));
  assert.equal(res.body.models.length, 5);
});

test("tanpa key: fitur nonaktif diam-diam, halaman normal", async () => {
  const mock = installMock();
  const res = await runGet(mock, MAGELANG, { withKey: false });
  assert.equal(res.status, 200);
  assert.equal(mock.infoplazaCalls().length, 0);
  assert.ok(!("infoplaza" in res.body));
  assert.deepEqual(mock.errorLogs, []);
});

test("Infoplaza gagal: vonis utama tetap 200, panel absen, log tanpa secret", async () => {
  const mock = installMock({ infoplazaStatus: 500 });
  const res = await runGet(mock, MAGELANG);
  assert.equal(res.status, 200);
  assert.ok(!("infoplaza" in res.body));
  assert.equal(res.body.models.length, 5);
  assert.ok(!("infoplaza" in (res.body.errors || {})));
  assert.equal(mock.errorLogs.length, 1);
  assert.ok(mock.errorLogs[0].includes("infoplaza: HTTP 500"));
  assert.ok(!mock.errorLogs[0].includes(DUMMY_KEY));
});

test("Open-Meteo gagal + Infoplaza hidup: fallback 200 berlabel, tanpa karangan konsensus", async () => {
  const mock = installMock({ bestOk: false });
  const res = await runGet(mock, MAGELANG);
  assert.equal(res.status, 200);
  assert.equal(res.body.source, "infoplaza-fallback");
  assert.equal(res.body.fallback.source, "Infoplaza");
  assert.deepEqual(res.body.models, []);
  assert.ok(res.body.errors.openmeteo.includes("429"));
  // Jam pertama hourly Infoplaza besok 00:00 WIB; mm di field sendiri,
  // agreement/medianMm null (bukan 0 karangan).
  const h0 = res.body.hours[0];
  assert.equal(h0.time, "2026-12-15T00:00");
  assert.equal(h0.precipMmPerHour, 0.3);
  assert.equal(h0.prob, 50);
  assert.equal(h0.agreement, null);
  assert.equal(h0.medianMm, null);
  assert.deepEqual(h0.models, {});
  assert.equal(res.body.hours.length, 48);
  // Harian dari Infoplaza: total mm/hari + peluang persen.
  assert.equal(res.body.daily[1].date, "2026-12-15");
  assert.equal(res.body.daily[1].precipSum, 24.8);
  assert.equal(res.body.daily[1].probMax, 100);
  // Sisa malam ini dari daypartly evening+night, bukan karangan.
  assert.equal(res.body.infoplaza.tonight.totalMm, 3.2);
  assert.equal(res.body.infoplaza.tonight.maxProbPct, 90);
  assert.equal(res.body.infoplaza.heaviestTomorrow.timeLocal, "2026-12-15T21:00");
  // BMKG/yrno yang hidup tetap ikut.
  assert.ok(res.body.bmkg);
  assert.ok(res.body.yrno);
  assert.ok(!JSON.stringify(res.body).includes(DUMMY_KEY));
});

test("Open-Meteo gagal + tanpa key: tetap error jujur 502", async () => {
  const mock = installMock({ bestOk: false });
  const res = await runGet(mock, MAGELANG, { withKey: false });
  assert.equal(res.status, 502);
  assert.equal(mock.infoplazaCalls().length, 0);
  assert.ok(res.body.error.includes("Open-Meteo"));
});

test("Open-Meteo gagal + preset lain: 502, nol panggilan Infoplaza", async () => {
  const mock = installMock({ bestOk: false });
  const res = await runGet(mock, YOGYAKARTA);
  assert.equal(res.status, 502);
  assert.equal(mock.infoplazaCalls().length, 0);
});

test("timeout Infoplaza: error ringkas 'timeout', tidak melempar", async () => {
  const hangingFetch = (url, options) =>
    new Promise((_, reject) => {
      options.signal.addEventListener("abort", () => {
        const e = new Error("aborted");
        e.name = "AbortError";
        reject(e);
      });
    });
  const result = await fetchInfoplaza({
    adm4: MAGELANG.adm4,
    apiKey: DUMMY_KEY,
    fetchImpl: hangingFetch,
    timeoutMs: 20,
  });
  assert.equal(result.infoplaza, null);
  assert.equal(result.error, "timeout");
});

test("error fetch yang memuat key disanitasi", async () => {
  const result = await fetchInfoplaza({
    adm4: NGAGLIK.adm4,
    apiKey: DUMMY_KEY,
    fetchImpl: async () => {
      throw new Error(`boom ${DUMMY_KEY} boom`);
    },
  });
  assert.equal(result.infoplaza, null);
  assert.ok(!result.error.includes(DUMMY_KEY));
});

test("konversi fraksi->persen dan mm/jam vs mm/hari tidak tertukar", () => {
  const ip = normalizeInfoplaza(MAGELANG_FIXTURE, FIXTURE_NOW);
  assert.equal(ip.hourly[0].probPct, 50); // 0,5 -> 50%
  assert.equal(ip.hourly[0].mmPerHour, 0.3); // mm/jam
  assert.equal(ip.daily[0].probPct, 95); // 0,95 -> 95%
  assert.equal(ip.daily[0].totalMm, 11.8); // total mm/hari ini
  assert.equal(ip.timezone, "Asia/Jakarta");
});

test("B1 regresi: adm4 prototype-key nol panggilan Infoplaza", async () => {
  for (const adm4 of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    let calls = 0;
    const result = await fetchInfoplaza({
      adm4,
      apiKey: DUMMY_KEY,
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse(MAGELANG_FIXTURE);
      },
    });
    assert.equal(calls, 0, `adm4=${adm4} tidak boleh memanggil Infoplaza`);
    assert.equal(result.skipped, true, `adm4=${adm4} harus skipped`);
    assert.equal(result.infoplaza, null);
  }
});

test("B2 regresi: precip hilang tidak dibaca 0/kering (fixture parsial)", () => {
  const clone = () => JSON.parse(JSON.stringify(MAGELANG_FIXTURE));

  // Minutely tanpa field precip sama sekali: nowcast belum tersedia,
  // bukan available dengan 0 mm/jam dan 0%.
  const noPrecip = clone();
  for (const m of noPrecip.data.minutely) {
    delete m.precipIntensity;
    delete m.precipProbability;
  }
  assert.deepEqual(normalizeInfoplaza(noPrecip, FIXTURE_NOW).nowcast, {
    available: false,
  });

  // Intensitas hilang tapi peluang nyata 0: maks mm/total tetap null
  // (belum tersedia), peluang 0% yang nyata dipertahankan.
  const noIntensity = clone();
  for (const m of noIntensity.data.minutely) delete m.precipIntensity;
  const nc = normalizeInfoplaza(noIntensity, FIXTURE_NOW).nowcast;
  assert.equal(nc.available, true);
  assert.equal(nc.maxMmPerHour, null);
  assert.equal(nc.totalMmApprox, null);
  assert.equal(nc.maxProbPct, 0);
  assert.equal(nc.firstRainLocal, null);

  // Satu slot tanpa intensitas: total approx null (parsial menyesatkan),
  // maks atas nilai nyata tetap ada.
  const partialSlot = clone();
  delete partialSlot.data.minutely[0].precipIntensity;
  const ncPartial = normalizeInfoplaza(partialSlot, FIXTURE_NOW).nowcast;
  assert.equal(ncPartial.maxMmPerHour, 0);
  assert.equal(ncPartial.totalMmApprox, null);

  // Tonight (evening hari ini + night besok) tanpa precip: null/null,
  // bukan 0,0 mm / 0%.
  const noTonight = clone();
  for (const p of noTonight.data.daypartly) {
    if (
      (p.name === "evening" && p === noTonight.data.daypartly[2]) ||
      p.name === "night"
    ) {
      delete p.precipIntensity;
      delete p.precipProbability;
    }
  }
  assert.deepEqual(normalizeInfoplaza(noTonight, FIXTURE_NOW).tonight, {
    totalMm: null,
    maxProbPct: null,
  });

  // Satu bagian tonight tanpa total: total null, peluang nyata tetap.
  const partialTonight = clone();
  delete partialTonight.data.daypartly[2].precipIntensity; // evening hari ini
  const tonight = normalizeInfoplaza(partialTonight, FIXTURE_NOW).tonight;
  assert.equal(tonight.totalMm, null);
  assert.equal(tonight.maxProbPct, 90);

  // Besok: totalMm nyata 24,8 tapi peluang hilang -> probPct null,
  // dan headline UI menangani null sebagai belum bisa dipastikan.
  const noTomorrowProb = clone();
  delete noTomorrowProb.data.daily[1].precipProbability;
  const tomorrow = normalizeInfoplaza(noTomorrowProb, FIXTURE_NOW).tomorrow;
  assert.equal(tomorrow.totalMm, 24.8);
  assert.equal(tomorrow.probPct, null);
  const pageSource = readFileSync(
    new URL("../app/page.js", import.meta.url),
    "utf8",
  );
  assert.ok(pageSource.includes("infoplaza.tomorrow.probPct == null"));
  assert.ok(pageSource.includes("Belum bisa dipastikan besok"));
});

test("detail Magelang: array ternormalisasi lengkap dari panggilan yang sama", async () => {
  const mock = installMock();
  const res = await runGet(mock, MAGELANG);
  assert.equal(res.status, 200);
  // Nol panggilan/kredit tambahan untuk seksi detail.
  assert.equal(mock.infoplazaCalls().length, 1);
  const ip = res.body.infoplaza;
  // Kondisi sekarang: fraksi -> %, angin m/s -> km/jam, jarak pandang
  // m -> km, tekanan hPa apa adanya.
  assert.deepEqual(ip.currently, {
    temp: 31,
    feelsLike: 31,
    humidityPct: 75, // 0,75 -> 75%
    windKmh: 7.2, // 2 m/s x 3,6
    windBearing: 320,
    cloudCoverPct: 6, // 0,06 -> 6%
    pressureHpa: 1008.8,
    visibilityKm: 7, // 7001 m -> 7,0 km
  });
  // Nowcast: 12 slot 5 menit, jam WIB, mm/jam + peluang %.
  assert.equal(ip.minutely.length, 12);
  assert.deepEqual(ip.minutely[0], {
    timeLocal: "2026-12-14T19:50",
    mmPerHour: 0,
    probPct: 0,
  });
  assert.equal(ip.minutely[11].timeLocal, "2026-12-14T20:45");
  // Per jam 48 jam mulai besok 00:00 WIB (celah sisa malam ini tidak
  // diisi karangan), mm/jam bukan total.
  assert.equal(ip.hourly.length, 48);
  assert.deepEqual(ip.hourly[0], {
    timeLocal: "2026-12-15T00:00",
    temp: 28,
    mmPerHour: 0.3,
    probPct: 50,
  });
  assert.equal(ip.hourly[47].timeLocal, "2026-12-16T23:00");
  // Per periode: 8 baris, total mm/periode (bukan mm/jam), urut
  // pagi/siang/malam lalu dini hari tanggal berikutnya.
  assert.equal(ip.daypartly.length, 8);
  assert.deepEqual(
    ip.daypartly.map((p) => `${p.date} ${p.name}`),
    [
      "2026-12-14 morning",
      "2026-12-14 afternoon",
      "2026-12-14 evening",
      "2026-12-15 night",
      "2026-12-15 morning",
      "2026-12-15 afternoon",
      "2026-12-15 evening",
      "2026-12-16 night",
    ],
  );
  assert.equal(ip.daypartly[5].totalMm, 18); // siang besok, total periode
  assert.equal(ip.daypartly[5].probPct, 100);
  assert.equal(ip.daypartly[5].temp, 32);
  // Harian 5 hari: maks/min + total mm/hari + peluang %.
  assert.equal(ip.daily.length, 5);
  assert.deepEqual(ip.daily[1], {
    date: "2026-12-15",
    tempMax: 32,
    tempMin: 25,
    totalMm: 24.8,
    probPct: 100,
  });
  assert.ok(!JSON.stringify(res.body).includes(DUMMY_KEY));
});

test("detail Ngaglik: titik data Depok, nowcast per menit hujan", async () => {
  const mock = installMock();
  const res = await runGet(mock, NGAGLIK);
  assert.equal(res.status, 200);
  assert.equal(mock.infoplazaCalls().length, 1);
  const ip = res.body.infoplaza;
  assert.equal(ip.locationName, "Depok");
  assert.equal(ip.minutely.length, 12);
  assert.deepEqual(ip.minutely[0], {
    timeLocal: "2026-12-14T19:50",
    mmPerHour: 0.68,
    probPct: 100,
  });
  assert.equal(ip.hourly.length, 48);
  assert.equal(ip.daypartly.length, 8);
  assert.equal(ip.daily.length, 5);
});

test("detail: field hilang tetap null di semua array (bukan 0/kering)", () => {
  const clone = JSON.parse(JSON.stringify(MAGELANG_FIXTURE));
  delete clone.data.currently.humidity;
  delete clone.data.currently.windSpeed;
  delete clone.data.currently.windBearing;
  delete clone.data.currently.cloudCover;
  delete clone.data.currently.visibility;
  delete clone.data.minutely[0].precipIntensity;
  delete clone.data.minutely[0].precipProbability;
  delete clone.data.hourly[0].temperature;
  delete clone.data.hourly[0].precipIntensity;
  delete clone.data.hourly[0].precipProbability;
  delete clone.data.daypartly[0].precipIntensity;
  delete clone.data.daily[0].temperatureHigh;
  delete clone.data.daily[0].precipProbability;
  const ip = publicInfoplaza(normalizeInfoplaza(clone, FIXTURE_NOW));
  assert.equal(ip.currently.humidityPct, null);
  assert.equal(ip.currently.windKmh, null);
  assert.equal(ip.currently.windBearing, null);
  assert.equal(ip.currently.cloudCoverPct, null);
  assert.equal(ip.currently.visibilityKm, null);
  assert.equal(ip.currently.temp, 31); // field nyata tetap ada
  assert.equal(ip.minutely[0].mmPerHour, null);
  assert.equal(ip.minutely[0].probPct, null);
  assert.equal(ip.hourly[0].temp, null);
  assert.equal(ip.hourly[0].mmPerHour, null);
  assert.equal(ip.hourly[0].probPct, null);
  assert.equal(ip.daypartly[0].totalMm, null);
  assert.equal(ip.daily[0].tempMax, null);
  assert.equal(ip.daily[0].probPct, null);
  // Tanpa field mentah upstream di bentuk publik.
  for (const row of [...ip.hourly, ...ip.minutely]) {
    assert.ok(!("epoch" in row));
    assert.ok(!("precipIntensity" in row));
  }
});

test("detail absen: preset lain nol panggilan, tanpa key tidak ada seksi", async () => {
  const mockA = installMock();
  const resA = await runGet(mockA, YOGYAKARTA);
  assert.equal(mockA.infoplazaCalls().length, 0);
  assert.ok(!("infoplaza" in resA.body));

  const mockB = installMock();
  const resB = await runGet(mockB, NGAGLIK, { withKey: false });
  assert.equal(resB.status, 200);
  assert.equal(mockB.infoplazaCalls().length, 0);
  assert.ok(!("infoplaza" in resB.body));
});

test("UI: seksi detail tepat di bawah BMKG resmi, sebelum Yr.no", () => {
  const pageSource = readFileSync(
    new URL("../app/page.js", import.meta.url),
    "utf8",
  );
  const bmkgIdx = pageSource.indexOf('aria-label="BMKG resmi"');
  const detailIdx = pageSource.indexOf('aria-label="Detail Infoplaza"');
  const yrnoIdx = pageSource.indexOf('aria-label="Yr.no Norwegia"');
  assert.ok(bmkgIdx > -1 && detailIdx > bmkgIdx && yrnoIdx > detailIdx);
  for (const label of [
    "Kondisi sekarang",
    "Sejam ke depan (per 5 menit)",
    "Per jam — 48 jam",
    "Per periode (pagi, siang, malam, dini hari)",
    "Harian — 5 hari",
    "Total hujan (mm/periode)",
    "Total hujan (mm/hari)",
    "Hujan (mm/jam)",
    "table-scroll-tall",
  ]) {
    assert.ok(pageSource.includes(label), `label UI hilang: ${label}`);
  }
});
