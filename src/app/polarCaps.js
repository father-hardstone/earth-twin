import * as Cesium from 'cesium';
import { GIBS_POLAR_VIIRS_TILES, GIBS_POLAR_SEA_ICE_TILES } from '../config/endpoints.js';

/**
 * Web Mercator imagery (Esri) ends near +-85 degrees, so the poles had no picture. This adds the polar
 * caps from NASA GIBS, in the native polar stereographic grids (EPSG:3413 Arctic, EPSG:3031 Antarctic),
 * which are clean at the poles (the lat/lon version of the same products is badly distorted there).
 * Cesium only drapes geographic / Web Mercator tiles, so each geographic tile is built on demand by
 * resampling the polar tiles (inverse projection per output pixel).
 *
 * Two data streams are merged:
 *  - VIIRS true-colour daily composite (250 m): what the surface looks like;
 *  - AMSR2 sea-ice concentration (12 km): where there is ice.
 * The photo is shown only where the ice data says there is sea ice (soft edge, so the ice pack keeps its
 * real ragged outline). Open sea and land are left to the base map underneath. The ice sensor has a
 * small blind spot at the very pole, and Esri has no imagery past ~85 degrees, so above
 * FILL_START..FILL_END degrees the photo is shown regardless (it is open water or ice, as it really is).
 *
 * Each cap uses a fixed date for both streams (they must agree): the Arctic in June and Antarctica in
 * December, when each pole is in daylight and the photo is not black. It is a seasonal snapshot, not live.
 */
const FILL_START_DEG = 83;
const FILL_END_DEG = 84.8;
const CAP_LAT_DEG = 50; // the ice layer may reach down to here
const ICE_ON_LOW = 0.12; // concentration (0..1) where the photo starts to show...
const ICE_ON_HIGH = 0.4; // ...and is fully shown
const SRC_TILE = 512;
const SRC_EXTENT_M = 4194304; // the GIBS polar grids span +-4194304 m
const PHOTO_MAX_LEVEL = 5; // 250 m set: 256 m/px
const ICE_MAX_LEVEL = 3; // 1 km set: 1024 m/px (the data itself is 12 km)
const MAX_SRC_TILES = 9;
const OUT_SIZE = 512;

const A = 6378137;
const E = 0.0818191908426215; // WGS84 first eccentricity
const D2R = Math.PI / 180;

const POLES = {
  north: { epsg: 3413, date: '2024-06-21', latTs: 70, lon0: -45, sign: 1 },
  south: { epsg: 3031, date: '2024-12-21', latTs: -71, lon0: 0, sign: -1 }
};

// The ice layer's palette: colour index i (0..100) is i % concentration. Hex RGB triples, in order.
const ICE_PALETTE_HEX =
  '1111110e000e1c001c3200324000404e004e630063710071870087950095a300a3b800b8c600c6dc00dcea00eaf800f8f100ffe300ffcd00ffbf00ffb100ff9c00ff8e00ff7f00ff6a00ff5c00ff4700ff3900ff2a00ff1500ff0700ff0010ff0021ff0031ff004aff005aff0073ff0084ff0094ff00adff00bdff00ceff00e6ff00f7ff00faf100f6e300f1d400eabf00e5b100de9c00d98e00d47f00cd6a00c95c00c24700bd3900b82a00b11500ac070faf001eb4002db90044c10053c60062cb0078d20087d7009edf00ade400bce900d2f000e1f500f8fd00fff800ffea00ffd400ffc600ffb100ffa300ff9500ff7f00ff7100ff6300ff4e00ff4000ff2a00ff1c00ff0e00ff0909ff1a1aff3333ff4444ff5555ff6f6fff8080ff9999ffaaaaffbbbbffd5d5ffe6e6ffffff';
const ICE_LUT = new Map();
for (let i = 1; i <= 100; i++) ICE_LUT.set(parseInt(ICE_PALETTE_HEX.slice(i * 6, i * 6 + 6), 16), i / 100);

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

function loadImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** Source tile range covering the cap part of an output tile at a given source level. */
function sourceRange(project, west, east, capLo, capHi, level) {
  const res = 8192 / 2 ** level; // metres per source pixel
  let minC = Infinity, maxC = -Infinity, minR = Infinity, maxR = -Infinity;
  for (let a = 0; a <= 8; a++) {
    for (let b = 0; b <= 8; b++) {
      const p = project(west + (a / 8) * (east - west), capLo + (b / 8) * (capHi - capLo));
      const c = (p.x + SRC_EXTENT_M) / res;
      const r = (SRC_EXTENT_M - p.y) / res;
      minC = Math.min(minC, c); maxC = Math.max(maxC, c);
      minR = Math.min(minR, r); maxR = Math.max(maxR, r);
    }
  }
  const t0 = Math.floor((minC - 2) / SRC_TILE), t1 = Math.floor((maxC + 2) / SRC_TILE);
  const u0 = Math.floor((minR - 2) / SRC_TILE), u1 = Math.floor((maxR + 2) / SRC_TILE);
  return { res, level, t0, t1, u0, u1, count: (t1 - t0 + 1) * (u1 - u0 + 1) };
}

/** Pick the finest level (<= maxLevel, <= wanted) whose tile range stays small. */
function chooseRange(project, west, east, capLo, capHi, wantedLevel, maxLevel) {
  let level = Math.min(maxLevel, Math.max(0, wantedLevel));
  for (;;) {
    const range = sourceRange(project, west, east, capLo, capHi, level);
    if (range.count <= MAX_SRC_TILES || level === 0) return range;
    level--;
  }
}

/** Download a range of source tiles into one ImageData mosaic. */
async function fetchMosaic(urlFor, range) {
  const { level, t0, t1, u0, u1 } = range;
  const perSide = 2 ** (level + 1);
  const canvas = document.createElement('canvas');
  canvas.width = (t1 - t0 + 1) * SRC_TILE;
  canvas.height = (u1 - u0 + 1) * SRC_TILE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let r = u0; r <= u1; r++) {
    for (let c = t0; c <= t1; c++) {
      if (r < 0 || c < 0 || r >= perSide || c >= perSide) continue;
      jobs.push(
        loadImage(urlFor(level, r, c)).then((img) => {
          if (img) ctx.drawImage(img, (c - t0) * SRC_TILE, (r - u0) * SRC_TILE);
        })
      );
    }
  }
  await Promise.all(jobs);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Bilinear sampler over a single-channel Float32 field. */
function fieldSampler(field, w, h, res, ox, oy) {
  return (mx, my) => {
    const fx = (mx + SRC_EXTENT_M) / res - ox - 0.5;
    const fy = (SRC_EXTENT_M - my) / res - oy - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const xa = Math.min(w - 1, Math.max(0, x0)), xb = Math.min(w - 1, Math.max(0, x0 + 1));
    const ya = Math.min(h - 1, Math.max(0, y0)), yb = Math.min(h - 1, Math.max(0, y0 + 1));
    return (
      field[ya * w + xa] * (1 - tx) * (1 - ty) +
      field[ya * w + xb] * tx * (1 - ty) +
      field[yb * w + xa] * (1 - tx) * ty +
      field[yb * w + xb] * tx * ty
    );
  };
}

