import * as Cesium from 'cesium';

/**
 * One-click navigation helpers for surface mode.
 *  - landOnSurface:  drop to a driving height above the ground, level with the surface, ready for
 *                    W/A/S/D (see cesiumSurfaceControls.js).
 *  - flyToSunEvent:  go to the nearest place on Earth where the Sun is on the horizon right now
 *                    (a sunrise or a sunset), facing the Sun.
 */

const LAND_HEIGHT_ABOVE_GROUND_M = 400; // "decent height": clear of the ground, still feels like being there
const LAND_HEIGHT_OVER_SEA_M = 25;
const SUN_EVENT_HEIGHT_ABOVE_GROUND_M = 900;
const SUN_EVENT_ELEVATION_DEG = 1.2; // Sun just above the horizon
const LAND_PITCH_DEG = -4; // almost parallel to the surface, slightly down so there is ground in view
const SUN_EVENT_PITCH_DEG = 2;

const ellipsoid = Cesium.Ellipsoid.WGS84;

export async function groundHeight(viewer, cartographic) {
  const scene = viewer.scene;
  try {
    const h = scene.globe.getHeight(cartographic);
    if (Number.isFinite(h)) return h;
  } catch (e) {}
  try {
    const result = await Promise.race([
      Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, [Cesium.Cartographic.clone(cartographic)]),
      new Promise((resolve) => setTimeout(() => resolve(null), 1500))
    ]);
    const h = result?.[0]?.height;
    if (Number.isFinite(h)) return h;
  } catch (e) {}
  return 0;
}

function flySeconds(viewer, destination) {
  const dist = Cesium.Cartesian3.distance(viewer.camera.positionWC, destination);
  return Cesium.Math.clamp(1.8 + Math.log10(Math.max(dist, 10) / 100) * 0.9, 1.8, 6);
}

/** @returns {Promise<string>} a short status message */
export async function landOnSurface(viewer) {
  const scene = viewer.scene;
  const camera = viewer.camera;
  const height = camera.positionCartographic?.height;
  if (!Number.isFinite(height)) return 'Camera not ready';

  // Land where you are looking (centre of the view) if that is on the planet, otherwise straight below.
  let target = null;
  if (height > 20_000) {
    const c = new Cesium.Cartesian2(scene.canvas.clientWidth / 2, scene.canvas.clientHeight / 2);
    target = camera.pickEllipsoid(c, ellipsoid);
  }
  const carto = target
    ? Cesium.Cartographic.fromCartesian(target, ellipsoid)
    : Cesium.Cartographic.clone(camera.positionCartographic);
  carto.height = 0;

  const ground = await groundHeight(viewer, carto);
  // Over open sea, come down to wave level (the 3D waves only read from a few tens of metres up). The sea is not at
  // 0 m in Cesium's terrain, so ask the sea itself.
  const seaHeight = viewer.earthTwinOcean?.waterHeightAt(carto);
  const overSea = seaHeight != null || !(ground > 0.5);
  carto.height = (seaHeight ?? Math.max(ground, 0)) + (overSea ? LAND_HEIGHT_OVER_SEA_M : LAND_HEIGHT_ABOVE_GROUND_M);
  const destination = Cesium.Cartographic.toCartesian(carto, ellipsoid);

  camera.flyTo({
    destination,
    orientation: {
      heading: camera.heading,
      pitch: Cesium.Math.toRadians(LAND_PITCH_DEG),
      roll: 0
    },
    duration: flySeconds(viewer, destination),
    easingFunction: Cesium.EasingFunction.QUADRATIC_IN_OUT
  });
  return 'Landing on the surface - W/A/S/D to drive, drag to look';
}

/**
 * Nearest point where the Sun's elevation equals SUN_EVENT_ELEVATION_DEG: on the circle
 * { q : q . sunDir = sin(elev) }, the closest point to the camera's sub-point.
 * Sunrise or sunset depends on whether the Earth's spin carries that point toward the Sun.
 */
export async function flyToSunEvent(viewer) {
  const scene = viewer.scene;
  const camera = viewer.camera;
  const sunWC = scene.context.uniformState.sunPositionWC;
  if (Cesium.Cartesian3.magnitude(sunWC) < 1) return 'Sun position not ready';
  const s = Cesium.Cartesian3.normalize(sunWC, new Cesium.Cartesian3());

  // Sub-camera direction (unit).
  const u = Cesium.Cartesian3.normalize(camera.positionWC, new Cesium.Cartesian3());
  const c = Math.sin(Cesium.Math.toRadians(SUN_EVENT_ELEVATION_DEG));

  // Component of u perpendicular to the Sun direction: the way to the ring is along it.
  const along = Cesium.Cartesian3.multiplyByScalar(s, Cesium.Cartesian3.dot(u, s), new Cesium.Cartesian3());
  let perp = Cesium.Cartesian3.subtract(u, along, new Cesium.Cartesian3());
  if (Cesium.Cartesian3.magnitude(perp) < 1e-6) {
    perp = Cesium.Cartesian3.cross(s, Cesium.Cartesian3.UNIT_Z, perp); // directly under the Sun: any direction works
  }
  Cesium.Cartesian3.normalize(perp, perp);
  const q = Cesium.Cartesian3.add(
    Cesium.Cartesian3.multiplyByScalar(s, c, new Cesium.Cartesian3()),
    Cesium.Cartesian3.multiplyByScalar(perp, Math.sqrt(1 - c * c), new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );

  // Sunrise if the planet's rotation (eastward) carries this point toward the Sun's side.
  const eastward = Cesium.Cartesian3.cross(Cesium.Cartesian3.UNIT_Z, q, new Cesium.Cartesian3());
  const isSunrise = Cesium.Cartesian3.dot(eastward, s) > 0;

  const onSurface = ellipsoid.scaleToGeodeticSurface(
    Cesium.Cartesian3.multiplyByScalar(q, ellipsoid.maximumRadius, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  if (!onSurface) return 'Could not find a sunrise spot';
  const carto = Cesium.Cartographic.fromCartesian(onSurface, ellipsoid);
  const ground = await groundHeight(viewer, carto);
  carto.height = Math.max(ground, 0) + SUN_EVENT_HEIGHT_ABOVE_GROUND_M;
  const destination = Cesium.Cartographic.toCartesian(carto, ellipsoid);

  // Face the Sun: heading is clockwise from north, in the local east-north-up frame.
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(destination, ellipsoid);
  const east = Cesium.Matrix4.getColumn(enu, 0, new Cesium.Cartesian4());
  const north = Cesium.Matrix4.getColumn(enu, 1, new Cesium.Cartesian4());
  const heading = Math.atan2(
    s.x * east.x + s.y * east.y + s.z * east.z,
    s.x * north.x + s.y * north.y + s.z * north.z
  );

  camera.flyTo({
    destination,
    orientation: {
      heading: Cesium.Math.zeroToTwoPi(heading),
      pitch: Cesium.Math.toRadians(SUN_EVENT_PITCH_DEG),
      roll: 0
    },
    duration: flySeconds(viewer, destination),
    easingFunction: Cesium.EasingFunction.QUADRATIC_IN_OUT
  });
  return isSunrise ? 'Flying to the nearest sunrise...' : 'Flying to the nearest sunset...';
}
