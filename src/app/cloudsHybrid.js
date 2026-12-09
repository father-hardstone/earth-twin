import * as Cesium from 'cesium';
import { addPolarCloudCaps } from './cloudPolarCaps.js';
import { fillMaskGapsWithProceduralClouds } from './cloudProceduralFill.js';
import { heightToZoom, smoothstep } from './cesiumUtils.js';
import { getStableViewRange, getViewAnchor } from './cesiumCamera.js';
import {
  buildSouthPoleMirrorMask,
  makeCombinedDensitySampler
} from './cloudSouthMirror.js';
import {
  spawnVolumetricCluster,
  spawnZoomCluster,
  destroyCloudCollection,
  setCloudBrightness
} from './cloudVolumetric.js';

// --- LOD thresholds (MapLibre-style zoom from view range) ---
const LOD_FAR_ZOOM = 5.5;           // below: 100% global 2D overlay
const LOD_ENTER_3D_ZOOM = 9.5;      // latch into 3D above this
const LOD_EXIT_3D_ZOOM = 8.5;       // latch back to 2D below this (hysteresis)
const LOD_FULL_3D_ZOOM = 11.5;      // above: 2D fully off, 3D full opacity

// Street-level dense clusters (Sandcastle-style) — zoom 14–15 sweet spot.
const LOCAL_CLUSTER_ZOOM_ENTER = 13.0;
const LOCAL_CLUSTER_ZOOM_EXIT = 12.2;
const LOCAL_CLUSTER_ZOOM_PEAK = 14.5;

// Global 2D overlay fades with zoom (MapLibre-style zoom units).
const GLOBAL_FADE_ZOOM_START = 2.0;
const GLOBAL_FADE_ZOOM_END = 6.5;

// --- Global mosaic (2D overlay) ---
const MOSAIC_WIDTH = 4096;
const MOSAIC_HEIGHT = 2048;
const BRIGHTNESS_THRESHOLD = 88;
const CLOUD_ALPHA_GAMMA = 1.35;
const MASK_FEATHER_PX = 1.5;

// --- Local 3D cloud field (world-anchored tile grid) ---
const COARSE_CELL_STEP_DEG = 0.35;
const VIEW_CELL_RADIUS_COARSE = 5;
const VIEW_CELL_RADIUS_FINE = 7;
const DESPAWN_CELL_RADIUS_COARSE = 7;
const DESPAWN_CELL_RADIUS_FINE = 9;
const LOCAL_MAX_CLOUDS_COARSE = 360;
const LOCAL_MAX_CLOUDS_FINE = 900;
const MAX_CLOUDS_PER_CELL_COARSE = 22;
const MAX_CLOUDS_PER_CELL_FINE = 48;
const CELL_DENSITY_CUTOFF = 0.12;
const BASE_FOG_DENSITY = 2.0e-4;
// One CloudCollection per tile — remove whole primitive, never individual clouds mid-frame.
const MAX_SPAWN_CELLS_PER_FRAME = 6;
const MAX_DESPAWN_CELLS_PER_FRAME = 10;
const ANCHOR_MOVE_CELL_FRACTION = 0.42;

const METERS_PER_DEG_LAT = 110_540;

