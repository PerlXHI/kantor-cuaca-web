import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// GET /api/search?q=Magelang — proxy geocoding Open-Meteo (tanpa API key).
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") || "").trim();
  if (q.length < 2) {
    return NextResponse.json({ results: [] });
  }
  const url =
    "https://geocoding-api.open-meteo.com/v1/search" +
    `?name=${encodeURIComponent(q)}&count=8&language=id&format=json`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const results = (data.results || []).map((r) => ({
      id: r.id,
      name: r.name,
      latitude: r.latitude,
      longitude: r.longitude,
      admin1: r.admin1 || null,
      admin2: r.admin2 || null,
      country: r.country || null,
      timezone: r.timezone || "Asia/Jakarta",
    }));
    return NextResponse.json({ results });
  } catch (e) {
    return NextResponse.json(
      { results: [], error: String(e.message || e) },
      { status: 502 },
    );
  }
}
