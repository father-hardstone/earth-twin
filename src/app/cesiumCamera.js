import * as Cesium from 'cesium';
import {
  clamp,
  rad,
  zoomToHeight,
  heightToZoom,
  MIN_VIEW_RANGE_M,
  MAX_VIEW_RANGE_M
} from './cesiumUtils.js';

export { MIN_VIEW_RANGE_M, MAX_VIEW_RANGE_M } from './cesiumUtils.js';
const WHEEL_ZOOM_BASE = 1.11;

export function clampViewRange(rangeMeters) {
  return clamp(Number(rangeMeters), MIN_VIEW_RANGE_M, MAX_VIEW_RANGE_M);
}

const PICK_TERRAIN_BELOW_M = 150_000; // closer than this, mountains make a real difference to the distance

let picked = null;
const pickedView = new Cesium.Matrix4();
let pickedAt = -Infinity;

/** Ground point at the middle of the screen: {lng, lat, point}, or null when looking at the sky. */
function pickViewCenter(scene) {
  const cam = scene.camera;
  // Finding the ground under a ray costs a few milliseconds near the ground: while the view stands still the answer
  // is kept (looked at again once a second, as finer terrain may arrive).
  const now = performance.now();
  if (Cesium.Matrix4.equals(cam.viewMatrix, pickedView) && now - pickedAt < 1000) return picked;
  pickedAt = now;
  Cesium.Matrix4.clone(cam.viewMatrix, pickedView);
  picked = null;
  try {
    if (!Number.isFinite(cam.position?.x)) return null;
    // The canvas size from its pixel buffer: reading its size on the page would make the browser lay the page out.
    const screen = new Cesium.Cartesian2(scene.canvas.width / 2 / scene.pixelRatio, scene.canvas.height / 2 / scene.pixelRatio);
    let point;
    if ((cam.positionCartographic?.height ?? Infinity) < PICK_TERRAIN_BELOW_M) {
      const ray = cam.getPickRay(screen);
      point = ray && scene.globe.pick(ray, scene);
    }
    point ??= cam.pickEllipsoid(screen, Cesium.Ellipsoid.WGS84);
    if (!point) return null;
    const carto = Cesium.Cartographic.fromCartesian(point, Cesium.Ellipsoid.WGS84);
    const lng = Cesium.Math.toDegrees(carto.longitude);
    const lat = Cesium.Math.toDegrees(carto.latitude);
    if (Number.isFinite(lng) && Number.isFinite(lat)) picked = { lng, lat, point };
  } catch (e) {}
  return picked;
}

/** Ground point under view, or null. */
export function getViewAnchor(scene) {
  return pickViewCenter(scene);
}

/** Height of the visible ground (metres above the ellipsoid; the sea counts as 0) at a position. */
function groundAt(viewer, cartographic) {
  try {
    const h = viewer.scene.globe.getHeight(cartographic);
    if (Number.isFinite(h)) return Math.max(0, h);
  } catch (e) {}
  return 0;
}

export function getHeightAboveGround(viewer) {
  const carto = viewer.scene.camera.positionCartographic;
  if (!Number.isFinite(carto?.height)) return NaN;
  return Math.max(0, carto.height - groundAt(viewer, carto));
}

export function getCameraViewRange(viewer) {
  const center = pickViewCenter(viewer.scene);
  const dist = center
    ? Cesium.Cartesian3.distance(viewer.scene.camera.positionWC, center.point)
    : getHeightAboveGround(viewer);
  return clampViewRange(Number.isFinite(dist) ? dist : MAX_VIEW_RANGE_M);
}

/**
 * Heading and pitch of the view measured at the ground point it looks at, which is how lookAt takes them. Measured at
 * the camera they differ over long distances (the planet curves away in between).
 */
function anglesAt(cam, point) {
  const inv = Cesium.Matrix4.inverseTransformation(
    Cesium.Transforms.eastNorthUpToFixedFrame(point),
    new Cesium.Matrix4()
  );
  const d = Cesium.Matrix4.multiplyByPointAsVector(inv, cam.directionWC, new Cesium.Cartesian3());
  const len = Cesium.Cartesian3.magnitude(d);
  if (!(len > 0.5)) return { heading: cam.heading, pitch: cam.pitch };
  return {
    // Straight down, the heading has no meaning (the horizontal part is rounding noise): keep the camera's own.
    heading: Math.hypot(d.x, d.y) / len > 0.02 ? Math.atan2(d.x, d.y) : cam.heading,
    pitch: Math.asin(clamp(d.z / len, -1, 1))
  };
}

/**
 * The current view: the ground point being looked at, how far away it is, and from which direction. `point` is null
 * when looking at the sky; `range` is then the height above ground.
 */