async function fetchGlobalMosaic(layer, width, height, time) {
  const base = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
  const bbox = '-90,-180,90,180';
  const url =
    `${base}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=${layer}` +
    `&STYLES=&FORMAT=image/jpeg&CRS=EPSG:4326&BBOX=${bbox}` +
    `&WIDTH=${width}&HEIGHT=${height}&TIME=${time}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`GIBS WMS fetch failed: ${resp.status}`);
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  return canvas;
}

const GIBS_PROBE_LAYER = 'VIIRS_SNPP_CorrectedReflectance_TrueColor';
const GIBS_PROBE_MAX_DAYS_BACK = 90;

/**
 * GIBS only serves dates it has processed, and a missing date can come back as an
 * empty image rather than an error. Probe a tiny tile per day (newest first) and use
 * the most recent date that actually has imagery.
 */
async function findLatestGibsDate() {
  const dayMs = 86_400_000;
  const dateStr = (offset) => new Date(Date.now() - offset * dayMs).toISOString().slice(0, 10);
  const hasData = async (date) => {
    try {
      const url =
        `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${GIBS_PROBE_LAYER}/default/${date}` +
        '/GoogleMapsCompatible_Level9/2/1/1.jpg';
      const resp = await fetch(url);
      return resp.ok;
    } catch {
      return false;
    }
  };
  const CHUNK = 10;
  for (let start = 1; start <= GIBS_PROBE_MAX_DAYS_BACK; start += CHUNK) {
    const offsets = Array.from({ length: CHUNK }, (_, i) => start + i);
    const results = await Promise.all(offsets.map((o) => hasData(dateStr(o))));
    const hit = results.indexOf(true);
    if (hit !== -1) return dateStr(offsets[hit]);
  }
  console.warn('No recent GIBS imagery found; falling back to yesterday.');
  return dateStr(1);
}

async function loadMosaicCanvas(time) {
  const layers = [
    'VIIRS_SNPP_CorrectedReflectance_TrueColor',
    'MODIS_Terra_CorrectedReflectance_TrueColor',
    'BlueMarble_ShadedRelief_Bathymetry'
  ];
  for (const layer of layers) {
    try {
      const canvas = await fetchGlobalMosaic(layer, MOSAIC_WIDTH, MOSAIC_HEIGHT, time);
      return { canvas, layer };
    } catch (e) {
      console.warn('GIBS layer failed, trying next:', layer, e);
    }
  }
  throw new Error('Could not fetch any GIBS cloud mosaic layer');
}

/** True-color satellite image -> feathered white-on-transparent cloud mask. */
function buildCloudMaskCanvas(sourceCanvas) {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const src = sourceCanvas.getContext('2d').getImageData(0, 0, w, h).data;

  const rawCanvas = document.createElement('canvas');
  rawCanvas.width = w;
  rawCanvas.height = h;
  const rawCtx = rawCanvas.getContext('2d');
  const out = rawCtx.createImageData(w, h);
  const od = out.data;
  let cloudPixels = 0;

  for (let j = 0; j < w * h; j++) {
    const i = j * 4;
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const luma = r * 0.299 + g * 0.587 + b * 0.114;
    const maxDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(b - r));

    if (luma < BRIGHTNESS_THRESHOLD || maxDiff > 38) continue;

    const t = (luma - BRIGHTNESS_THRESHOLD) / (255 - BRIGHTNESS_THRESHOLD);
    const alpha = Math.pow(Math.max(0, Math.min(1, t)), CLOUD_ALPHA_GAMMA);
    if (alpha < 0.04) continue;

    od[i] = 255;
    od[i + 1] = 255;
    od[i + 2] = 255;
    od[i + 3] = Math.round(alpha * 255);
    cloudPixels++;
  }

  rawCtx.putImageData(out, 0, 0);

  const feathered = document.createElement('canvas');
  feathered.width = w;
  feathered.height = h;
  const fctx = feathered.getContext('2d');
  fctx.filter = `blur(${MASK_FEATHER_PX}px)`;
  fctx.drawImage(rawCanvas, 0, 0);
  fctx.filter = 'none';

  return { canvas: feathered, cloudPixels };
}

function canvasToObjectUrl(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode cloud mask canvas'));
        return;
      }
      resolve(URL.createObjectURL(blob));
    }, 'image/png');
  });
}

function globalLayerFadeFromZoom(zoom) {
  if (zoom <= GLOBAL_FADE_ZOOM_START) return 1;
  if (zoom >= GLOBAL_FADE_ZOOM_END) return 0;
  const t = (zoom - GLOBAL_FADE_ZOOM_START) / (GLOBAL_FADE_ZOOM_END - GLOBAL_FADE_ZOOM_START);
  return 1 - t * t * (3 - 2 * t);
}

/** Finer tiles as you zoom in — one procedural cluster per occupied tile. */
function cellStepDeg(zoom) {
  if (zoom < 12) return COARSE_CELL_STEP_DEG;
  if (zoom < 13) return 0.11;
  if (zoom < 14) return 0.042;
  if (zoom < 15) return 0.026;
  return 0.017;
}

function localClusterWeight(zoom) {
  return smoothstep(LOCAL_CLUSTER_ZOOM_ENTER - 0.35, LOCAL_CLUSTER_ZOOM_PEAK, zoom);
}

/** Move anchor only after meaningful pan — ignore pitch wobble on screen-center pick. */
function updateStableAnchor(rawCenter, grid, anchor) {
  if (!rawCenter) return false;

  if (!Number.isFinite(anchor.lat)) {
    anchor.lat = rawCenter.lat;
    anchor.lng = rawCenter.lng;
    return true;
  }

  const metersPerDegLon =
    111_320 * Math.max(0.2, Math.cos((rawCenter.lat * Math.PI) / 180));
  const dLat = (rawCenter.lat - anchor.lat) * METERS_PER_DEG_LAT;
  const dLon = (rawCenter.lng - anchor.lng) * metersPerDegLon;
  const dist = Math.hypot(dLat, dLon);
  const threshold = grid.stepDeg * METERS_PER_DEG_LAT * ANCHOR_MOVE_CELL_FRACTION;

  if (dist < threshold) return false;

  anchor.lat = rawCenter.lat;
  anchor.lng = rawCenter.lng;
  return true;
}

function cloneCanvas(canvas) {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.getContext('2d').drawImage(canvas, 0, 0);
  return copy;
}

function lodBlend(zoom, prefer3d) {
  if (zoom <= LOD_FAR_ZOOM) return { shell: 1, volumetric: 0 };
  if (zoom >= LOD_FULL_3D_ZOOM || prefer3d) {
    if (zoom >= LOD_FULL_3D_ZOOM) return { shell: 0, volumetric: 1 };
    const t = (LOD_FULL_3D_ZOOM - zoom) / (LOD_FULL_3D_ZOOM - LOD_EXIT_3D_ZOOM);
    return { shell: Math.max(0, Math.min(1, t)), volumetric: 1 };
  }
  if (zoom <= LOD_EXIT_3D_ZOOM) return { shell: 1, volumetric: 0 };
  const t = (zoom - LOD_EXIT_3D_ZOOM) / (LOD_ENTER_3D_ZOOM - LOD_EXIT_3D_ZOOM);
  return { shell: 1 - t, volumetric: t };
}

function cellIndex(lat, lon, stepDeg) {
  return {
    i: Math.floor((lat + 90) / stepDeg),
    j: Math.floor((lon + 180) / stepDeg)
  };
}

function cellCenter(i, j, stepDeg) {
  return {
    lat: (i + 0.5) * stepDeg - 90,
    lon: (j + 0.5) * stepDeg - 180
  };
}

function cellKey(i, j) {
  return `${i},${j}`;
}

function hash01(a, b, salt = 0) {
  let x = (a * 374_761 + b * 668_265 + salt * 982_451) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) / 4_294_967_295;
}

/** Large regions can be clear, patchy, or overcast — not uniform coverage. */
function cellRegionalProfile(i, j) {
  const region = hash01(i >> 2, j >> 2, 17) * 0.48 + hash01(i >> 1, j >> 1, 31) * 0.32;
  const local = hash01(i, j, 97);
  const combined = region + local * 0.2;

  if (combined < 0.17) return { spawn: false, intensity: 0 };
  if (combined < 0.34) return { spawn: true, intensity: 0.18 + local * 0.22 };
  if (combined < 0.55) return { spawn: true, intensity: 0.42 + local * 0.28 };
  if (combined < 0.76) return { spawn: true, intensity: 0.68 + local * 0.22 };
  return { spawn: true, intensity: 0.86 + local * 0.14 };
}

/**
 * Hybrid clouds:
 * - Far: global GIBS 2D mask (+ procedural gap fill) + south-pole mirror duplicate.
 * - Zoom in: global layers fade out smoothly; 3D volumetric clouds take over.
 * - Polar caps cover latitudes Web Mercator cannot reach.
 */
export async function addHybridCloudLayers(viewer, opts = {}) {
  const scene = viewer.scene;
  let isVisible = opts.visible ?? true;
  const shellOpacity = opts.shellOpacity ?? 0.92;
  const polarOpacity = opts.polarOpacity ?? 0.82;

  const time = opts.time || (await findLatestGibsDate());

  const { canvas: mosaicCanvas, layer } = await loadMosaicCanvas(time);
  const { canvas: baseMask, cloudPixels } = buildCloudMaskCanvas(mosaicCanvas);

  // Original global layer (gap-filled); left untouched by south mirror logic.
  const maskCanvas = cloneCanvas(baseMask);
  fillMaskGapsWithProceduralClouds(maskCanvas);

  // Duplicate layer: northern hemisphere mirrored onto the south pole region.
  const southMirrorCanvas = buildSouthPoleMirrorMask(baseMask);
  console.log(
    `Hybrid clouds: ${MOSAIC_WIDTH}x${MOSAIC_HEIGHT} mask from ${layer} ` +
    `(${cloudPixels.toLocaleString()} real cloud pixels + procedural fill + south mirror)`
  );

  const sampleDensity = makeCombinedDensitySampler(maskCanvas, southMirrorCanvas);

  const maskUrl = await canvasToObjectUrl(maskCanvas);
  const provider = new Cesium.SingleTileImageryProvider({
    url: maskUrl,
    rectangle: Cesium.Rectangle.fromDegrees(-180, -90, 180, 90),
    tileWidth: maskCanvas.width,
    tileHeight: maskCanvas.height
  });

  const imageryLayer = viewer.imageryLayers.addImageryProvider(provider);
  imageryLayer.alpha = isVisible ? shellOpacity : 0;
  imageryLayer.show = isVisible;

  const southMirrorUrl = await canvasToObjectUrl(southMirrorCanvas);
  const southProvider = new Cesium.SingleTileImageryProvider({
    url: southMirrorUrl,
    rectangle: Cesium.Rectangle.fromDegrees(-180, -90, 180, 90),
    tileWidth: southMirrorCanvas.width,
    tileHeight: southMirrorCanvas.height
  });

  const southImageryLayer = viewer.imageryLayers.addImageryProvider(southProvider);
  southImageryLayer.alpha = isVisible ? shellOpacity * 0.88 : 0;
  southImageryLayer.show = isVisible;
  viewer.imageryLayers.raiseToTop(southImageryLayer);
  viewer.imageryLayers.raiseToTop(imageryLayer);

  const polarCaps = addPolarCloudCaps(viewer, { opacity: polarOpacity });
  polarCaps.setVisible(isVisible);

  /** @type {Map<string, { collection: object, clouds: object[], cloudCount: number }>} */
  const cellSprites = new Map();
  /** @type {Set<string>} */
  const emptyCells = new Set();
  let cloudBudget = 0;
  let prefer3d = false;
  let preferLocalClusters = false;
  let lastCenterCellI = NaN;
  let lastCenterCellJ = NaN;
  let lastCellStepDeg = COARSE_CELL_STEP_DEG;
  let lastAppliedAlpha = 1;
  let want3d = false;
  let pendingGridReset = false;
  const stableAnchor = { lat: NaN, lng: NaN };
  /** @type {{ lat: number, lon: number } | null} */
  let pendingCenter = null;
  let currentZoom = 0;
  let currentViewRangeM = 2_000;
  /** @type {ReturnType<typeof gridConfig> | null} */
  let currentGrid = null;
  /** @type {{ i: number, j: number }[]} */
  const spawnQueue = [];
  const queuedCells = new Set();

  function gridConfig(zoom) {
    const local = zoom >= LOCAL_CLUSTER_ZOOM_ENTER || (preferLocalClusters && zoom >= LOCAL_CLUSTER_ZOOM_EXIT);
    return {
      local,
      stepDeg: cellStepDeg(zoom),
      viewRadius: local ? VIEW_CELL_RADIUS_FINE : VIEW_CELL_RADIUS_COARSE,
      despawnRadius: local ? DESPAWN_CELL_RADIUS_FINE : DESPAWN_CELL_RADIUS_COARSE,
      maxClouds: local ? LOCAL_MAX_CLOUDS_FINE : LOCAL_MAX_CLOUDS_COARSE,
      maxPerCell: local ? MAX_CLOUDS_PER_CELL_FINE : MAX_CLOUDS_PER_CELL_COARSE
    };
  }

  function spawnCell(i, j, zoom, viewRangeM, grid) {
    const key = cellKey(i, j);
    if (cellSprites.has(key) || emptyCells.has(key)) return;

    const profile = cellRegionalProfile(i, j);
    if (!profile.spawn) {
      emptyCells.add(key);
      return;
    }

    const { lat, lon } = cellCenter(i, j, grid.stepDeg);
    const remaining = grid.maxClouds - cloudBudget;
    if (remaining < 3) return;

    const seed = (i * 7_919 + j * 104_729 + Math.round(grid.stepDeg * 10_000)) >>> 0;
    const budgetCap = Math.max(
      4,
      Math.floor(grid.maxPerCell * (0.35 + profile.intensity * 0.85))
    );
    const budget = Math.min(budgetCap, remaining);

    const collection = new Cesium.CloudCollection();
    collection.show = want3d;
    scene.primitives.add(collection);

    let clouds = [];
    if (grid.local) {
      const gibDensity = sampleDensity(lon, lat);
      const intensity = profile.intensity * (0.55 + gibDensity * 0.65);
      clouds = spawnZoomCluster(
        collection,
        lat,
        lon,
        viewRangeM,
        seed,
        budget,
        intensity
      );
    } else {
      const gibDensity = sampleDensity(lon, lat);
      if (gibDensity < CELL_DENSITY_CUTOFF && profile.intensity < 0.45) {
        destroyCloudCollection(scene, collection);
        emptyCells.add(key);
        return;
      }
      const intensity = profile.intensity * (0.4 + gibDensity * 0.9);
      clouds = spawnVolumetricCluster(
        collection,
        lat,
        lon,
        gibDensity,
        seed,
        budget,
        intensity
      );
    }

    if (clouds.length === 0) {
      destroyCloudCollection(scene, collection);
      emptyCells.add(key);
      return;
    }

    cloudBudget += clouds.length;
    cellSprites.set(key, { collection, clouds, cloudCount: clouds.length });
  }

  function despawnCell(i, j) {
    const key = cellKey(i, j);
    const entry = cellSprites.get(key);
    if (!entry) return;
    destroyCloudCollection(scene, entry.collection);
    cloudBudget -= entry.cloudCount;
    cellSprites.delete(key);
  }

  /** Add missing cells to the spawn queue without discarding in-flight work. */
  function enqueueVisibleCells(centerLat, centerLon, grid) {
    const { i: ci, j: cj } = cellIndex(centerLat, centerLon, grid.stepDeg);

    for (let dy = -grid.viewRadius; dy <= grid.viewRadius; dy++) {
      for (let dx = -grid.viewRadius; dx <= grid.viewRadius; dx++) {
        const i = ci + dy;
        const j = cj + dx;
        const key = cellKey(i, j);
        if (cellSprites.has(key) || emptyCells.has(key) || queuedCells.has(key)) continue;
        queuedCells.add(key);
        spawnQueue.push({ i, j });
      }
    }
  }

  function despawnOutOfRangeCells(centerLat, centerLon, grid, budget = MAX_DESPAWN_CELLS_PER_FRAME) {
    const { i: ci, j: cj } = cellIndex(centerLat, centerLon, grid.stepDeg);
    let removed = 0;
    for (const key of [...cellSprites.keys()]) {
      if (removed >= budget) break;
      const [i, j] = key.split(',').map(Number);
      if (Math.abs(i - ci) > grid.despawnRadius || Math.abs(j - cj) > grid.despawnRadius) {
        despawnCell(i, j);
        removed++;
      }
    }
    return removed;
  }

  /** Runs before render — safe window for CloudCollection create/destroy. */
  function processCloudGrid() {
    if (pendingGridReset) {
      for (const entry of cellSprites.values()) {
        entry.collection.show = false;
      }
      if (cellSprites.size > 0) {
        const keys = [...cellSprites.keys()].slice(0, MAX_DESPAWN_CELLS_PER_FRAME);
        for (const key of keys) {
          const [i, j] = key.split(',').map(Number);
          despawnCell(i, j);
        }
        return;
      }
      emptyCells.clear();
      cloudBudget = 0;
      pendingGridReset = false;
      resetAnchor();
      spawnQueue.length = 0;
      queuedCells.clear();
    }

    if (!want3d || !pendingCenter || !currentGrid) {
      for (const entry of cellSprites.values()) {
        entry.collection.show = false;
      }
      return;
    }

    for (const entry of cellSprites.values()) {
      entry.collection.show = true;
    }

    despawnOutOfRangeCells(pendingCenter.lat, pendingCenter.lon, currentGrid);

    let spawned = 0;
    while (spawned < MAX_SPAWN_CELLS_PER_FRAME && spawnQueue.length > 0) {
      const next = spawnQueue.shift();
      if (!next) break;
      queuedCells.delete(cellKey(next.i, next.j));
      spawnCell(next.i, next.j, currentZoom, currentViewRangeM, currentGrid);
      spawned++;
    }

    if (spawnQueue.length === 0 && cloudBudget < currentGrid.maxClouds) {
      enqueueVisibleCells(pendingCenter.lat, pendingCenter.lon, currentGrid);
    }
  }

  function clearAllCells() {
    pendingGridReset = true;
    spawnQueue.length = 0;
    queuedCells.clear();
  }

  function resetAnchor() {
    stableAnchor.lat = NaN;
    stableAnchor.lng = NaN;
    lastCenterCellI = NaN;
    lastCenterCellJ = NaN;
  }

  function clearAllCellsImmediate() {
    for (const key of [...cellSprites.keys()]) {
      const [i, j] = key.split(',').map(Number);
      despawnCell(i, j);
    }
    emptyCells.clear();
    cloudBudget = 0;
    resetAnchor();
    spawnQueue.length = 0;
    queuedCells.clear();
    pendingGridReset = false;
  }

  function applyCloudAlpha(multiplier) {
    if (Math.abs(multiplier - lastAppliedAlpha) < 0.02) return;
    lastAppliedAlpha = multiplier;
    for (const entry of cellSprites.values()) {
      setCloudBrightness(entry.clouds, multiplier);
    }
  }

  function updateVisualLod() {
    const viewRangeM = getStableViewRange(viewer);
    const zoom = heightToZoom(viewRangeM);

    if (zoom >= LOD_ENTER_3D_ZOOM) prefer3d = true;
    else if (zoom <= LOD_EXIT_3D_ZOOM) prefer3d = false;

    if (zoom >= LOCAL_CLUSTER_ZOOM_ENTER) preferLocalClusters = true;
    else if (zoom <= LOCAL_CLUSTER_ZOOM_EXIT) preferLocalClusters = false;

    const grid = gridConfig(zoom);
    const { shell: shellW, volumetric: volW } = lodBlend(zoom, prefer3d);
    const zoomFade = globalLayerFadeFromZoom(zoom);
    const globalAlpha = shellOpacity * shellW * zoomFade * (isVisible ? 1 : 0);

    imageryLayer.show = isVisible && globalAlpha > 0.01;
    imageryLayer.alpha = globalAlpha;

    southImageryLayer.show = isVisible && globalAlpha > 0.01;
    southImageryLayer.alpha = globalAlpha * 0.88;

    polarCaps.setVisible(isVisible);
    polarCaps.setOpacity(polarOpacity * Math.max(0.45, shellW * zoomFade));

    want3d = isVisible && (prefer3d || volW > 0.08);

    const fogTarget =
      want3d && grid.local
        ? BASE_FOG_DENSITY + 1.1e-4 * localClusterWeight(zoom)
        : BASE_FOG_DENSITY;
    scene.fog.density = Cesium.Math.lerp(scene.fog.density, fogTarget, 0.08);

    currentZoom = zoom;
    currentViewRangeM = viewRangeM;
    currentGrid = grid;

    if (Math.abs(grid.stepDeg - lastCellStepDeg) > 1e-6) {
      clearAllCells();
      lastCellStepDeg = grid.stepDeg;
      resetAnchor();
    }

    if (want3d) {
      const rawCenter = getViewAnchor(scene);
      if (rawCenter) {
        const anchorMoved = updateStableAnchor(rawCenter, grid, stableAnchor);
        if (Number.isFinite(stableAnchor.lat)) {
          pendingCenter = { lat: stableAnchor.lat, lng: stableAnchor.lng };
          const { i: ci, j: cj } = cellIndex(stableAnchor.lat, stableAnchor.lng, grid.stepDeg);
          const cellChanged = ci !== lastCenterCellI || cj !== lastCenterCellJ;
          if (anchorMoved || cellChanged || spawnQueue.length === 0) {
            enqueueVisibleCells(stableAnchor.lat, stableAnchor.lng, grid);
            lastCenterCellI = ci;
            lastCenterCellJ = cj;
          }
        }
      } else if (Number.isFinite(stableAnchor.lat)) {
        // Sky/horizon pitch — keep last ground anchor so clouds don't vanish.
        pendingCenter = { lat: stableAnchor.lat, lng: stableAnchor.lng };
      }
    } else {
      pendingCenter = null;
      if (cellSprites.size > 0) clearAllCells();
    }

    if (want3d && !pendingGridReset) {
      const clusterBoost = grid.local ? 0.88 + localClusterWeight(zoom) * 0.12 : 1;
      const alpha =
        zoom >= LOD_FULL_3D_ZOOM ? clusterBoost : prefer3d ? clusterBoost : Math.max(0.85, volW);
      applyCloudAlpha(alpha);
    }
  }

  function onPreUpdate() {
    updateVisualLod();
    processCloudGrid();
  }

  const preUpdateListener = scene.preUpdate.addEventListener(onPreUpdate);
  onPreUpdate();

  return {
    setVisible(visible) {
      isVisible = visible;
      if (!visible) clearAllCells();
      else updateVisualLod();
    },
    destroy() {
      clearAllCellsImmediate();
      try { scene.preUpdate.removeEventListener(preUpdateListener); } catch {}
      try { viewer.imageryLayers.remove(imageryLayer, false); } catch {}
      try { viewer.imageryLayers.remove(southImageryLayer, false); } catch {}
      try { polarCaps.destroy(); } catch {}
      try { URL.revokeObjectURL(maskUrl); } catch {}
      try { URL.revokeObjectURL(southMirrorUrl); } catch {}
    },
    source: layer
  };
}
