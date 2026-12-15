import { NOAA_AURORA_URL } from '../config/endpoints.js';

/**
 * Where the aurora is: a 1° map of how strong it is, rows from the north pole down, columns from 180° W.
 *
 * Near the present it is NOAA's OVATION forecast (about an hour ahead, updated every few minutes). For any other time
 * set on the clock, or if NOAA cannot be reached, it is the usual pattern on a quiet night: a ring around each
 * magnetic pole, widest of the equator and brightest on the side facing away from the Sun.
 */
export const MAP_W = 360;
export const MAP_H = 181;
/** North geomagnetic pole (the southern one is opposite). */
export const MAGNETIC_POLE = { lat: 80.8, lon: -72.8 };

const RAD = Math.PI / 180;
const LIVE_WINDOW_MS = 3 * 3600_000;
const REFRESH_MS = 10 * 60_000;

export const toVector = (lat, lon) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export const POLE = toVector(MAGNETIC_POLE.lat, MAGNETIC_POLE.lon);
export const MAG_X = unit(cross([0, 0, 1], POLE));
export const MAG_Y = cross(POLE, MAG_X);

/** The usual quiet-night ring, for a Sun direction (earth-fixed unit vector). */
function typicalMap(sun) {
  const map = new Uint8Array(MAP_W * MAP_H);
  const sunAz = Math.atan2(dot(sun, MAG_Y), dot(sun, MAG_X));
  for (let j = 0; j < MAP_H; j++) {
    for (let i = 0; i < MAP_W; i++) {
      const p = toVector(90 - j, i - 180);
      const z = dot(p, POLE);
      const mlat = Math.asin(Math.min(1, Math.abs(z))) / RAD;
      if (mlat < 55) continue;
      // Angle from the midnight side of this magnetic pole.
      const night = Math.cos(Math.atan2(dot(p, MAG_Y), dot(p, MAG_X)) - sunAz - Math.PI);
      const centre = 71.5 - 4.5 * night;
      const strength = Math.exp(-(((mlat - centre) / 3.2) ** 2)) * (0.45 + 0.4 * (0.5 + 0.5 * night));
      map[j * MAP_W + i] = Math.round(strength * 255);
    }
  }
  return map;
}

async function fetchForecast() {
  const res = await fetch(NOAA_AURORA_URL, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`aurora forecast ${res.status}`);
  const json = await res.json();
  const map = new Uint8Array(MAP_W * MAP_H);
  for (const [lon, lat, probability] of json.coordinates) {
    // 2 % is nothing to see, 35 % a bright display.
    const t = Math.min(1, Math.max(0, (probability - 2) / 33));
    map[(90 - lat) * MAP_W + ((lon + 180) % MAP_W)] = Math.round(t * t * (3 - 2 * t) * 255);
  }
  return { map, time: Date.parse(json['Forecast Time']) };
}

export function createAuroraData() {
  let forecast = null;
  let fetchedAt = -Infinity;
  let pending = null;
  let typical = null;
  let typicalAt = -Infinity;
  const current = { map: null, live: false };

  return {
    /**
     * The map for the time on the clock (ms) and its Sun direction. Cheap to call every frame; `map` changes identity
     * only when the data does.
     */
    update(time, sun) {
      const nearNow = Math.abs(time - Date.now()) < LIVE_WINDOW_MS;
      if (nearNow && !pending && performance.now() - fetchedAt > REFRESH_MS) {
        fetchedAt = performance.now();
        pending = fetchForecast()
          .then((f) => (forecast = f))
          .catch(() => {})
          .finally(() => (pending = null));
      }
      if (nearNow && forecast && Math.abs(time - forecast.time) < LIVE_WINDOW_MS) {
        current.map = forecast.map;
        current.live = true;
      } else {
        if (!typical || Math.abs(time - typicalAt) > REFRESH_MS) {
          typical = typicalMap(sun);
          typicalAt = time;
        }
        current.map = typical;
        current.live = false;
      }
      return current;
    },
    /** Resolves once a forecast request that is on its way has finished. */
    settled: () => pending ?? Promise.resolve()
  };
}

/**
 * The nearest strong aurora in a dark sky: { lat, lon } of its brightest part, or null.
 * `from` and `sun` are earth-fixed unit vectors.
 */
export function findNearestAurora(map, from, sun) {
  const cells = [];
  let best = 0;
  for (let j = 0; j < MAP_H; j++) {
    for (let i = 0; i < MAP_W; i++) {
      const value = map[j * MAP_W + i];
      if (value < 20) continue;
      const v = toVector(90 - j, i - 180);
      if (dot(v, sun) > -0.17) continue; // the Sun less than 10° down: sky too bright
      cells.push({ lat: 90 - j, lon: i - 180, v, value });
      best = Math.max(best, value);
    }
  }
  if (!cells.length) return null;
  let strong = cells.filter((c) => c.value >= best * 0.45);
  // Rather a spot whose viewing place is in full night (Sun 12° down) than one still in dusk.
  const dark = strong.filter((c) => {
    const view = viewpointFor(c);
    return dot(toVector(view.lat, view.lon), sun) < -0.21;
  });
  if (dark.length) strong = dark;
  const near = strong.reduce((a, b) => (dot(b.v, from) > dot(a.v, from) ? b : a));
  // From the nearest edge, step to the brightest part close by.
  return (dark.length ? strong : cells).filter((c) => dot(c.v, near.v) > Math.cos(5 * RAD)).reduce((a, b) => (b.value > a.value ? b : a));
}

/** A place to watch `target` from: `degrees` towards the magnetic equator, with the compass heading to face it. */
export function viewpointFor(target, degrees = 3.3) {
  const t = toVector(target.lat, target.lon);
  const pole = dot(t, POLE) >= 0 ? POLE : [-POLE[0], -POLE[1], -POLE[2]];
  const toPole = unit([pole[0] - t[0] * dot(t, pole), pole[1] - t[1] * dot(t, pole), pole[2] - t[2] * dot(t, pole)]);
  const a = degrees * RAD;
  const o = [0, 1, 2].map((k) => t[k] * Math.cos(a) - toPole[k] * Math.sin(a));
  const lat = Math.asin(o[2]) / RAD;
  const lon = Math.atan2(o[1], o[0]) / RAD;
  const east = unit(cross([0, 0, 1], o));
  const north = cross(o, east);
  const d = [t[0] - o[0], t[1] - o[1], t[2] - o[2]];
  return { lat, lon, heading: Math.atan2(dot(d, east), dot(d, north)) };
}
