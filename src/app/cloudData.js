/**
 * Data for the cloud layers, all small and generated/fetched once:
 *  - a tileable noise texture (billowy cloud shapes, erosion detail, wisps) generated on the CPU,
 *  - a global "weather map" (low / mid / high cloud cover per 4 degree cell), taken from the free Open-Meteo
 *    weather model when reachable and otherwise generated procedurally, so clouds always exist.
 */

export const NOISE_SIZE = 512;
export const WEATHER_W = 90; // 4 degree cells, centres at lon -178..178
export const WEATHER_H = 45; // centres at lat 88..-88 (row 0 = north)

const wrap = (i, p) => ((i % p) + p) % p;

function hash2(ix, iy, seed) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

/** Value noise on a lattice that repeats every (px, py) cells. Returns 0..1. */
function vnoise(x, y, px, py, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = fade(x - xi);
  const fy = fade(y - yi);
  const x0 = wrap(xi, px);
  const x1 = wrap(xi + 1, px);
  const y0 = wrap(yi, py);
  const y1 = wrap(yi + 1, py);
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

function fbm(x, y, px, py, oct, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = 1;
  for (let o = 0; o < oct; o++) {
    sum += amp * vnoise(x * fx, y * fx, px * fx, py * fx, seed + o * 17);
    norm += amp;
    amp *= 0.5;
    fx *= 2;
  }
  return sum / norm;
}

/** Tileable Worley noise: distance to the nearest of one jittered point per cell. Roughly 0..1. */
function worley(x, y, period, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let best = 9;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = xi + i;
      const cy = yi + j;
      const hx = cx + hash2(wrap(cx, period), wrap(cy, period), seed);
      const hy = cy + hash2(wrap(cx, period), wrap(cy, period), seed + 101);
      const dx = x - hx;
      const dy = y - hy;
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
  }
  return Math.min(1, Math.sqrt(best) / 0.9);
}

function worleyFbm(x, y, period, oct, seed) {
  let sum = 0;
  let amp = 0.55;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < oct; o++) {
    sum += amp * (1 - worley(x * f, y * f, period * f, seed + o * 31));
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}

function stretch(values) {
  // Spread a channel over 0..255 using its 1% / 99% points so thresholds in the shader behave the same
  // whatever the exact noise statistics are.
  const sample = Array.from(values.filter((_, i) => i % 7 === 0)).sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.01)];
  const hi = sample[Math.floor(sample.length * 0.99)];
  const inv = 1 / Math.max(1e-6, hi - lo);
  for (let i = 0; i < values.length; i++) values[i] = Math.max(0, Math.min(1, (values[i] - lo) * inv));
}

/**
 * RGBA8, NOISE_SIZE^2, tileable:
 *  R billowy "Perlin-Worley" (cloud bodies), G Worley detail (edge erosion), B wisps (cirrus), A smooth large scale.
 */
export function generateCloudNoise(size = NOISE_SIZE) {
  const n = size * size;
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);
  const a = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const i = y * size + x;
      const p = fbm(u * 4, v * 4, 4, 4, 5, 3);
      const w = worleyFbm(u * 6, v * 6, 6, 3, 11);
      r[i] = p * 0.62 + w * 0.38;
      g[i] = worleyFbm(u * 8, v * 8, 8, 3, 23);
      b[i] = fbm(u * 6, v * 24, 6, 24, 4, 41);
      a[i] = fbm(u * 2, v * 2, 2, 2, 3, 53);
    }
  }
  [r, g, b, a].forEach(stretch);
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = Math.round(r[i] * 255);
    out[i * 4 + 1] = Math.round(g[i] * 255);
    out[i * 4 + 2] = Math.round(b[i] * 255);
    out[i * 4 + 3] = Math.round(a[i] * 255);
  }
  return out;
}


// ---- 3D noise volume: 64^3 voxels packed into a 2D atlas (8 x 8 slices of 66 px, each with a one pixel wrap
// border so the filtering stays seamless). Cesium has no 3D textures; the shader blends two slices by hand.
export const VOL_N = 64;
export const VOL_PAD = 66;
export const VOL_COLS = 8;
export const VOL_ATLAS = VOL_PAD * VOL_COLS; // 528
// Half-size copies (32^3, 16^3, 8^3) sit in a strip under the full volume, for cloud that is far away.
export const VOL_ATLAS_H = VOL_ATLAS + 4 * 34; // 664
const VOL_LEVELS = [
  { n: 64, x: 0, y: 0 },
  { n: 32, x: 0, y: 528 },
  { n: 16, x: 272, y: 528 },
  { n: 8, x: 416, y: 528 }
];

