import * as Cesium from 'cesium';
import {
  clamp,
  rad,
  zoomToHeight,
  heightToZoom,
  cameraCenterLngLat,
  MIN_VIEW_RANGE_M,
  MAX_VIEW_RANGE_M
} from './cesiumUtils.js';

export { MIN_VIEW_RANGE_M, MAX_VIEW_RANGE_M } from './cesiumUtils.js';
const PITCH_SLIDER_WEIGHT = 0.7;
const WHEEL_ZOOM_BASE = 1.11;

export function clampViewRange(rangeMeters) {
  return clamp(Number(rangeMeters), MIN_VIEW_RANGE_M, MAX_VIEW_RANGE_M);
}

function pickViewCenter(scene) {
  const center = cameraCenterLngLat(scene);
  if (center) return center;

  try {
    const cam = scene.camera;
    const pos = cam?.position;
    if (
      !pos ||
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(pos.z)
    ) {
      return null;
    }

    const canvas = scene.canvas;
    const screen = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
    const ray = cam.getPickRay(screen);
    if (!ray) return null;
    const hit = scene.globe.pick(ray, scene);
    if (!hit) return null;
    const carto = Cesium.Cartographic.fromCartesian(hit, Cesium.Ellipsoid.WGS84);
    const lng = (carto.longitude * 180) / Math.PI;
    const lat = (carto.latitude * 180) / Math.PI;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    return { lng, lat };
  } catch (e) {
    return null;
  }
}

/** Ground point under view — ellipsoid pick with terrain ray fallback. */
export function getViewAnchor(scene) {
  return pickViewCenter(scene);
}

export function getCameraViewRange(viewer) {
  const center = pickViewCenter(viewer.scene);
  if (!center) {
    const h = viewer.scene.camera.positionCartographic?.height;
    return clampViewRange(Number.isFinite(h) ? h : MAX_VIEW_RANGE_M);
  }
  const target = Cesium.Cartesian3.fromDegrees(center.lng, center.lat);
  const dist = Cesium.Cartesian3.distance(viewer.scene.camera.position, target);
  if (!Number.isFinite(dist) || dist < 1) {
    const h = viewer.scene.camera.positionCartographic?.height;
    return clampViewRange(Number.isFinite(h) ? h : MIN_VIEW_RANGE_M);
  }
  return clampViewRange(dist);
}

/**
 * Pitch-stable range for LOD: horizon tilt stretches screen-center distance;
 * use min(ground distance, camera altitude) so zoom doesn't swing with pitch.
 */
export function getStableViewRange(viewer) {
  const viewRange = getCameraViewRange(viewer);
  const carto = viewer.scene.camera.positionCartographic;
  const height = Number.isFinite(carto?.height) ? carto.height : viewRange;
  return clampViewRange(Math.min(viewRange, height));
}

export function getStableCloudZoom(viewer) {
  return heightToZoom(getStableViewRange(viewer));
}

export function uiPitchToCameraRad(pitchDeg) {
  const weighted = clamp(clamp(Number(pitchDeg), 0, 89.0) * PITCH_SLIDER_WEIGHT, 0, 89.0);
  return rad(weighted - 90);
}

export function resolveViewTarget(viewer, opts = {}) {
  const cam = viewer.scene.camera;
  const currentCenter = pickViewCenter(viewer.scene) ?? { lng: 0, lat: 0 };
  const center = opts.center;
  const lng = Array.isArray(center) ? Number(center[0]) : currentCenter.lng;
  const lat = Array.isArray(center) ? Number(center[1]) : currentCenter.lat;

  let range = Number.isFinite(opts.zoom) ? zoomToHeight(opts.zoom) : getCameraViewRange(viewer);
  range = clampViewRange(range);
  const heading = Number.isFinite(opts.bearing) ? rad(opts.bearing) : cam.heading;
  const pitch = Number.isFinite(opts.pitch) ? uiPitchToCameraRad(opts.pitch) : cam.pitch;

  return { lng, lat, range, heading, pitch };
}

export function flyCameraView(viewer, target, duration) {
  const clamped = {
    ...target,
    range: clampViewRange(target.range)
  };

  const destination = Cesium.Cartesian3.fromDegrees(clamped.lng, clamped.lat);
  const offset = new Cesium.HeadingPitchRange(clamped.heading, clamped.pitch, clamped.range);
  const dur = Number.isFinite(duration) ? duration : 0;

  if (dur <= 0) {
    viewer.camera.lookAt(destination, offset);
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    try {
      viewer.scene.requestRender();
    } catch (e) {}
    return;
  }

  viewer.scene.camera.flyTo({
    destination,
    offset,
    duration: dur
  });
}

/**
 * Consistent wheel zoom toward screen center — avoids native Cesium zoom stutter bands.
 * `exact`: apply `wheelDelta` as given (120 = one notch) instead of clamping it to a notch-sized step;
 * used by the per-frame smoothing, which feeds in small slices of a wheel movement.
 * Returns false when nothing moved (limit reached).
 */
export function applyWheelZoom(viewer, wheelDelta, exact = false) {
  const delta = Number(wheelDelta);
  if (!Number.isFinite(delta) || delta === 0) return false;

  const cam = viewer.scene.camera;
  const center = pickViewCenter(viewer.scene);
  const steps = exact ? Math.abs(delta) / 120 : clamp(Math.abs(delta) / 120, 0.35, 2.5);
  const factor = Math.pow(WHEEL_ZOOM_BASE, delta > 0 ? steps : -steps);

  if (!center) {
    // Nothing under the view centre (looking at the sky/horizon): the globe can't be picked, so
    // the wheel used to do nothing. Dolly along the view direction instead, scaled by altitude.
    const h = cam.positionCartographic?.height;
    if (!Number.isFinite(h)) return false;
    const amount = Math.max(h, 50) * (1 - 1 / factor);
    if (!Number.isFinite(amount)) return false;
    if (amount > 0 && h - amount < MIN_VIEW_RANGE_M * 0.5) return false; // don't dive into the ground
    cam.move(cam.direction, amount);
    return true;
  }

  const range = getCameraViewRange(viewer);
  const newRange = clampViewRange(range / factor);
  if (Math.abs(newRange - range) < (exact ? range * 1e-6 : 0.25)) return false;

  // Heading/pitch must be read in the frame of the point we orbit, not at the camera: lookAt takes them
  // there, and over long distances the two frames differ, which made the tilt jump while zooming out.
  let heading = cam.heading;
  let pitch = cam.pitch;
  try {
    const target = Cesium.Cartesian3.fromDegrees(center.lng, center.lat);
    const inv = Cesium.Matrix4.inverseTransformation(
      Cesium.Transforms.eastNorthUpToFixedFrame(target),
      new Cesium.Matrix4()
    );
    const d = Cesium.Matrix4.multiplyByPointAsVector(inv, cam.directionWC, new Cesium.Cartesian3());
    const len = Cesium.Cartesian3.magnitude(d);
    if (len > 0.5 && Number.isFinite(len)) {
      pitch = Math.asin(clamp(d.z / len, -1, 1));
      // Straight down, the heading has no meaning (the horizontal part is rounding noise): keep the camera's own.
      if (Math.hypot(d.x, d.y) / len > 0.02) heading = Math.atan2(d.x, d.y);
    }
  } catch (e) {}

  flyCameraView(
    viewer,
    {
      lng: center.lng,
      lat: center.lat,
      range: newRange,
      heading,
      pitch
    },
    0
  );
  return true;
}
