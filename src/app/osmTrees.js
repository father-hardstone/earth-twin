import { overpass } from './overpassQueue.js';

/**
 * Trees people have mapped in OpenStreetMap: single trees and rows along streets. This is what puts trees in cities,
 * where the land cover map is too coarse.
 *
 * The public Overpass servers are often busy, so: one request at a time, patient retries, and every area that does
 * arrive is kept in the browser for a month.
 */
export const AREA_ZOOM = 14; // one request = one web-mercator tile, ~1.6 km in mid latitudes
const ROW_SPACING_M = 8;
const KEEP_MS = 30 * 24 * 3600 * 1000;
const CACHE = 'earth-twin-osm-trees-v1';

const lonAt = (x) => (x / 2 ** AREA_ZOOM) * 360 - 180;
const latAt = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** AREA_ZOOM))) * 180) / Math.PI;

/** Overpass answer -> flat list of [lon, lat, lon, lat, ...]. */
function toPoints(json) {
  const out = [];
  for (const e of json.elements ?? []) {
    if (e.type === 'node') out.push(e.lon, e.lat);
    else if (e.geometry) {
      for (let i = 1; i < e.geometry.length; i++) {
        const a = e.geometry[i - 1];
        const b = e.geometry[i];
        const metres = Math.hypot((b.lat - a.lat) * 111_320, (b.lon - a.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180));
        const steps = Math.max(1, Math.round(metres / ROW_SPACING_M));
        for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
          out.push(a.lon + ((b.lon - a.lon) * k) / steps, a.lat + ((b.lat - a.lat) * k) / steps);
        }
      }
    }
  }
  return out;
}

export function createOsmTrees() {
  const areas = new Map();

  const store = () => ('caches' in window ? caches.open(CACHE).catch(() => null) : Promise.resolve(null));

  // Saved areas come straight from the browser. Only an area that is not saved waits for the network, one at a time,
  // behind every other OpenStreetMap request (overpassQueue.js), so it never holds up the saved ones.
  let fetching = false;
  const check = async (area, key) => {
    area.state = 'checking';
    const cache = await store();
    const hit = await cache?.match(key).catch(() => null);
    if (hit && Date.now() - Number(hit.headers.get('x-cached-at')) < KEEP_MS) {
      area.points = await hit.json();
      area.state = 'ready';
    } else area.state = 'missing';
  };
  const fetchArea = async (area, key, x, y) => {
    fetching = true;
    area.state = 'loading';
    try {
      const box = `${latAt(y + 1)},${lonAt(x)},${latAt(y)},${lonAt(x + 1)}`;
      const json = await overpass(`[out:json][timeout:60];node["natural"="tree"](${box});out skel qt;way["natural"="tree_row"](${box});out skel geom qt;`);
      area.points = toPoints(json);
      const cache = await store();
      await cache?.put(key, new Response(JSON.stringify(area.points), { headers: { 'x-cached-at': String(Date.now()) } }));
      area.state = 'ready';
    } catch (e) {
      area.state = 'missing';
      area.tries++;
      area.retryAt = performance.now() + Math.min(900_000, 60_000 * 2 ** (area.tries - 1));
    } finally {
      fetching = false;
    }
  };

  return {
    /** The area (web-mercator tile at AREA_ZOOM); starts fetching it when it is its turn. */
    area(x, y) {
      const key = `${x}/${y}`;
      let area = areas.get(key);
      if (!area) {
        area = { state: 'waiting', points: [], tries: 0, retryAt: 0 };
        areas.set(key, area);
      }
      const url = `https://osm-trees.invalid/${AREA_ZOOM}/${x}/${y}`;
      if (area.state === 'waiting') check(area, url);
      else if (area.state === 'missing' && !fetching && performance.now() >= area.retryAt) fetchArea(area, url, x, y);
      return area;
    }
  };
}
