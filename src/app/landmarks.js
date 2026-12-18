import * as Cesium from 'cesium';
import { overpass } from './overpassQueue.js';
import { HEROES, column, lighthouse, obelisk, statue, toInstances, tower } from './landmarkShapes.js';

/**
 * Landmarks: the Statue of Liberty, the Eiffel Tower and the pyramids are built by hand (landmarkShapes.js); everything
 * else comes from OpenStreetMap, which knows where the notable towers, obelisks, lighthouses, columns and statues are
 * and often how tall, but has no shape for them beyond a footprint (which is why they were boxes, or missing). Each is
 * built from simple solids by its type and its real height.
 *
 * Only things with a Wikidata entry are asked for (the notable ones; a country has thousands of plain masts), a
 * 20 km square at a time, one request at a time through the shared queue (overpassQueue.js), and kept in the browser
 * for a month. Things the buildings layer already draws as buildings are left to it.
 */
export const AREA_ZOOM = 11; // one request = one web-mercator tile, ~15 to 20 km
const KEEP_MS = 30 * 24 * 3600 * 1000;
const CACHE = 'earth-twin-osm-landmarks-v1';
const SHOW_BELOW_M = 30_000; // camera height; higher than this there are none
const HERO_RANGE_M = 40_000;
const MAX_BUILT = 40;
const DEDUPE_M = 250; // an OpenStreetMap landmark this close to a hand-built one (or another) is the same thing
const CHECK_MS = 500;

const lonAt = (x) => (x / 2 ** AREA_ZOOM) * 360 - 180;
const latAt = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** AREA_ZOOM))) * 180) / Math.PI;
const tileX = (lon) => ((lon + 180) / 360) * 2 ** AREA_ZOOM;
const tileY = (lat) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** AREA_ZOOM;
};

const QUERY = (box) => `[out:json][timeout:60];
(
  nwr["man_made"~"^(tower|mast)$"]["wikidata"](${box});
  nwr["man_made"="obelisk"](${box});
  nwr["man_made"="lighthouse"](${box});
  nwr["memorial"~"^(statue|obelisk|column)$"]["wikidata"](${box});
  nwr["tourism"="artwork"]["artwork_type"="statue"]["wikidata"](${box});
);
out center tags;`;

