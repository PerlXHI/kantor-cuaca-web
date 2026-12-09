"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const PRESETS = [
  { name: "Sukoharjo", lat: -7.6833, lon: 110.8333, adm4: "33.11.04.1012" },
  {
    name: "Kota Yogyakarta",
    lat: -7.7956,
    lon: 110.3695,
    adm4: "34.71.10.1001",
    note: "Kel. Ngupasan",
  },
  { name: "Kota Magelang", lat: -7.4706, lon: 110.2178, adm4: "33.71.03.1004" },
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

export default function Home() {
  const [loc, setLoc] = useState(PRESETS[0]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [radarKey, setRadarKey] = useState(0);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [showResults, setShowResults] = useState(false);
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

  // Pencarian lokasi (debounce).
  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(query.trim())}`);
        const json = await res.json();
        setResults(json.results || []);
        setShowResults(true);
      } catch {
        setResults([]);
      }
    }, 400);
    return () => clearTimeout(t);
  }, [query]);

  const pickLocation = (l) => {
    setLoc(l);
    setQuery("");
    setResults([]);
    setShowResults(false);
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
  const next24 = hours.filter((h) => h.time >= nowLocal).slice(0, 24);
  const verdictToday = data ? buildVerdict(hours.filter((h) => h.time >= nowLocal), todayStr) : null;
  const verdictTomorrow = data ? buildVerdict(hours, tomorrowDate) : null;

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
  const maxMm24 = Math.max(0, ...next24.map((h) => h.medianMm || 0));

  return (
    <main>
      <header className="page-head">
        <h1>🌧️ Prediksi Cuaca Cuy</h1>
        <p className="sub">
          Prakiraan hujan live dari beberapa sumber prakiraan + BMKG resmi. Data
          diambil langsung setiap kali halaman dibuka.
        </p>
      </header>

      <section className="card">
        <h2>Lokasi</h2>
        <div className="row">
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
          <div className="search-wrap">
            <input
              type="search"
              placeholder="Cari tempat lain… (mis. Solo, Semarang)"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => results.length && setShowResults(true)}
              onBlur={() => setTimeout(() => setShowResults(false), 200)}
            />
            {showResults && results.length > 0 && (
              <div className="search-results">
                {results.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onMouseDown={() =>
                      pickLocation({
                        name: r.name,
                        lat: r.latitude,
                        lon: r.longitude,
                        adm4: null,
                      })
                    }
                  >
                    {r.name}
                    {r.admin2 ? `, ${r.admin2}` : ""}
                    {r.admin1 ? `, ${r.admin1}` : ""}
                    {r.country ? ` — ${r.country}` : ""}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button type="button" className="btn" onClick={() => load(loc)} disabled={loading}>
            {loading ? "Memuat…" : "↻ Refresh"}
          </button>
        </div>
        <p className="small muted" style={{ margin: "10px 0 0" }}>
          Lokasi saat ini: <strong style={{ color: "var(--ink)" }}>{loc.name}</strong>
          {loc.note ? ` (${loc.note})` : ""} · {loc.lat.toFixed(4)}, {loc.lon.toFixed(4)}
          {data?.fetchedAt && (
            <>
              {" "}· Dibaca{" "}
              {new Date(data.fetchedAt).toLocaleString("id-ID", {
                timeZone: data.timezone || "Asia/Jakarta",
                weekday: "short",
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              })}{" "}
              WIB
            </>
          )}
        </p>
        {error && <div className="err" style={{ marginTop: 12 }}>Gagal memuat data: {error}</div>}
        {data?.errors && (
          <p className="small" style={{ color: "var(--warn)", margin: "10px 0 0" }}>
            Sebagian sumber gagal dibaca:{" "}
            {Object.entries(data.errors).map(([k, v]) => `${k}: ${v}`).join("; ")}
          </p>
        )}
      </section>

      {loading && !data && <p className="loading">Memuat prakiraan…</p>}

      {data && (
        <>
          <section className="card">
            <h2>Vonis</h2>
            <div className="verdict-grid">
              {[
                { title: `Hari ini — ${todayStr ? dayLabel(todayStr) : ""}`, v: verdictToday },
                { title: `Besok — ${tomorrowDate ? dayLabel(tomorrowDate) : ""}`, v: verdictTomorrow },
              ].map(({ title, v }) => (
                <div key={title} className="verdict">
                  <div className="muted small">{title}</div>
                  {v ? (
                    <>
                      <div className="big">{v.label}</div>
                      <span className={`pill ${v.level === "high" ? "high" : v.level === "medium" ? "medium" : v.label === "Kering" ? "dry" : "low"}`}>
                        {v.level === "high" ? "Keyakinan tinggi" : v.level === "medium" ? "Keyakinan sedang" : "Keyakinan rendah"}
                      </span>
                      {v.range && (
                        <p style={{ margin: "8px 0 4px" }}>
                          Jam hujan paling mungkin: <strong>{v.range} WIB</strong>
                          {v.blocks && v.blocks.length > 1 && (
                            <span className="muted small"> (juga {v.blocks.slice(1).join(", ")})</span>
                          )}
                        </p>
                      )}
                      <p style={{ margin: "4px 0" }}>
                        Jam paling deras: <strong>{hourLabel(v.heaviest.time)} WIB</strong> ·{" "}
                        {(v.heaviest.medianMm ?? 0).toFixed(1)} mm (
                        {rainIntensity(v.heaviest.medianMm)})
                      </p>
                      <p style={{ margin: "4px 0" }}>
                        Total hari ini: <strong>{v.totalMm.toFixed(1)} mm</strong> · peluang
                        tertinggi <strong>{v.probMax}%</strong>
                      </p>
                      <p className="small muted" style={{ margin: "8px 0 0" }}>{v.basis}</p>
                    </>
                  ) : (
                    <p className="muted">Tidak ada data untuk hari ini.</p>
                  )}
                </div>
              ))}
            </div>
            <p className="small muted" style={{ margin: "12px 0 0" }}>
              Catatan: jam hujan di atas bisa molor 1–3 jam dari yang tertulis. % artinya seberapa
              yakin bakal hujan, mm artinya seberapa banyak hujannya — baca keduanya bareng
              (penjelasan lengkap di bawah).
            </p>
          </section>

          <section className="card">
            <h2>Prakiraan harian — 4 hari</h2>
            <div className="day-grid">
              {(data.daily || []).map((d) => (
                <div key={d.date} className="day">
                  <div className="dow">{dayLabel(d.date)}</div>
                  <div className="big">{(dailyTotals[d.date] || 0).toFixed(1)} mm</div>
                  <div className="small">
                    Suhu {d.tempMin != null ? d.tempMin.toFixed(0) : "—"}–
                    {d.tempMax != null ? d.tempMax.toFixed(0) : "—"}°C
                  </div>
                  <div className="small">
                    Peluang tertinggi {d.probMax != null ? `${d.probMax}%` : "—"}
                  </div>
                  <div className="small muted">
                    Total hujan sehari
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <h2>
              Radar hujan live
              <span className="badge">Windy</span>
            </h2>
            <div className="row" style={{ marginBottom: 10 }}>
              <button type="button" className="btn" onClick={() => setRadarKey((k) => k + 1)}>
                ↻ Muat ulang radar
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
            <p className="small" style={{ margin: "10px 0 0" }}>
              <a href={windyFull} target="_blank" rel="noreferrer">
                Buka radar Windy layar penuh ↗
              </a>
              {" · "}
              <a href="https://www.bmkg.go.id/" target="_blank" rel="noreferrer">
                Radar BMKG (aplikasi Info BMKG) ↗
              </a>
            </p>
          </section>

          <section className="card">
            <h2>Per jam — 24 jam ke depan</h2>
            <div className="chart" aria-hidden="true">
              {next24.map((h) => (
                <div key={h.time} className="bar-col">
                  <div
                    className="bar"
                    style={{ height: `${maxMm24 > 0 ? Math.max(2, ((h.medianMm || 0) / maxMm24) * 100) : 2}%` }}
                    title={`${hourLabel(h.time)}: ${(h.medianMm ?? 0).toFixed(1)} mm, peluang ${h.prob ?? "—"}%`}
                  />
                  <span className="prob">{h.prob ?? "—"}%</span>
                  <span className="hh">{hourLabel(h.time)}</span>
                </div>
              ))}
            </div>
            <p className="legend">
              Batang = jumlah hujan per jam (mm). Angka di bawah batang = peluang hujan %.
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Jam</th>
                    <th className="num">Suhu</th>
                    <th className="num">Peluang hujan</th>
                    <th className="num">Jumlah hujan</th>
                    <th className="num">Sumber sepakat</th>
                    <th>Kondisi</th>
                  </tr>
                </thead>
                <tbody>
                  {next24.map((h) => (
                    <tr key={h.time}>
                      <td>{hourLabel(h.time)}</td>
                      <td className="num">{h.temp != null ? `${h.temp.toFixed(1)}°C` : "—"}</td>
                      <td className="num">{h.prob != null ? `${h.prob}%` : "—"}</td>
                      <td className="num">
                        {h.medianMm != null ? `${h.medianMm.toFixed(1)} mm` : "—"}
                      </td>
                      <td className="num">{h.agreement} dari 5</td>
                      <td>{wmoLabel(h.weatherCode)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <h2>
              BMKG resmi
              {data.bmkg?.lokasi && (
                <span className="badge">
                  {data.bmkg.lokasi.desa || data.bmkg.lokasi.kecamatan || ""}
                  {data.bmkg.lokasi.kotkab ? `, ${data.bmkg.lokasi.kotkab}` : ""}
                </span>
              )}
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
                BMKG resmi hanya tersedia untuk Sukoharjo, Kota Yogyakarta, dan Kota Magelang. Pilih
                salah satu dari tiga lokasi di atas untuk melihat prakiraan BMKG.
              </p>
            )}
          </section>

          <section className="card">
            <h2>Cara baca halaman ini</h2>
            <ul className="small" style={{ paddingLeft: 20, margin: "0 0 8px" }}>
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
              <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>{" "}
              (prakiraan &amp; peluang hujan) ·{" "}
              <a href="https://www.bmkg.go.id/" target="_blank" rel="noreferrer">BMKG</a>{" "}
              (prakiraan resmi) ·{" "}
              <a href="https://www.windy.com/" target="_blank" rel="noreferrer">Windy</a>{" "}
              (radar hujan live). Semua data diambil langsung dari sumber setiap kali halaman
              dibuka.
            </p>
          </footer>
        </>
      )}
    </main>
  );
}
