import * as Cesium from 'cesium';
import { AWS_TERRARIUM_TILES } from '../config/endpoints.js';

/**
 * Global terrain from AWS Terrain Tiles ("Terrarium" encoding). Free, no key. The tiles are a merge of
 * the best open data per region: SRTM and the national DEMs (NED, EU-DEM, ...) on land, ArcticDEM at
 * high northern latitudes, GMTED and ETOPO1 as global fallbacks.
 *
 * The tiles are Web Mercator, which ends at +-85.05 degrees. Cesium's globe is geographic, and a
 * Mercator terrain scheme would leave the polar caps with no terrain at all (holes), so this provider
 * serves Cesium's geographic tiles and resamples the Mercator tiles into them. Beyond 85.05 degrees the
 * nearest row is used (the Antarctic plateau stays a plateau instead of a pit).
 *
 * Ocean: heights below sea level are clamped to 0, so the sea is a flat surface and does not show its
 * floor. (This also flattens the few land areas below sea level, such as the Dead Sea.)
 */

const MAX_SOURCE_LEVEL = 15; // Terrarium's highest zoom (~4.8 m/px at the equator)
const MAX_TILE_LEVEL = MAX_SOURCE_LEVEL + 1; // geographic level whose vertex spacing matches it
const SRC = 256;
const GRID = 65; // vertices per tile edge
const LAT_LIMIT = 85.0511287798;
const D2R = Math.PI / 180;
const SEA_LEVEL_FLOOR_M = 0;
const MAX_CONCURRENT = 6;
const CACHE_TILES = 160; // decoded tiles kept in memory (256 KB each)

// ---- decoded-tile cache + fetch with a small concurrency limit ----
const cache = new Map(); // key -> Float32Array | null (insertion-ordered: LRU by re-insertion)
const inflight = new Map();
let active = 0;
const waiting = [];

const acquire = () =>
  active < MAX_CONCURRENT
    ? (active++, Promise.resolve())
    : new Promise((resolve) => waiting.push(resolve)).then(() => {
        active++;
      });
const release = () => {
  active--;
  const next = waiting.shift();
  if (next) next();
};

async function fetchTile(z, x, y) {
  const url = AWS_TERRARIUM_TILES[0].replace('{z}', z).replace('{x}', x).replace('{y}', y);
  await acquire();
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) return null;
    const bitmap = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(SRC, SRC) : Object.assign(document.createElement('canvas'), { width: SRC, height: SRC });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const px = ctx.getImageData(0, 0, SRC, SRC).data;
    const h = new Float32Array(SRC * SRC);
    for (let i = 0, p = 0; i < h.length; i++, p += 4) {
      h[i] = px[p] * 256 + px[p + 1] + px[p + 2] / 256 - 32768;
    }
    return h;
  } catch (e) {
    return null;
  } finally {
    release();
  }
}

function getTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (cache.has(key)) {
    const v = cache.get(key);
    cache.delete(key);
    cache.set(key, v); // refresh LRU position
    return Promise.resolve(v);
  }
  let p = inflight.get(key);
  if (!p) {
    p = fetchTile(z, x, y).then((v) => {
      inflight.delete(key);
      cache.set(key, v);
      while (cache.size > CACHE_TILES) cache.delete(cache.keys().next().value);
      return v;
    });
    inflight.set(key, p);
  }
  return p;
}

// ---- sampling ----
const mercatorX = (lonDeg, n) => ((lonDeg + 180) / 360) * n;
const mercatorY = (latDeg, n) => {
  const lat = Math.max(-LAT_LIMIT, Math.min(LAT_LIMIT, latDeg)) * D2R;
  return (0.5 - Math.log(Math.tan(Math.PI / 4 + lat / 2)) / (2 * Math.PI)) * n;
};

async function heightsForTile(tilingScheme, x, y, level) {
  const rect = tilingScheme.tileXYToRectangle(x, y, level);
  const west = Cesium.Math.toDegrees(rect.west);
  const east = Cesium.Math.toDegrees(rect.east);
  const north = Cesium.Math.toDegrees(rect.north);
  const south = Cesium.Math.toDegrees(rect.south);

  const z = Math.max(0, Math.min(MAX_SOURCE_LEVEL, level - 1));
  const tilesPerSide = 2 ** z;
  const n = SRC * tilesPerSide;

  // Source tiles covering this tile (plus a pixel of margin for bilinear sampling).
  const x0 = mercatorX(west, n) - 1;
  const x1 = mercatorX(east, n) + 1;
  const y0 = mercatorY(north, n) - 1;
  const y1 = mercatorY(south, n) + 1;
  const tx0 = Math.max(0, Math.floor(x0 / SRC)), tx1 = Math.min(tilesPerSide - 1, Math.floor(x1 / SRC));
  const ty0 = Math.max(0, Math.floor(y0 / SRC)), ty1 = Math.min(tilesPerSide - 1, Math.floor(y1 / SRC));
  const tiles = new Map();
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      jobs.push(getTile(z, tx, ty).then((t) => tiles.set(ty * tilesPerSide + tx, t)));
    }
  }
  await Promise.all(jobs);

  const px = (gx, gy) => {
    gx = Math.max(0, Math.min(n - 1, gx));
    gy = Math.max(0, Math.min(n - 1, gy));
    const t = tiles.get(Math.floor(gy / SRC) * tilesPerSide + Math.floor(gx / SRC));
    return t ? t[(gy % SRC) * SRC + (gx % SRC)] : 0;
  };

  const out = new Float32Array(GRID * GRID);
  for (let j = 0; j < GRID; j++) {
    const lat = north + (south - north) * (j / (GRID - 1));
    const fy = mercatorY(lat, n) - 0.5;
    const iy = Math.floor(fy), ty = fy - iy;
    for (let i = 0; i < GRID; i++) {
      const lon = west + (east - west) * (i / (GRID - 1));
      const fx = mercatorX(lon, n) - 0.5;
      const ix = Math.floor(fx), tx = fx - ix;
      const h =
        px(ix, iy) * (1 - tx) * (1 - ty) + px(ix + 1, iy) * tx * (1 - ty) + px(ix, iy + 1) * (1 - tx) * ty + px(ix + 1, iy + 1) * tx * ty;
      out[j * GRID + i] = h < SEA_LEVEL_FLOOR_M ? SEA_LEVEL_FLOOR_M : h;
    }
  }
  return out;
}

/** Terrain provider that is a drop-in for viewer.terrainProvider. */
export function createTerrariumTerrainProvider() {
  const tilingScheme = new Cesium.GeographicTilingScheme();
  const provider = new Cesium.CustomHeightmapTerrainProvider({
    width: GRID,
    height: GRID,
    tilingScheme,
    credit: new Cesium.Credit('Terrain: AWS Terrain Tiles (SRTM, ArcticDEM, ETOPO1 and others)'),
    callback: (x, y, level) => heightsForTile(tilingScheme, x, y, level)
  });
  // Beyond the source's resolution Cesium upsamples the parent tile instead of asking for more.
  provider.getTileDataAvailable = (x, y, level) => level <= MAX_TILE_LEVEL;
  return provider;
}
