import * as Cesium from 'cesium';
import { OCEAN_COMMON, PERIOD_M } from './oceanShaders.js';

/**
 * Animated lakes. Cesium World Terrain's water mask covers only the oceans (and seas joined to them), so the sea
 * shader never reaches inland water. Lakes come from Natural Earth 10m (public domain), cut into 10-degree pieces
 * by a script outside the app (public/lakes/: index.json + one small file per piece), loaded only near the camera.
 *
 * Each lake is a flat water surface at its own level (the terrain's lake surface: the lowest ground inside its
 * outline, as a lake fills the bottom of its basin, give or take the terrain's few metres of unevenness), found
 * once when the lake loads, and shaded with the sea's own waves and light
 * (oceanShaders.js). The outlines are good only to a few hundred metres, so an outline can cover shore plains and
 * slopes: any ground above the water hides it there, as it would hide real water.
 */
const FADE_START_HEIGHT_M = 80_000; // as the sea (oceanSurface.js)
const FADE_END_HEIGHT_M = 250_000;
const BASE = `${import.meta.env?.BASE_URL ?? '/'}lakes/`;
const LEVEL_SAMPLE_LEVEL = 11; // terrain detail used to find a lake's level (a lake surface is flat at any level)
const WATER_ABOVE_GROUND_M = 0.5; // the water sits just over the terrain's lake surface
const LAKE_SURFACE_SPREAD_M = 8; // how uneven the terrain's lake surface can be
// The surface follows Earth's curve in steps this fine (a ~2 km chord dips ~8 cm below the curve: under the 0.4 m).
const GRANULARITY = Cesium.Math.toRadians(0.018);

const LAKE_FRAGMENT = `
  ${OCEAN_COMMON}
  czm_material czm_getMaterial(czm_materialInput materialInput) {
    czm_material material = czm_getDefaultMaterial(materialInput);
    vec3 relEC = -materialInput.positionToEyeEC;          // surface point relative to the camera (eye space)
    mat3 toWorld = mat3(czm_inverseView);
    vec3 q = toWorld * relEC + originMod;                  // wave coordinates, fixed to the ground
    vec3 pW = camPos + toWorld * relEC;
    vec3 up = normalize(vec3(pW.x, pW.y, pW.z * 1.0067395)); // surface up (the ellipsoid's)
    vec4 s = oceanShade(q, up, relEC, time, waveSpeed, vec3(0.0));
    float alpha = s.a * strength;
    material.alpha = alpha;
    material.diffuse = s.rgb * strength / max(alpha, 1e-4);
    return material;
  }
`;