/** Average 2x2x2 voxels into one. */
function halveVolume(src, n) {
  const h = n / 2;
  const out = new Float32Array(h * h * h);
  for (let z = 0; z < h; z++)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < h; x++) {
        let sum = 0;
        for (let k = 0; k < 8; k++) {
          sum += src[((2 * z + (k >> 2)) * n + 2 * y + ((k >> 1) & 1)) * n + 2 * x + (k & 1)];
        }
        out[(z * h + y) * h + x] = sum / 8;
      }
  return out;
}

function hash3(ix, iy, iz, seed) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1440662683) + Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function vnoise3(x, y, z, per, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = fade(x - xi), fy = fade(y - yi), fz = fade(z - zi);
  const x0 = wrap(xi, per), x1 = wrap(xi + 1, per);
  const y0 = wrap(yi, per), y1 = wrap(yi + 1, per);
  const z0 = wrap(zi, per), z1 = wrap(zi + 1, per);
  const l = (a, b, t) => a + (b - a) * t;
  const c00 = l(hash3(x0, y0, z0, seed), hash3(x1, y0, z0, seed), fx);
  const c10 = l(hash3(x0, y1, z0, seed), hash3(x1, y1, z0, seed), fx);
  const c01 = l(hash3(x0, y0, z1, seed), hash3(x1, y0, z1, seed), fx);
  const c11 = l(hash3(x0, y1, z1, seed), hash3(x1, y1, z1, seed), fx);
  return l(l(c00, c10, fy), l(c01, c11, fy), fz);
}

function fbm3(x, y, z, per, oct, seed) {
  let sum = 0, amp = 0.5, norm = 0, f = 1;
  for (let o = 0; o < oct; o++) {
    sum += amp * vnoise3(x * f, y * f, z * f, per * f, seed + o * 17);
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}

function worley3(x, y, z, per, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let best = 9;
  for (let k = -1; k <= 1; k++) {
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const cx = xi + i, cy = yi + j, cz = zi + k;
        const wx = wrap(cx, per), wy = wrap(cy, per), wz = wrap(cz, per);
        const dx = x - (cx + hash3(wx, wy, wz, seed));
        const dy = y - (cy + hash3(wx, wy, wz, seed + 101));
        const dz = z - (cz + hash3(wx, wy, wz, seed + 202));
        const d = dx * dx + dy * dy + dz * dz;
        if (d < best) best = d;
      }
    }
  }
  return Math.min(1, Math.sqrt(best) / 0.95);
}

/**
 * Tileable 3D cloud noise as a VOL_ATLAS^2 RGBA8 atlas:
 *  R billowy Perlin-Worley (cloud bodies), G Worley (cauliflower detail / erosion), B wisps, A smooth.
 */
export function generateVolumeNoise() {
  const N = VOL_N;
  const n3 = N * N * N;
  const ch = [new Float32Array(n3), new Float32Array(n3), new Float32Array(n3), new Float32Array(n3)];
  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const u = x / N, v = y / N, w = z / N;
        const i = (z * N + y) * N + x;
        ch[0][i] = 0.6 * fbm3(u * 4, v * 4, w * 4, 4, 3, 5) + 0.4 * (1 - worley3(u * 4, v * 4, w * 4, 4, 11));
        ch[1][i] = 0.65 * (1 - worley3(u * 8, v * 8, w * 8, 8, 23)) + 0.35 * (1 - worley3(u * 16, v * 16, w * 16, 16, 29));
        ch[2][i] = fbm3(u * 8, v * 8, w * 8, 8, 3, 41);
        ch[3][i] = fbm3(u * 2, v * 2, w * 2, 2, 2, 53);
      }
    }
  }
  ch.forEach(stretch);
  const out = new Uint8Array(VOL_ATLAS * VOL_ATLAS_H * 4);
  let level = ch;
  for (const { n, x: lx, y: ly } of VOL_LEVELS) {
    if (n !== N) level = level.map((c) => halveVolume(c, n * 2));
    const pad = n + 2;
    for (let k = 0; k < n; k++) {
      const ox = lx + (k % VOL_COLS) * pad;
      const oy = ly + Math.floor(k / VOL_COLS) * pad;
      for (let ty = 0; ty < pad; ty++) {
        const vy = wrap(ty - 1, n);
        for (let tx = 0; tx < pad; tx++) {
          const src = (k * n + vy) * n + wrap(tx - 1, n);
          const dst = ((oy + ty) * VOL_ATLAS + ox + tx) * 4;
          for (let c = 0; c < 4; c++) out[dst + c] = Math.round(level[c][src] * 255);
        }
      }
    }
  }
  return out;
}

