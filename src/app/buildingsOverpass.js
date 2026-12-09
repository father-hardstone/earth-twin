import * as Cesium from 'cesium';
import { OVERPASS_API_URLS } from '../config/endpoints.js';

const MAX_BUILDINGS = 900;
const MAX_BBOX_SPAN_DEG = 0.12;
const MIN_ZOOM = 13.2;
const REFRESH_DEBOUNCE_MS = 1400;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function parseBuildingHeight(tags = {}) {
  const rawHeight = Number.parseFloat(tags.height);
  if (Number.isFinite(rawHeight) && rawHeight > 0) return clamp(rawHeight, 2, 420);

  const levels = Number.parseFloat(tags['building:levels'] ?? tags.levels);
  if (Number.isFinite(levels) && levels > 0) return clamp(levels * 3.2, 3, 420);

  switch (tags.building) {
    case 'skyscraper':
    case 'commercial':
    case 'office':
      return 45;
    case 'apartments':
    case 'residential':
      return 18;
    case 'house':
    case 'detached':
      return 8;
    case 'garage':
    case 'shed':
      return 4;
    default:
      return 12;
  }
}

function buildingColor(tags = {}) {
  const type = tags.building ?? 'yes';
  if (type === 'commercial' || type === 'retail' || type === 'office') {
    return Cesium.Color.fromCssColorString('#9aa3ad').withAlpha(0.88);
  }
  if (type === 'industrial' || type === 'warehouse') {
    return Cesium.Color.fromCssColorString('#8b939c').withAlpha(0.86);
  }
  if (type === 'church' || type === 'cathedral' || type === 'chapel') {
    return Cesium.Color.fromCssColorString('#b5a99a').withAlpha(0.9);
  }
  return Cesium.Color.fromCssColorString('#b8c0c8').withAlpha(0.85);
}

function getViewBbox(viewer) {
  const rect = viewer.camera.computeViewRectangle(Cesium.Ellipsoid.WGS84);
  if (!rect) return null;

  let south = Cesium.Math.toDegrees(rect.south);
  let west = Cesium.Math.toDegrees(rect.west);
  let north = Cesium.Math.toDegrees(rect.north);
  let east = Cesium.Math.toDegrees(rect.east);

  const latMid = (south + north) * 0.5;
  const lonMid = (west + east) * 0.5;
  const latSpan = north - south;
  const lonSpan = east - west;

  if (latSpan > MAX_BBOX_SPAN_DEG || lonSpan > MAX_BBOX_SPAN_DEG) {
    const half = MAX_BBOX_SPAN_DEG * 0.5;
    south = latMid - half;
    north = latMid + half;
    west = lonMid - half;
    east = lonMid + half;
  }

  return { south, west, north, east };
}

function buildOverpassQuery(bbox) {
  const { south, west, north, east } = bbox;
  return `[out:json][timeout:25];
(
  way["building"](${south},${west},${north},${east});
);
out body;
>;
out skel qt;`;
}

async function fetchOverpass(query) {
  let lastError = null;
  for (const baseUrl of OVERPASS_API_URLS) {
    try {
      const response = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`
      });
      if (!response.ok) throw new Error(`Overpass ${response.status}`);
      return await response.json();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('Overpass request failed');
}

function waysToFootprints(elements) {
  const nodes = new Map();
  const ways = [];

  for (const element of elements ?? []) {
    if (element.type === 'node') {
      nodes.set(element.id, element);
    } else if (element.type === 'way' && element.tags?.building) {
      ways.push(element);
    }
  }

  const footprints = [];
  for (const way of ways) {
    const ring = [];
    for (const nodeId of way.nodes ?? []) {
      const node = nodes.get(nodeId);
      if (!node) continue;
      ring.push([node.lon, node.lat]);
    }
    if (ring.length < 3) continue;
    if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) {
      ring.push(ring[0]);
    }
    footprints.push({
      ring,
      tags: way.tags ?? {}
    });
    if (footprints.length >= MAX_BUILDINGS) break;
  }

  return footprints;
}

function createExtrudedPrimitive(footprints, translucent) {
  const instances = [];

  for (const footprint of footprints) {
    const positions = Cesium.Cartesian3.fromDegreesArray(footprint.ring.flat());
    if (positions.length < 3) continue;

    const height = parseBuildingHeight(footprint.tags);
    const color = buildingColor(footprint.tags);
    if (translucent) color.alpha *= 0.42;

    instances.push(
      new Cesium.GeometryInstance({
        geometry: new Cesium.PolygonGeometry({
          polygonHierarchy: new Cesium.PolygonHierarchy(positions),
          height: 0,
          extrudedHeight: height,
          vertexFormat: Cesium.PerInstanceColorAppearance.VERTEX_FORMAT
        }),
        attributes: {
          color: Cesium.ColorGeometryInstanceAttribute.fromColor(color)
        }
      })
    );
  }

  if (instances.length === 0) return null;

  return new Cesium.Primitive({
    geometryInstances: instances,
    appearance: new Cesium.PerInstanceColorAppearance({
      closed: true,
      translucent: translucent || instances.length > 400
    }),
    asynchronous: true
  });
}

export function createOverpassBuildingsLayer(viewer, { hasGoogleTiles = false } = {}) {
  let primitive = null;
  let refreshTimer = 0;
  let inFlight = false;
  let visible = true;
  let lastQueryKey = '';

  const collection = new Cesium.PrimitiveCollection();
  collection.name = 'overpass-buildings';
  viewer.scene.primitives.add(collection);

  const clearPrimitive = () => {
    if (!primitive) return;
    try {
      collection.remove(primitive);
    } catch (e) {}
    primitive = null;
  };

  const refresh = async (getZoom) => {
    if (!visible || inFlight) return;

    const zoom = typeof getZoom === 'function' ? getZoom() : 0;
    if (!Number.isFinite(zoom) || zoom < MIN_ZOOM) {
      clearPrimitive();
      return;
    }

    const bbox = getViewBbox(viewer);
    if (!bbox) return;

    const queryKey = `${bbox.south.toFixed(3)}:${bbox.west.toFixed(3)}:${bbox.north.toFixed(3)}:${bbox.east.toFixed(3)}:${Math.floor(zoom)}`;
    if (queryKey === lastQueryKey && primitive) return;
    lastQueryKey = queryKey;

    inFlight = true;
    try {
      const data = await fetchOverpass(buildOverpassQuery(bbox));
      const footprints = waysToFootprints(data.elements);
      clearPrimitive();

      const height = viewer.camera.positionCartographic?.height ?? Number.POSITIVE_INFINITY;
      const softenForGoogle = hasGoogleTiles && height < 4000;
      primitive = createExtrudedPrimitive(footprints, softenForGoogle);
      if (primitive) {
        collection.add(primitive);
      }
    } catch (error) {
      console.warn('OpenStreetMap building fallback failed:', error);
    } finally {
      inFlight = false;
    }
  };

  const scheduleRefresh = (getZoom) => {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      refresh(getZoom);
    }, REFRESH_DEBOUNCE_MS);
  };

  return {
    collection,
    scheduleRefresh,
    refresh,
    setVisible(next) {
      visible = !!next;
      collection.show = visible;
      if (!visible) clearPrimitive();
    },
    destroy() {
      window.clearTimeout(refreshTimer);
      clearPrimitive();
      try {
        viewer.scene.primitives.remove(collection);
      } catch (e) {}
    }
  };
}
