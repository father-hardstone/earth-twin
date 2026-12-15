import * as Cesium from 'cesium';
import { animateFovTo } from './fov.js';

const FLY_SECONDS = 3.2;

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
