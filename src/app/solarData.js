import { NOAA_SOLAR_REGIONS_URL, NOAA_XRAY_FLARES_URL } from '../config/endpoints.js';

/**
 * What the Sun is doing now, from NOAA's Space Weather Prediction Center: the numbered active regions (position given as
 * heliographic latitude and longitude from the middle of the disc as seen from the Earth, size, and chance of flares) and
 * the last week's X-ray flares. Asked for once per half hour at most, and kept in the browser between visits.
 */
const KEY = 'earth-twin-solar';
const FRESH_MS = 30 * 60_000;

const FACTOR = { A: 1e-8, B: 1e-7, C: 1e-6, M: 1e-5, X: 1e-4 };
export const fluxOf = (cls) => {
  const m = /^([ABCMX])(\d+(?:\.\d+)?)/.exec(cls ?? '');
  return m ? FACTOR[m[1]] * Number(m[2]) : 0;
};

const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
};

export async function loadSolarActivity() {
  let cached = null;
  try {
    cached = JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    cached = null;
  }
  if (cached && Date.now() - cached.t < FRESH_MS) return cached.data;
  try {
    const [regions, flares] = await Promise.all([get(NOAA_SOLAR_REGIONS_URL), get(NOAA_XRAY_FLARES_URL)]);
    const data = {
      regions: regions
        .filter((r) => Number.isFinite(r.latitude) && Number.isFinite(r.longitude) && r.area > 0)
        .map((r) => ({
          id: r.region, lat: r.latitude, lon: r.longitude, area: r.area, spots: r.number_spots ?? 0, observed: r.observed_date,
          prob: Math.max(r.c_flare_probability ?? 0, 2 * (r.m_flare_probability ?? 0), 4 * (r.x_flare_probability ?? 0))
        })),
      flares: flares.map((f) => ({ begin: Date.parse(f.begin_time), max: Date.parse(f.max_time), end: Date.parse(f.end_time), flux: f.max_xrlong ?? fluxOf(f.max_class), cls: f.max_class }))
    };
    try {
      localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), data }));
    } catch { /* storage full or off: fine */ }
    return data;
  } catch (e) {
    console.warn('Solar activity not loaded', e);
    return cached?.data ?? null;
  }
}
