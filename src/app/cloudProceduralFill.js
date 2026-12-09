// Fills holes in the satellite cloud mask (swath gaps, missing hemisphere data)
// with procedural clouds. Noise is sampled on a cylinder (cos/sin of longitude)
// so there is no seam at the antimeridian.

import { mulberry32 } from './cloudSprites.js';

const PROC_WIDTH = 1024;
const PROC_HEIGHT = 512;
const COV_WIDTH = 128;
const COV_HEIGHT = 64;

function makeNoise3(seed) {
  const rng = mulberry32(seed);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

  const lat = (x, y, z) => perm[(perm[(perm[x & 255] + y) & 255] + z) & 255] / 255;
  const sm = (t) => t * t * (3 - 2 * t);

  return function noise3(x, y, z) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const u = sm(x - xi);
    const v = sm(y - yi);
    const w = sm(z - zi);

    const c000 = lat(xi, yi, zi);
    const c100 = lat(xi + 1, yi, zi);
    const c010 = lat(xi, yi + 1, zi);
    const c110 = lat(xi + 1, yi + 1, zi);
    const c001 = lat(xi, yi, zi + 1);
    const c101 = lat(xi + 1, yi, zi + 1);
    const c011 = lat(xi, yi + 1, zi + 1);
    const c111 = lat(xi + 1, yi + 1, zi + 1);

    const x00 = c000 + (c100 - c000) * u;
    const x10 = c010 + (c110 - c010) * u;
    const x01 = c001 + (c101 - c001) * u;
    const x11 = c011 + (c111 - c011) * u;
    const y0 = x00 + (x10 - x00) * v;
    const y1 = x01 + (x11 - x01) * v;
    return y0 + (y1 - y0) * w;
  };
}

function fbm3(noise, x, y, z, octaves) {
  let v = 0;
  let amp = 0.5;
  let f = 1;
  for (let i = 0; i < octaves; i++) {
    v += amp * noise(x * f, y * f, z * f);
    f *= 2.03;
    amp *= 0.5;
  }
  return v;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Plausible global cloud climatology: wet ITCZ + mid-latitude storm tracks, dry subtropics. */
function latitudeWeight(latDeg) {
  const itcz = Math.exp(-((latDeg - 5) ** 2) / (2 * 9 ** 2));
  const stormN = Math.exp(-((latDeg - 50) ** 2) / (2 * 13 ** 2));
  const stormS = Math.exp(-((latDeg + 52) ** 2) / (2 * 13 ** 2));
  const dryN = Math.exp(-((latDeg - 22) ** 2) / (2 * 8 ** 2));
  const dryS = Math.exp(-((latDeg + 22) ** 2) / (2 * 8 ** 2));
  const w = 0.55 + 0.5 * (itcz + stormN + stormS) - 0.3 * (dryN + dryS);
  return Math.max(0.18, Math.min(1.1, w));
}

/**
 * Composites procedural clouds into `maskCanvas` wherever real satellite
 * coverage is sparse. Mutates and returns the mask canvas.
 */
export function fillMaskGapsWithProceduralClouds(maskCanvas, seed = 1337) {
  // 1) Low-res, blurred coverage map of the real mask.
  const covCanvas = document.createElement('canvas');
  covCanvas.width = COV_WIDTH;
  covCanvas.height = COV_HEIGHT;
  const covCtx = covCanvas.getContext('2d');
  covCtx.filter = 'blur(3px)';
  covCtx.drawImage(maskCanvas, 0, 0, COV_WIDTH, COV_HEIGHT);
  covCtx.filter = 'none';
  const cov = covCtx.getImageData(0, 0, COV_WIDTH, COV_HEIGHT).data;

  // 2) Procedural cloud field, masked to the gaps.
  const noise = makeNoise3(seed);
  const proc = document.createElement('canvas');
  proc.width = PROC_WIDTH;
  proc.height = PROC_HEIGHT;
  const pctx = proc.getContext('2d');
  const img = pctx.createImageData(PROC_WIDTH, PROC_HEIGHT);
  const data = img.data;

  const FREQ = 3.1;
  for (let y = 0; y < PROC_HEIGHT; y++) {
    const latDeg = 90 - (y / PROC_HEIGHT) * 180;
    const latW = latitudeWeight(latDeg);
    const lz = (latDeg / 90) * FREQ * 1.15 + 31.7;
    const covY = Math.min(COV_HEIGHT - 1, Math.floor((y / PROC_HEIGHT) * COV_HEIGHT));

    for (let x = 0; x < PROC_WIDTH; x++) {
      const lonRad = ((x / PROC_WIDTH) * 360 - 180) * (Math.PI / 180);
      const nx = Math.cos(lonRad) * FREQ + 17.3;
      const ny = Math.sin(lonRad) * FREQ + 11.9;

      // Domain warp gives clouds their stretched, streaky structure.
      const q = noise(nx * 1.7 + 5.2, ny * 1.7 + 9.1, lz * 1.7);
      const base = fbm3(noise, nx + q * 1.4, ny + q * 1.4, lz, 5);
      const detail = noise(nx * 6.1, ny * 6.1, lz * 6.1);

      let shape = smoothstep(0.46, 0.64, base) * (0.72 + 0.28 * detail);
      shape *= latW;

      const covX = Math.min(COV_WIDTH - 1, Math.floor((x / PROC_WIDTH) * COV_WIDTH));
      const coverage = cov[(covY * COV_WIDTH + covX) * 4 + 3] / 255;
      // Only fill where the real mask is sparse; fade out as real data appears.
      const gapWeight = 1 - smoothstep(0.05, 0.24, coverage);

      const alpha = Math.min(1, shape * gapWeight * 0.95);
      if (alpha < 0.02) continue;

      const i = (y * PROC_WIDTH + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(alpha * 255);
    }
  }
  pctx.putImageData(img, 0, 0);

  // 3) Composite into the full-resolution mask with a soft edge.
  const mctx = maskCanvas.getContext('2d');
  mctx.save();
  mctx.filter = 'blur(1px)';
  mctx.drawImage(proc, 0, 0, maskCanvas.width, maskCanvas.height);
  mctx.restore();
  return maskCanvas;
}