function createCapProvider(key) {
  const pole = POLES[key];
  const project = makeProjector(pole);
  const north = pole.sign > 0;
  const tilingScheme = new Cesium.GeographicTilingScheme();
  const fill = (template) => (z, row, col) =>
    template.replace('{epsg}', pole.epsg).replace('{date}', pole.date).replace('{z}', z).replace('{row}', row).replace('{col}', col);
  const photoUrl = fill(GIBS_POLAR_VIIRS_TILES);
  const iceUrl = fill(GIBS_POLAR_SEA_ICE_TILES);

  const provider = new Cesium.UrlTemplateImageryProvider({
    url: 'about:blank', // unused: requestImage is replaced below
    tilingScheme,
    tileWidth: OUT_SIZE,
    tileHeight: OUT_SIZE,
    maximumLevel: 7,
    hasAlphaChannel: true,
    rectangle: north
      ? Cesium.Rectangle.fromDegrees(-180, CAP_LAT_DEG, 180, 90)
      : Cesium.Rectangle.fromDegrees(-180, -90, 180, -CAP_LAT_DEG),
    credit: new Cesium.Credit('Imagery © NASA GIBS / VIIRS, sea ice © AMSR2')
  });

  provider.requestImage = async (x, y, level) => {
    const rect = tilingScheme.tileXYToRectangle(x, y, level);
    const west = Cesium.Math.toDegrees(rect.west);
    const east = Cesium.Math.toDegrees(rect.east);
    const nDeg = Cesium.Math.toDegrees(rect.north);
    const sDeg = Cesium.Math.toDegrees(rect.south);

    const capLo = north ? Math.max(sDeg, CAP_LAT_DEG) : sDeg;
    const capHi = north ? nDeg : Math.min(nDeg, -CAP_LAT_DEG);
    if (capHi <= capLo) return undefined;

    const lonAt = (i) => west + ((i + 0.5) / OUT_SIZE) * (east - west);
    const latAt = (j) => nDeg - ((j + 0.5) / OUT_SIZE) * (nDeg - sDeg);

    // ---- ice concentration (coarse, fetched first: most tiles have none and stop here) ----
    const metresPerPx = ((nDeg - sDeg) * D2R * A) / OUT_SIZE;
    const wantedLevel = Math.ceil(Math.log2(8192 / metresPerPx));
    const iceRange = chooseRange(project, west, east, capLo, capHi, wantedLevel, ICE_MAX_LEVEL);
    const iceImg = await fetchMosaic(iceUrl, iceRange);
    const iw = iceImg.width, ih = iceImg.height, id = iceImg.data;
    const conc = new Float32Array(iw * ih);
    let anyIce = false;
    for (let i = 0, p = 0; i < conc.length; i++, p += 4) {
      if (id[p + 3] < 128) continue;
      const c = ICE_LUT.get((id[p] << 16) | (id[p + 1] << 8) | id[p + 2]);
      if (c) {
        conc[i] = c;
        if (c > ICE_ON_LOW) anyIce = true;
      }
    }
    const reachesFill = (north ? nDeg : -sDeg) > FILL_START_DEG;
    if (!anyIce && !reachesFill) return undefined; // open sea or land only: the base map shows
    const sampleIce = fieldSampler(conc, iw, ih, iceRange.res, iceRange.t0 * SRC_TILE, iceRange.u0 * SRC_TILE);

    // ---- photo ----
    const photoRange = chooseRange(project, west, east, capLo, capHi, wantedLevel, PHOTO_MAX_LEVEL);
    const photo = await fetchMosaic(photoUrl, photoRange);
    const pw = photo.width, ph = photo.height, pd = photo.data;
    const pres = photoRange.res;
    const pox = photoRange.t0 * SRC_TILE;
    const poy = photoRange.u0 * SRC_TILE;

    const out = new ImageData(OUT_SIZE, OUT_SIZE);
    const od = out.data;
    for (let j = 0; j < OUT_SIZE; j++) {
      const lat = latAt(j);
      if ((north && lat < CAP_LAT_DEG) || (!north && lat > -CAP_LAT_DEG)) continue;
      const fillA = smooth((Math.abs(lat) - FILL_START_DEG) / (FILL_END_DEG - FILL_START_DEG));
      for (let i = 0; i < OUT_SIZE; i++) {
        const p = project(lonAt(i), lat);
        const iceA = smooth((sampleIce(p.x, p.y) - ICE_ON_LOW) / (ICE_ON_HIGH - ICE_ON_LOW));
        const alpha = Math.max(iceA, fillA);
        if (alpha <= 0.002) continue;
        const fx = (p.x + SRC_EXTENT_M) / pres - pox - 0.5;
        const fy = (SRC_EXTENT_M - p.y) / pres - poy - 0.5;
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        const tx = fx - x0, ty = fy - y0;
        const xa = Math.min(pw - 1, Math.max(0, x0)), xb = Math.min(pw - 1, Math.max(0, x0 + 1));
        const ya = Math.min(ph - 1, Math.max(0, y0)), yb = Math.min(ph - 1, Math.max(0, y0 + 1));
        const i00 = (ya * pw + xa) * 4, i10 = (ya * pw + xb) * 4, i01 = (yb * pw + xa) * 4, i11 = (yb * pw + xb) * 4;
        const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
        const o = (j * OUT_SIZE + i) * 4;
        od[o] = pd[i00] * w00 + pd[i10] * w10 + pd[i01] * w01 + pd[i11] * w11;
        od[o + 1] = pd[i00 + 1] * w00 + pd[i10 + 1] * w10 + pd[i01 + 1] * w01 + pd[i11 + 1] * w11;
        od[o + 2] = pd[i00 + 2] * w00 + pd[i10 + 2] * w10 + pd[i01 + 2] * w01 + pd[i11 + 2] * w11;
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