/** Plausible global cloud cover without any data: wet equator, dry subtropics, stormy mid-latitudes. */
export function proceduralWeather() {
  const out = new Uint8Array(WEATHER_W * WEATHER_H * 4);
  for (let j = 0; j < WEATHER_H; j++) {
    const lat = 88 - 4 * j;
    const al = Math.abs(lat);
    const itcz = Math.exp(-Math.pow((al - 4) / 9, 2));
    const storm = Math.exp(-Math.pow((al - 55) / 14, 2));
    const dry = Math.exp(-Math.pow((al - 25) / 8, 2));
    for (let i = 0; i < WEATHER_W; i++) {
      const lon = -178 + 4 * i;
      const k = (j * WEATHER_W + i) * 4;
      const nz = fbm(i / 9, j / 9, 10, 5, 4, 77);
      const nz2 = fbm(i / 6 + 3, j / 6 + 3, 15, 8, 3, 91);
      const low = 0.42 + 0.55 * nz - 0.30 * dry + 0.2 * storm + 0.15 * itcz;
      const mid = 0.30 + 0.5 * nz2 - 0.22 * dry + 0.3 * storm + 0.15 * itcz;
      const high = 0.22 + 0.5 * nz - 0.15 * dry + 0.2 * itcz + 0.1 * storm;
      out[k] = Math.round(255 * Math.max(0, Math.min(1, low)));
      out[k + 1] = Math.round(255 * Math.max(0, Math.min(1, mid)));
      out[k + 2] = Math.round(255 * Math.max(0, Math.min(1, high)));
      out[k + 3] = 255;
      void lon;
    }
  }
  return out;
}

const CACHE_KEY = 'earth-twin-weather-v1';
const CACHE_MAX_AGE_MS = 3 * 3600 * 1000;

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const { t, d } = JSON.parse(raw);
    if (Date.now() - t > CACHE_MAX_AGE_MS) return null;
    const bin = atob(d);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr.length === WEATHER_W * WEATHER_H * 4 ? arr : null;
  } catch (e) {
    return null;
  }
}

function writeCache(arr) {
  try {
    let s = '';
    for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
    localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), d: btoa(s) }));
  } catch (e) {}
}

/** Current low/mid/high cloud cover from Open-Meteo on a 4 degree grid, or null when unreachable. */
export async function fetchWeatherGrid() {
  const cached = readCache();
  if (cached) return cached;

  // Open-Meteo bills one call per location (600 a minute free), so ask for an 8 degree grid, a batch at a
  // time with pauses, and spread it onto the 4 degree texture. Anything that fails keeps the procedural sky.
  const CW = 45;
  const CH = 23;
  const lats = [];
  const lons = [];
  for (let j = 0; j < CH; j++) {
    for (let i = 0; i < CW; i++) {
      lats.push(88 - 8 * j);
      lons.push(-176 + 8 * i);
    }
  }
  const coarse = new Float32Array(CW * CH * 3);
  const BATCH = 100;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let s = 0; s < lats.length; s += BATCH) {
    const la = lats.slice(s, s + BATCH).join(',');
    const lo = lons.slice(s, s + BATCH).join(',');
    const url =
      'https://api.open-meteo.com/v1/forecast?latitude=' + la + '&longitude=' + lo +
      '&current=cloud_cover_low,cloud_cover_mid,cloud_cover_high';
    let json = null;
    for (let attempt = 0; attempt < 2 && !json; attempt++) {
      try {
        const res = await fetch(url);
        if (res.ok) json = await res.json();
        else await sleep(30000);
      } catch (e) {
        await sleep(30000);
      }
    }
    if (!json) return null;
    (Array.isArray(json) ? json : [json]).forEach((pt, idx) => {
      const k = (s + idx) * 3;
      coarse[k] = pt.current?.cloud_cover_low ?? 0;
      coarse[k + 1] = pt.current?.cloud_cover_mid ?? 0;
      coarse[k + 2] = pt.current?.cloud_cover_high ?? 0;
    });
    await sleep(14000);
  }
  const out = new Uint8Array(WEATHER_W * WEATHER_H * 4);
  for (let j = 0; j < WEATHER_H; j++) {
    for (let i = 0; i < WEATHER_W; i++) {
      const cx = (-178 + 4 * i + 176) / 8;
      const cy = Math.min(Math.max((88 - 4 * j - 0) , -88), 88);
      const fy = (88 - cy) / 8;
      const x0 = Math.floor(cx);
      const y0 = Math.min(Math.floor(fy), CH - 2);
      const tx = cx - x0;
      const ty = fy - y0;
      const k = (j * WEATHER_W + i) * 4;
      for (let c = 0; c < 3; c++) {
        const g = (xx, yy) => coarse[(yy * CW + (((xx % CW) + CW) % CW)) * 3 + c];
        const v = (1 - ty) * ((1 - tx) * g(x0, y0) + tx * g(x0 + 1, y0)) + ty * ((1 - tx) * g(x0, y0 + 1) + tx * g(x0 + 1, y0 + 1));
        out[k + c] = Math.round(2.55 * v);
      }
      out[k + 3] = 255;
    }
  }
  writeCache(out);
  return out;
}
