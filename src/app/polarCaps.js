import * as Cesium from 'cesium';
import { GIBS_POLAR_VIIRS_TILES } from '../config/endpoints.js';

/**
 * Web Mercator imagery (Esri) ends near +-85 degrees, so the poles had no picture. NASA GIBS serves
 * VIIRS true-colour in the native polar stereographic projections (EPSG:3413 Arctic, EPSG:3031
 * Antarctic), which are clean at the poles (the lat/lon version of the same product is badly
 * distorted there). Cesium only drapes geographic / Web Mercator tiles, so these providers build each
 * geographic tile on demand by resampling the polar tiles (inverse projection per output pixel).
 *
 * Each cap uses a fixed summer date so the pole is in daylight in the composite: June for the
 * Arctic, December for Antarctica. Clouds are part of the picture, which suits ice caps. The caps fade in
 * between FADE_START_DEG and FADE_END_DEG of latitude, under the point where Esri ends, so there is
 * no visible seam.
 */
const FADE_START_DEG = 78;
const FADE_END_DEG = 84.5;
const SRC_TILE = 512;
const SRC_EXTENT_M = 4194304; // the GIBS polar grids span +-4194304 m
const SRC_MAX_LEVEL = 5; // 256 m/px
const MAX_SRC_TILES = 9;
const OUT_SIZE = 512;

const A = 6378137;
const E = 0.0818191908426215; // WGS84 first eccentricity
const D2R = Math.PI / 180;

const POLES = {
  north: { epsg: 3413, date: '2024-06-21', latTs: 70, lon0: -45, sign: 1 },
  south: { epsg: 3031, date: '2024-12-21', latTs: -71, lon0: 0, sign: -1 }
};

const tFn = (phi) => {
  const s = Math.sin(phi);
  return Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - E * s) / (1 + E * s), E / 2);
};

/** lon/lat (degrees) -> polar stereographic metres for the pole (ellipsoidal, Snyder). */
function makeProjector(pole) {
  const sgn = pole.sign;
  const phiC = Math.abs(pole.latTs) * D2R;
  const mC = Math.cos(phiC) / Math.sqrt(1 - E * E * Math.sin(phiC) ** 2);
  const tC = tFn(phiC);
  return (lonDeg, latDeg) => {
    const t = tFn(sgn * latDeg * D2R);
    const rho = (A * mC * t) / tC;
    const dl = (lonDeg - pole.lon0) * D2R;
    return { x: rho * Math.sin(dl), y: -sgn * rho * Math.cos(dl) };
  };
}

const smooth = (t) => {
  t = Math.min(1, Math.max(0, t));
  return t * t * (3 - 2 * t);
};
const alphaAt = (latDeg) => smooth((Math.abs(latDeg) - FADE_START_DEG) / (FADE_END_DEG - FADE_START_DEG));

function loadImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function createCapProvider(key) {
  const pole = POLES[key];
  const project = makeProjector(pole);
  const north = pole.sign > 0;
  const tilingScheme = new Cesium.GeographicTilingScheme();
  const urlFor = (z, row, col) =>
    GIBS_POLAR_VIIRS_TILES.replace('{epsg}', pole.epsg).replace('{date}', pole.date).replace('{z}', z).replace('{row}', row).replace('{col}', col);

  const provider = new Cesium.UrlTemplateImageryProvider({
    url: 'about:blank', // unused: requestImage is replaced below
    tilingScheme,
    tileWidth: OUT_SIZE,
    tileHeight: OUT_SIZE,
    maximumLevel: 7,
    hasAlphaChannel: true,
    rectangle: north
      ? Cesium.Rectangle.fromDegrees(-180, FADE_START_DEG, 180, 90)
      : Cesium.Rectangle.fromDegrees(-180, -90, 180, -FADE_START_DEG),
    credit: new Cesium.Credit('Imagery © NASA GIBS / VIIRS')
  });

  provider.requestImage = async (x, y, level) => {
    const rect = tilingScheme.tileXYToRectangle(x, y, level);
    const west = Cesium.Math.toDegrees(rect.west);
    const east = Cesium.Math.toDegrees(rect.east);
    const nDeg = Cesium.Math.toDegrees(rect.north);
    const sDeg = Cesium.Math.toDegrees(rect.south);

    // Latitude range of this tile that is inside the cap (alpha > 0).
    const capLo = north ? Math.max(sDeg, FADE_START_DEG) : sDeg;
    const capHi = north ? nDeg : Math.min(nDeg, -FADE_START_DEG);
    if (capHi <= capLo) return undefined;

    // Source level: match the output pixel size along latitude (metres per pixel).
    const metresPerPx = ((nDeg - sDeg) * D2R * A) / OUT_SIZE;
    let zs = Math.min(SRC_MAX_LEVEL, Math.max(0, Math.ceil(Math.log2(8192 / metresPerPx))));

    // Pixel -> (lon, lat); rows run north to south.
    const lonAt = (i) => west + ((i + 0.5) / OUT_SIZE) * (east - west);
    const latAt = (j) => nDeg - ((j + 0.5) / OUT_SIZE) * (nDeg - sDeg);

    // Bounding source tile range from a coarse grid of the tile's cap area.
    let range;
    for (;;) {
      const res = 8192 / 2 ** zs; // metres per source pixel
      let minC = Infinity, maxC = -Infinity, minR = Infinity, maxR = -Infinity;
      for (let a = 0; a <= 8; a++) {
        for (let b = 0; b <= 8; b++) {
          const lon = west + (a / 8) * (east - west);
          const lat = capLo + (b / 8) * (capHi - capLo);
          const p = project(lon, lat);
          const c = (p.x + SRC_EXTENT_M) / res;
          const r = (SRC_EXTENT_M - p.y) / res;
          minC = Math.min(minC, c); maxC = Math.max(maxC, c);
          minR = Math.min(minR, r); maxR = Math.max(maxR, r);
        }
      }
      const t0 = Math.floor((minC - 2) / SRC_TILE), t1 = Math.floor((maxC + 2) / SRC_TILE);
      const u0 = Math.floor((minR - 2) / SRC_TILE), u1 = Math.floor((maxR + 2) / SRC_TILE);
      const n = (t1 - t0 + 1) * (u1 - u0 + 1);
      range = { res, t0, t1, u0, u1 };
      if (n <= MAX_SRC_TILES || zs === 0) break;
      zs--;
    }
    const { res, t0, t1, u0, u1 } = range;
    const perSide = 2 ** (zs + 1); // tiles per side at this level
    const cols = t1 - t0 + 1;
    const rows = u1 - u0 + 1;

    // Fetch the source tiles and assemble them into one mosaic.
    const mosaic = document.createElement('canvas');
    mosaic.width = cols * SRC_TILE;
    mosaic.height = rows * SRC_TILE;
    const mctx = mosaic.getContext('2d', { willReadFrequently: true });
    const jobs = [];
    for (let r = u0; r <= u1; r++) {
      for (let c = t0; c <= t1; c++) {
        if (r < 0 || c < 0 || r >= perSide || c >= perSide) continue;
        jobs.push(
          loadImage(urlFor(zs, r, c)).then((img) => {
            if (img) mctx.drawImage(img, (c - t0) * SRC_TILE, (r - u0) * SRC_TILE);
          })
        );
      }
    }
    await Promise.all(jobs);
    const src = mctx.getImageData(0, 0, mosaic.width, mosaic.height);
    const sw = src.width;
    const sh = src.height;
    const sd = src.data;

    const out = new ImageData(OUT_SIZE, OUT_SIZE);
    const od = out.data;
    const ox = t0 * SRC_TILE;
    const oy = u0 * SRC_TILE;
    for (let j = 0; j < OUT_SIZE; j++) {
      const lat = latAt(j);
      const alpha = alphaAt(lat);
      if (alpha <= 0.002) continue;
      for (let i = 0; i < OUT_SIZE; i++) {
        const p = project(lonAt(i), lat);
        // Source pixel centre coordinates (bilinear around them).
        const fx = (p.x + SRC_EXTENT_M) / res - ox - 0.5;
        const fy = (SRC_EXTENT_M - p.y) / res - oy - 0.5;
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const tx = fx - x0, ty = fy - y0;
        const xa = Math.min(sw - 1, Math.max(0, x0)), xb = Math.min(sw - 1, Math.max(0, x0 + 1));
        const ya = Math.min(sh - 1, Math.max(0, y0)), yb = Math.min(sh - 1, Math.max(0, y0 + 1));
        const i00 = (ya * sw + xa) * 4, i10 = (ya * sw + xb) * 4, i01 = (yb * sw + xa) * 4, i11 = (yb * sw + xb) * 4;
        const o = (j * OUT_SIZE + i) * 4;
        const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
        od[o] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
        od[o + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
        od[o + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
        od[o + 3] = 255 * alpha;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = OUT_SIZE;
    canvas.height = OUT_SIZE;
    canvas.getContext('2d').putImageData(out, 0, 0);
    return canvas;
  };
  return provider;
}

/** Adds the two polar-cap layers on top of the base imagery. Returns the layers. */
export function addPolarCaps(viewer) {
  const layers = viewer.imageryLayers;
  return [layers.addImageryProvider(createCapProvider('north')), layers.addImageryProvider(createCapProvider('south'))];
}