export function getOrbitView(viewer) {
  const cam = viewer.scene.camera;
  const center = pickViewCenter(viewer.scene);
  const range = getCameraViewRange(viewer);
  if (!center) return { point: null, range, heading: cam.heading, pitch: cam.pitch };
  return { ...center, range, ...anglesAt(cam, center.point) };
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

/** Panel pitch: 0 = straight down, 90 = level with the ground. */
export function uiPitchToCameraRad(pitchDeg) {
  return rad(clamp(Number(pitchDeg), 0, 89) - 90);
}

/**
 * Turns {center, zoom, bearing, pitch} into a full view; whatever is left out stays as it is now.
 * Returns {point, range, heading, pitch}; point is null when there is no ground in view to turn around.
 */
export function resolveViewTarget(viewer, opts = {}, groundHeight) {
  const now = getOrbitView(viewer);
  let point = now.point;
  if (Array.isArray(opts.center)) {
    const carto = Cesium.Cartographic.fromDegrees(Number(opts.center[0]), Number(opts.center[1]));
    carto.height = Math.max(0, groundHeight ?? groundAt(viewer, carto));
    point = Cesium.Cartographic.toCartesian(carto);
  }
  return {
    point,
    range: clampViewRange(Number.isFinite(opts.zoom) ? zoomToHeight(opts.zoom) : now.range),
    heading: Number.isFinite(opts.bearing) ? rad(opts.bearing) : now.heading,
    pitch: Number.isFinite(opts.pitch) ? uiPitchToCameraRad(opts.pitch) : now.pitch
  };
}

/** Puts the camera at a view straight away. */
export function setOrbitView(viewer, view) {
  const cam = viewer.camera;
  const range = clampViewRange(view.range);
  if (view.point) {
    // A hair off vertical: exactly straight down, lookAt forgets which way the top of the screen points.
    const pitch = Math.max(view.pitch, -Math.PI / 2 + 1e-4);
    cam.lookAt(view.point, new Cesium.HeadingPitchRange(view.heading, pitch, range));
    cam.lookAtTransform(Cesium.Matrix4.IDENTITY);
    // Tilted low over mountains the camera could end up inside one: lift it out, looking the same way.
    const carto = cam.positionCartographic;
    const floor = groundAt(viewer, carto) + MIN_VIEW_RANGE_M * 0.5;
    if (carto.height < floor) {
      cam.setView({
        destination: Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, floor),
        orientation: { heading: cam.heading, pitch: cam.pitch, roll: 0 }
      });
    }
  } else {
    // Looking at the sky: stay above the same spot.
    const carto = Cesium.Cartographic.clone(cam.positionCartographic);
    carto.height = groundAt(viewer, carto) + range;
    cam.setView({
      destination: Cesium.Cartographic.toCartesian(carto),
      orientation: { heading: view.heading, pitch: view.pitch, roll: 0 }
    });
  }
  try {
    viewer.scene.requestRender();
  } catch (e) {}
}

/**
 * Low over the ground and looking ahead, the spot in the middle of the screen is far away: turning should turn you on
 * the spot, not swing you around that spot.
 */
export function isLookingAhead(viewer) {
  const cam = viewer.scene.camera;
  return (cam.positionCartographic?.height ?? Infinity) < 20_000 && cam.pitch > Cesium.Math.toRadians(-25);
}

/** Turns on the spot. */
export function setHeading(viewer, heading) {
  const { pitch } = viewer.camera;
  viewer.camera.setView({ orientation: { heading, pitch, roll: 0 } });
}

let stopMove = null;

/** True while the camera is on its way somewhere by itself. */
export function isMovingByItself(viewer) {
  return !!stopMove || !!viewer.camera._currentFlight;
}

/** Moves to a view over `seconds`, around the same ground point. Any drag or wheel turn takes over at once. */
export function animateOrbitView(viewer, to, seconds) {
  stopMove?.();
  if (!(seconds > 0)) return setOrbitView(viewer, to);
  viewer.camera.cancelFlight();
  const from = getOrbitView(viewer);
  if (!to.point) from.point = null;
  const onlyTurn = to.range === from.range && to.pitch === from.pitch && isLookingAhead(viewer);
  const startHeading = viewer.camera.heading;
  const turnHere = Cesium.Math.negativePiToPi(to.heading - startHeading);
  const turn = Cesium.Math.negativePiToPi(to.heading - from.heading);
  const start = performance.now();
  const canvas = viewer.canvas;
  let raf = 0;
  const stop = () => {
    cancelAnimationFrame(raf);
    canvas.removeEventListener('pointerdown', stop);
    canvas.removeEventListener('wheel', stop);
    if (stopMove === stop) stopMove = null;
  };
  const step = () => {
    if (viewer.isDestroyed()) return stop();
    const t = Math.min(1, (performance.now() - start) / (seconds * 1000));
    const k = t * t * (3 - 2 * t);
    if (onlyTurn) setHeading(viewer, startHeading + turnHere * k);
    else setOrbitView(viewer, {
      point: to.point,
      range: from.range * Math.pow(to.range / from.range, k), // even zoom speed at every scale
      heading: from.heading + turn * k,
      pitch: from.pitch + (to.pitch - from.pitch) * k
    });
    if (t < 1) raf = requestAnimationFrame(step);
    else stop();
  };
  canvas.addEventListener('pointerdown', stop);
  canvas.addEventListener('wheel', stop, { passive: true });
  stopMove = stop;
  step();
}

/** Flies across the globe to a view of somewhere else. */
export function flyToOrbitView(viewer, to, seconds) {
  stopMove?.();
  const dist = Cesium.Cartesian3.distance(viewer.camera.positionWC, to.point);
  viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(to.point, 0), {
    offset: new Cesium.HeadingPitchRange(to.heading, to.pitch, clampViewRange(to.range)),
    // Unhurried, so the map can load ahead of you: about 5 s across a city, 8 s across the world.
    duration: seconds ?? Cesium.Math.clamp(2.5 + Math.log10(Math.max(dist, 100) / 100) * 1.15, 2.5, 8),
    easingFunction: Cesium.EasingFunction.SINUSOIDAL_IN_OUT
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

  setOrbitView(viewer, { point: center.point, range: newRange, ...anglesAt(cam, center.point) });
  return true;
}
