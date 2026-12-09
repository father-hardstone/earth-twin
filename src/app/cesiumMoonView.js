import * as Cesium from 'cesium';
import { animateFovTo } from './fov.js';

// How far from the Moon the camera sits, and how lit the Moon should look from there.
const VIEW_DISTANCE_M = 150_000_000; // Moon fills roughly a fifth of the view at 30 deg FOV
const PHASE_ANGLE_RAD = (75 * Math.PI) / 180; // 0 = full, 180 = new; 75 = mostly-lit gibbous
const FLY_SECONDS = 3.2;

const scratch = {
  moonPos: new Cesium.Cartesian3(),
  sunDir: new Cesium.Cartesian3(),
  side: new Cesium.Cartesian3(),
  toCam: new Cesium.Cartesian3(),
  dir: new Cesium.Cartesian3(),
  up: new Cesium.Cartesian3()
};

/**
 * Fly the camera out to the Moon, from a vantage where it is lit (not hidden in the Sun's glare)
 * and clear of both the Sun and the Earth. Seen from near Earth a new Moon sits inside the Sun's
 * glare, so this moves the viewpoint to the side of the Sun-Moon line.
 *
 * Returns false if the Moon's position is not available yet.
 */
export function locateMoon(ctx, viewer, moonPrimitive) {
  const moonPos = Cesium.Matrix4.getTranslation(moonPrimitive.modelMatrix, scratch.moonPos);
  if (![moonPos.x, moonPos.y, moonPos.z].every(Number.isFinite) || Cesium.Cartesian3.magnitude(moonPos) < 1e6) {
    return false;
  }

  const sunWC = viewer.scene.context.uniformState.sunPositionWC;
  const sunDir = Cesium.Cartesian3.normalize(sunWC, scratch.sunDir);
  if (!Number.isFinite(sunDir.x)) return false;

  // 'side' = unit vector perpendicular to the sun direction, in the plane of sun + Earth-Moon line.
  const earthToMoon = Cesium.Cartesian3.normalize(moonPos, new Cesium.Cartesian3());
  const along = Cesium.Cartesian3.multiplyByScalar(sunDir, Cesium.Cartesian3.dot(earthToMoon, sunDir), scratch.side);
  Cesium.Cartesian3.subtract(earthToMoon, along, scratch.side);
  if (Cesium.Cartesian3.magnitude(scratch.side) < 1e-4) {
    Cesium.Cartesian3.cross(sunDir, Cesium.Cartesian3.UNIT_Z, scratch.side);
  }
  Cesium.Cartesian3.normalize(scratch.side, scratch.side);

  // Camera direction from the Moon: phase angle PHASE from the sun direction, leaning away from Earth
  // so the Earth stays well out of frame behind the camera's shoulder.
  const awayFromEarth = Cesium.Cartesian3.negate(scratch.side, new Cesium.Cartesian3());
  const toCam = Cesium.Cartesian3.add(
    Cesium.Cartesian3.multiplyByScalar(sunDir, Math.cos(PHASE_ANGLE_RAD), new Cesium.Cartesian3()),
    Cesium.Cartesian3.multiplyByScalar(awayFromEarth, Math.sin(PHASE_ANGLE_RAD), new Cesium.Cartesian3()),
    scratch.toCam
  );
  Cesium.Cartesian3.normalize(toCam, toCam);

  const destination = Cesium.Cartesian3.add(
    moonPos,
    Cesium.Cartesian3.multiplyByScalar(toCam, VIEW_DISTANCE_M, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  const direction = Cesium.Cartesian3.negate(toCam, scratch.dir);
  const up = Cesium.Cartesian3.subtract(
    Cesium.Cartesian3.UNIT_Z,
    Cesium.Cartesian3.multiplyByScalar(direction, Cesium.Cartesian3.dot(Cesium.Cartesian3.UNIT_Z, direction), new Cesium.Cartesian3()),
    scratch.up
  );
  Cesium.Cartesian3.normalize(up, up);

  try {
    // 30 deg is the slider's narrowest, so the Moon reads large enough.
    animateFovTo(ctx, 30, 1.2);
  } catch (e) {}

  viewer.camera.flyTo({
    destination,
    orientation: { direction: Cesium.Cartesian3.clone(direction), up: Cesium.Cartesian3.clone(up) },
    duration: FLY_SECONDS,
    easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT
  });
  return true;
}

const EARTH_VIEW_DISTANCE_M = 50_000_000; // camera distance from Earth's centre
const EARTH_MOON_SEPARATION_RAD = (24 * Math.PI) / 180; // Earth-to-Moon angle in the frame
const EARTH_MOON_FOV_DEG = 60;

/**
 * Earth stays the subject, with the Moon visible in the sky beside it. The camera stays near
 * Earth (inside the app's normal range) and is aimed between the planet and the Moon, so both
 * are in frame. From here the Moon is the same direction (and phase) an Earth observer would see.
 */
export function showEarthWithMoon(ctx, viewer, moonPrimitive) {
  const moonPos = Cesium.Matrix4.getTranslation(moonPrimitive.modelMatrix, new Cesium.Cartesian3());
  if (![moonPos.x, moonPos.y, moonPos.z].every(Number.isFinite) || Cesium.Cartesian3.magnitude(moonPos) < 1e6) {
    return false;
  }
  const m = Cesium.Cartesian3.normalize(moonPos, new Cesium.Cartesian3());

  // w: perpendicular to the Earth-Moon line and to north, so Earth and Moon sit side by side.
  const w = Cesium.Cartesian3.cross(Cesium.Cartesian3.UNIT_Z, m, new Cesium.Cartesian3());
  if (Cesium.Cartesian3.magnitude(w) < 1e-4) Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_X, w);
  Cesium.Cartesian3.normalize(w, w);

  // nadir = direction from the camera to Earth's centre, at SEPARATION from the Moon direction.
  const th = EARTH_MOON_SEPARATION_RAD;
  const nadir = Cesium.Cartesian3.add(
    Cesium.Cartesian3.multiplyByScalar(m, Math.cos(th), new Cesium.Cartesian3()),
    Cesium.Cartesian3.multiplyByScalar(w, Math.sin(th), new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  const destination = Cesium.Cartesian3.multiplyByScalar(nadir, -EARTH_VIEW_DISTANCE_M, new Cesium.Cartesian3());

  // Look along the bisector of (toward Earth) and (toward Moon) so both are framed.
  const toEarth = nadir;
  const direction = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.add(toEarth, m, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  const up = Cesium.Cartesian3.subtract(
    Cesium.Cartesian3.UNIT_Z,
    Cesium.Cartesian3.multiplyByScalar(direction, Cesium.Cartesian3.dot(Cesium.Cartesian3.UNIT_Z, direction), new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  Cesium.Cartesian3.normalize(up, up);

  try {
    animateFovTo(ctx, EARTH_MOON_FOV_DEG, 1.2);
  } catch (e) {}

  viewer.camera.flyTo({
    destination,
    orientation: { direction, up },
    duration: FLY_SECONDS,
    easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT
  });
  return true;
}