function smoothstep01(t) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function insideRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i];
    const yi = ring[i + 1];
    const xj = ring[j];
    const yj = ring[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function addLakes(viewer) {
  const scene = viewer.scene;
  const shared = {
    time: 0,
    originMod: new Cesium.Cartesian3(),
    camPos: new Cesium.Cartesian3(),
    strength: 1
  };
  const materials = new Map(); // material -> lake

  let enabled = true;
  // The real terrain: Cesium World Terrain or the free one (not the bare ellipsoid the globe starts with), unless
  // terrain is switched off, when the ellipsoid is the ground and lakes sit at 0 m.
  const terrainReady = () =>
    !(scene.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) || !wantTerrain();
  const wantTerrain = () => viewer.earthTwinWantsTerrain?.() ?? true;
  let terrainGen = 0;
  let index = null; // { cell, q, cells: { key: [w, s, e, n] } }
  const pieces = new Map(); // key -> { loading, q, lakes: [{ rings, box, size, state, primitive, material }] }
  fetch(`${BASE}index.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      index = j;
    })
    .catch(() => {});

  /**
   * The lake's level: the terrain's lake surface at points spread inside its outline. undefined while the terrain is
   * not loaded yet (the globe is then a bare ellipsoid, and every lake would read 0 m).
   */
  const findLevel = async (rings, q) => {
    if (!terrainReady()) return undefined;
    const outer = rings[0];
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (let i = 0; i < outer.length; i += 2) {
      w = Math.min(w, outer[i]);
      e = Math.max(e, outer[i]);
      s = Math.min(s, outer[i + 1]);
      n = Math.max(n, outer[i + 1]);
    }
    const points = [];
    const N = 9;
    for (let a = 0; a < N; a++) {
      for (let b = 0; b < N; b++) {
        const x = w + ((e - w) * (a + 0.5)) / N;
        const y = s + ((n - s) * (b + 0.5)) / N;
        if (!insideRing(x, y, outer) || rings.slice(1).some((h) => insideRing(x, y, h))) continue;
        points.push(Cesium.Cartographic.fromDegrees(x / q, y / q));
      }
    }
    if (!points.length) points.push(Cesium.Cartographic.fromDegrees((w + e) / 2 / q, (s + n) / 2 / q));
    const sampled = await Cesium.sampleTerrain(scene.terrainProvider, LEVEL_SAMPLE_LEVEL, points);
    // The terrain's lake surface is not perfectly flat (a few metres either way): the level is the top of the group
    // of samples near the lowest one. Samples that landed on the shore are tens of metres higher and left out.
    const heights = sampled.map((c) => c.height).filter(Number.isFinite).sort((a, b) => a - b);
    if (!heights.length) return null;
    let level = heights[0];
    for (const h of heights) if (h <= heights[0] + LAKE_SURFACE_SPREAD_M) level = h;
    return level;
  };

  const makeLake = async (lake, q) => {
    const level = await findLevel(lake.rings, q);
    if (level === undefined) lake.retryAt = performance.now() + 2000;
    if (level == null || lake.dropped || lake.terrainGen !== terrainGen) return;
    const material = new Cesium.Material({
      fabric: {
        type: 'EarthTwinLake',
        uniforms: {
          time: shared.time,
          originMod: Cesium.Cartesian3.clone(shared.originMod),
          camPos: Cesium.Cartesian3.clone(shared.camPos),
          waveSpeed: 1.0,
          strength: shared.strength
        },
        source: LAKE_FRAGMENT
      },
      translucent: true
    });
    const toPositions = (ring) => {
      const deg = new Array(ring.length);
      for (let i = 0; i < ring.length; i++) deg[i] = ring[i] / q;
      return Cesium.Cartesian3.fromDegreesArray(deg);
    };
    const hierarchy = new Cesium.PolygonHierarchy(
      toPositions(lake.rings[0]),
      lake.rings.slice(1).map((h) => new Cesium.PolygonHierarchy(toPositions(h)))
    );
    lake.primitive = scene.primitives.add(
      new Cesium.Primitive({
        geometryInstances: new Cesium.GeometryInstance({
          geometry: new Cesium.PolygonGeometry({
            polygonHierarchy: hierarchy,
            height: level + WATER_ABOVE_GROUND_M,
            granularity: GRANULARITY,
            vertexFormat: Cesium.MaterialAppearance.MaterialSupport.BASIC.vertexFormat
          })
        }),
        appearance: new Cesium.MaterialAppearance({ material, translucent: true, flat: true, faceForward: false }),
        asynchronous: true,
        allowPicking: false,
        releaseGeometryInstances: true,
        show: false
      })
    );
    lake.material = material;
    materials.set(material, lake);
  };

  const dropLake = (lake) => {
    lake.dropped = true;
    if (lake.primitive) scene.primitives.remove(lake.primitive);
    if (lake.material) materials.delete(lake.material);
    lake.primitive = null;
    lake.material = null;
  };

  const loadPiece = (key) => {
    const piece = { loading: true, q: 10000, lakes: [] };
    pieces.set(key, piece);
    fetch(`${BASE}${key}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`lakes ${key}: ${r.status}`))))
      .then((j) => {
        if (pieces.get(key) !== piece) return; // dropped meanwhile
        const q = index.q ?? 10000;
        piece.q = q;
        piece.lakes = (j.lakes ?? []).map((rings) => {
          const outer = rings[0];
          let w = Infinity;
          let s = Infinity;
          let e = -Infinity;
          let n = -Infinity;
          for (let i = 0; i < outer.length; i += 2) {
            w = Math.min(w, outer[i] / q);
            e = Math.max(e, outer[i] / q);
            s = Math.min(s, outer[i + 1] / q);
            n = Math.max(n, outer[i + 1] / q);
          }
          return { rings, box: [w, s, e, n], size: Math.max(e - w, n - s), state: 'idle', primitive: null, material: null };
        });
        piece.loading = false;
      })
      .catch(() => {
        piece.loading = false;
      });
  };

  const dropPiece = (key) => {
    const piece = pieces.get(key);
    pieces.delete(key);
    for (const lake of piece?.lakes ?? []) dropLake(lake);
  };

  const t0 = performance.now();
  const carto = new Cesium.Cartographic();
  let checkAt = 0;
  let starting = 0; // lakes whose level is being found
  const remove = scene.preRender.addEventListener(() => {
    const height = scene.camera.positionCartographic?.height ?? Infinity;
    const p = scene.camera.positionWC;
    shared.strength = 1 - smoothstep01((height - FADE_START_HEIGHT_M) / (FADE_END_HEIGHT_M - FADE_START_HEIGHT_M));
    shared.time = (performance.now() - t0) / 1000;
    Cesium.Cartesian3.clone(p, shared.camPos);
    Cesium.Cartesian3.fromElements(
      ((p.x % PERIOD_M) + PERIOD_M) % PERIOD_M,
      ((p.y % PERIOD_M) + PERIOD_M) % PERIOD_M,
      ((p.z % PERIOD_M) + PERIOD_M) % PERIOD_M,
      shared.originMod
    );
    for (const m of materials.keys()) {
      const u = m.uniforms;
      u.time = shared.time;
      u.strength = shared.strength;
      u.camPos = Cesium.Cartesian3.clone(shared.camPos, u.camPos);
      u.originMod = Cesium.Cartesian3.clone(shared.originMod, u.originMod);
    }

    const now = performance.now();
    if (!index || now - checkAt < 500) return;
    checkAt = now;
    const on = enabled && height < FADE_END_HEIGHT_M && scene.mode === Cesium.SceneMode.SCENE3D;

    Cesium.Cartographic.fromCartesian(p, scene.globe.ellipsoid, carto);
    const lon = Cesium.Math.toDegrees(carto.longitude);
    const lat = Cesium.Math.toDegrees(carto.latitude);
    const cos = Math.max(0.1, Math.cos(carto.latitude));
    const reach = Math.max(1, (height / 111_000) * 2.5); // degrees of latitude
    // Pieces near the point under the camera; far ones are dropped.
    for (const [key, [w, s, e, n]] of Object.entries(index.cells)) {
      const near = lon + reach / cos > w && lon - reach / cos < e && lat + reach > s && lat - reach < n;
      const far = lon + (2 * reach) / cos < w || lon - (2 * reach) / cos > e || lat + 2 * reach < s || lat - 2 * reach > n;
      if (on && near && !pieces.has(key)) loadPiece(key);
      else if (far && pieces.has(key)) dropPiece(key);
    }

    // Lakes: drawn when near enough for their size (a small lake only close up), a few started at a time.
    for (const piece of pieces.values()) {
      for (const lake of piece.lakes) {
        const [w, s, e, n] = lake.box;
        const dist = Math.hypot(Math.max(0, w - lon, lon - e) * cos, Math.max(0, s - lat, lat - n)); // degrees
        const range = Math.min(reach, 0.3 + lake.size * 4);
        const want = on && dist < range;
        if (want && lake.state === 'idle' && starting < 6 && !(lake.retryAt > now)) {
          lake.state = 'starting';
          lake.dropped = false;
          lake.terrainGen = terrainGen;
          starting++;
          makeLake(lake, piece.q)
            .catch(() => {})
            .finally(() => {
              starting--;
              lake.state = lake.primitive ? 'ready' : lake.retryAt > performance.now() ? 'idle' : 'failed';
            });
        } else if (lake.state === 'ready' && dist > range * 1.5) {
          dropLake(lake);
          lake.state = 'idle';
        }
        if (lake.primitive) lake.primitive.show = want;
      }
    }
  });

  // Other terrain, other levels: build every lake again.
  const removeTerrainListener = scene.globe.terrainProviderChanged.addEventListener(() => {
    terrainGen++;
    for (const piece of pieces.values()) {
      for (const lake of piece.lakes) {
        dropLake(lake);
        lake.state = 'idle';
        lake.retryAt = 0;
      }
    }
  });

  return {
    setEnabled(on) {
      enabled = !!on;
      if (enabled) return;
      for (const piece of pieces.values()) for (const lake of piece.lakes) if (lake.primitive) lake.primitive.show = false;
    },
    destroy() {
      remove();
      removeTerrainListener();
      for (const key of [...pieces.keys()]) dropPiece(key);
    }
  };
}