/** "40 m", "131", "120'" -> metres, or null. */
export function parseHeight(text) {
  if (text == null) return null;
  const m = String(text).replace(',', '.').match(/(-?\d+(?:\.\d+)?)\s*(m|ft|')?/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!(n > 0)) return null;
  return m[2] && (m[2].toLowerCase() === 'ft' || m[2] === "'") ? n * 0.3048 : n;
}

/** What an OpenStreetMap element is, as one of our model kinds, or null (not for us). */
export function kindOf(tags = {}) {
  if (tags.building && tags.building !== 'no') return null; // the buildings layer draws these
  if (tags.man_made === 'lighthouse') return 'lighthouse';
  if (tags.man_made === 'obelisk' || tags.memorial === 'obelisk') return 'obelisk';
  if (tags.memorial === 'column') return 'column';
  if (tags.memorial === 'statue' || tags.artwork_type === 'statue') return 'statue';
  if (tags.man_made === 'tower' || tags.man_made === 'mast') return 'tower';
  return null;
}
const DEFAULT_HEIGHT_M = { tower: 40, obelisk: 25, lighthouse: 22, statue: 9, column: 25 };
const MIN_HEIGHT_M = { tower: 20, obelisk: 8, lighthouse: 8, statue: 3, column: 8 };
const BUILD = { tower, obelisk, lighthouse, statue, column };

/** Overpass answer -> landmark records. */
export function fromElements(elements) {
  const out = [];
  for (const e of elements ?? []) {
    const kind = kindOf(e.tags);
    if (!kind) continue;
    const lon = e.lon ?? e.center?.lon;
    const lat = e.lat ?? e.center?.lat;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const height = parseHeight(e.tags.height) ?? DEFAULT_HEIGHT_M[kind];
    if (height < MIN_HEIGHT_M[kind] || height > 700) continue;
    out.push({ id: `osm/${e.type}/${e.id}`, name: e.tags.name ?? '', kind, lon, lat, height });
  }
  return out;
}

/** The OpenStreetMap areas, fetched when it is their turn and kept in the browser. */
function createLandmarkAreas() {
  const areas = new Map();
  const store = () => ('caches' in window ? caches.open(CACHE).catch(() => null) : Promise.resolve(null));
  let fetching = false;

  const check = async (area, key) => {
    area.state = 'checking';
    const cache = await store();
    const hit = await cache?.match(key).catch(() => null);
    if (hit && Date.now() - Number(hit.headers.get('x-cached-at')) < KEEP_MS) {
      area.items = await hit.json();
      area.state = 'ready';
    } else area.state = 'missing';
  };
  const fetchArea = async (area, key, x, y) => {
    fetching = true;
    area.state = 'loading';
    try {
      const box = `${latAt(y + 1)},${lonAt(x)},${latAt(y)},${lonAt(x + 1)}`;
      const json = await overpass(QUERY(box));
      area.items = fromElements(json.elements);
      const cache = await store();
      await cache?.put(key, new Response(JSON.stringify(area.items), { headers: { 'x-cached-at': String(Date.now()) } }));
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
    area(x, y) {
      const key = `${x}/${y}`;
      let area = areas.get(key);
      if (!area) {
        area = { state: 'waiting', items: [], tries: 0, retryAt: 0, merged: false };
        areas.set(key, area);
      }
      const url = `https://osm-landmarks.invalid/${AREA_ZOOM}/${x}/${y}`;
      if (area.state === 'waiting') check(area, url);
      else if (area.state === 'missing' && !fetching && performance.now() >= area.retryAt) fetchArea(area, url, x, y);
      return area;
    }
  };
}

export function createLandmarks(viewer, { enabled = true } = {}) {
  const scene = viewer.scene;
  const items = new Map(); // id -> { ...record, state, primitive, ground }
  const areas = createLandmarkAreas();
  let on = enabled;
  let built = 0;

  const metresBetween = (lon0, lat0, lon1, lat1) =>
    Math.hypot((lat1 - lat0) * 111_320, (lon1 - lon0) * 111_320 * Math.cos((lat0 * Math.PI) / 180));

  const add = (record) => {
    if (items.has(record.id)) return false;
    for (const other of items.values()) {
      if (metresBetween(record.lon, record.lat, other.lon, other.lat) < DEDUPE_M) return false;
    }
    items.set(record.id, { ...record, state: 'idle', primitive: null });
    return true;
  };
  for (const hero of HEROES) add({ ...hero, hero: true, kind: 'hero' });

  const rangeOf = (item) => (item.hero ? HERO_RANGE_M : Math.min(14_000, Math.max(4000, item.height * 70)));

  /** Terrain height under it (the terrain is what the layer stands on), then the model. */
  const build = async (item) => {
    item.state = 'building';
    try {
      // The real terrain, and its fine detail (a coarse tile reads a small island or a hilltop metres off). While the
      // globe still has the bare ellipsoid, every height would be 0: wait for the terrain and try again.
      if (viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider && (viewer.earthTwinWantsTerrain?.() ?? true)) {
        item.state = 'idle';
        item.retryAt = performance.now() + 2000;
        return;
      }
      const at = Cesium.Cartographic.fromDegrees(item.lon, item.lat);
      let ground = null;
      for (const level of [15, 13]) {
        try {
          const [sampled] = await Cesium.sampleTerrain(viewer.terrainProvider, level, [at]);
          if (Number.isFinite(sampled?.height)) {
            ground = sampled.height;
            break;
          }
        } catch (e) {}
      }
      ground ??= scene.globe.getHeight(at) ?? 0;
      if (item.state !== 'building') return; // dropped meanwhile
      const parts = item.hero ? item.parts() : BUILD[item.kind](item.height);
      const base = Cesium.Cartesian3.fromDegrees(item.lon, item.lat, ground + (item.up ?? 0));
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(base);
      const turn = Cesium.Matrix4.fromRotationTranslation(
        Cesium.Matrix3.fromQuaternion(Cesium.Quaternion.fromAxisAngle(Cesium.Cartesian3.UNIT_Z, -Cesium.Math.toRadians(item.heading ?? 0))),
        Cesium.Cartesian3.ZERO
      );
      const frame = Cesium.Matrix4.multiply(enu, turn, new Cesium.Matrix4());
      item.primitive = scene.primitives.add(
        new Cesium.Primitive({
          geometryInstances: toInstances(parts, frame),
          appearance: new Cesium.PerInstanceColorAppearance({ flat: false, translucent: false, closed: true }),
          allowPicking: false,
          releaseGeometryInstances: true,
          show: on
        })
      );
      built++;
      item.state = 'ready';
    } catch (e) {
      item.state = 'failed';
      console.warn('Landmark not built:', item.id, e);
    }
  };

  const drop = (item) => {
    if (item.primitive) {
      scene.primitives.remove(item.primitive);
      built--;
    }
    item.primitive = null;
    item.state = 'idle';
  };

  const carto = new Cesium.Cartographic();
  let checkAt = 0;
  const remove = scene.preRender.addEventListener(() => {
    const now = performance.now();
    if (now - checkAt < CHECK_MS) return;
    checkAt = now;
    const camera = viewer.camera;
    const height = camera.positionCartographic?.height;
    const flying = on && scene.mode === Cesium.SceneMode.SCENE3D && Number.isFinite(height) && height < SHOW_BELOW_M;
    if (!flying) {
      for (const item of items.values()) if (item.primitive) item.primitive.show = false;
      return;
    }
    Cesium.Cartographic.fromCartesian(camera.positionWC, scene.globe.ellipsoid, carto);
    const lon = Cesium.Math.toDegrees(carto.longitude);
    const lat = Cesium.Math.toDegrees(carto.latitude);

    // OpenStreetMap areas the camera is over or close to the edge of (a few requests while flying, each kept a month).
    const tx = tileX(lon);
    const ty = tileY(lat);
    const reach = 0.25; // of a tile
    const fx = tx - Math.floor(tx);
    const fy = ty - Math.floor(ty);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((dx < 0 && fx >= reach) || (dx > 0 && fx <= 1 - reach)) continue;
        if ((dy < 0 && fy >= reach) || (dy > 0 && fy <= 1 - reach)) continue;
        const area = areas.area(Math.floor(tx) + dx, Math.floor(ty) + dy);
        if (area.state === 'ready' && !area.merged) {
          area.merged = true;
          for (const record of area.items) add(record);
        }
      }
    }

    // What is near enough is built (nearest first, a few at a time) and shown; what has fallen far behind is let go.
    const near = [];
    for (const item of items.values()) {
      const d = metresBetween(lon, lat, item.lon, item.lat);
      const range = rangeOf(item);
      if (d < range) near.push([d, item]);
      else {
        if (item.primitive) item.primitive.show = false;
        if (item.primitive && d > range * 1.5) drop(item);
      }
    }
    near.sort((a, b) => a[0] - b[0]);
    let starting = 0;
    for (const [, item] of near) {
      if (item.state === 'idle' && built < MAX_BUILT && starting < 2 && !(item.retryAt > now)) {
        starting++;
        build(item);
      }
      if (item.primitive) item.primitive.show = true;
    }
  });

  return {
    setVisible(v) {
      on = !!v;
      if (!on) for (const item of items.values()) if (item.primitive) item.primitive.show = false;
    },
    /** For checking and tests: add landmarks as Overpass would give them, without any request. */
    addMapped(elements) {
      let n = 0;
      for (const record of fromElements(elements)) if (add(record)) n++;
      return n;
    },
    stats: () => ({ known: items.size, built, visible: [...items.values()].filter((i) => i.primitive?.show).length }),
    destroy() {
      remove();
      for (const item of items.values()) drop(item);
    }
  };
}
