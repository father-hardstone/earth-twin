import * as Cesium from 'cesium';

// Create a depth-only occluder slightly above the globe to make the native
// sky/ground atmosphere rim occlude scene geometry (Moon, distant models).
export function addAtmosphereRim(viewer, opts = {}) {
  const scene = viewer.scene;
  const ellipsoid = scene.globe.ellipsoid;
  const radii = ellipsoid.radii;

  // Close to the ground the occluder only needs to sit just above the surface
  // (so 3D clouds/buildings at low altitude are not clipped).
  const offset = Number.isFinite(opts.offset) ? opts.offset : 0.002; // 0.2% above surface
  // Cesium's SkyAtmosphere outer shell is 1.025x the ellipsoid. From above that shell the
  // occluder grows to match it, so the Sun/Moon are hidden behind the whole glow, not just
  // behind the solid planet.
  const atmosphereScale = Number.isFinite(opts.atmosphereScale) ? opts.atmosphereScale : 1.002;
  const growAboveMeters = Number.isFinite(opts.growAboveMeters) ? opts.growAboveMeters : 250_000;
  const stacks = opts.stacks || 64;
  const slices = opts.slices || 64;

  // Geometry is built at the true ellipsoid size; the model matrix scales it.
  const rimRadii = new Cesium.Cartesian3(radii.x, radii.y, radii.z);

  const ellipsoidGeometry = new Cesium.EllipsoidGeometry({
    radii: rimRadii,
    stackPartitions: stacks,
    slicePartitions: slices
  });

  const geometryInstance = new Cesium.GeometryInstance({
    geometry: ellipsoidGeometry,
    modelMatrix: Cesium.Matrix4.IDENTITY,
    attributes: {
      color: Cesium.ColorGeometryInstanceAttribute.fromColor(Cesium.Color.WHITE)
    }
  });

  // Render state: write depth but do not write color (depth-only occluder)
  const renderState = Cesium.RenderState.fromCache({
    colorMask: { red: false, green: false, blue: false, alpha: false },
    depthTest: { enabled: true },
    depthMask: true,
    cull: { enabled: true }
  });

  const appearance = new Cesium.PerInstanceColorAppearance({
    flat: true,
    translucent: false,
    renderState
  });

  const occluder = new Cesium.Primitive({
    geometryInstances: geometryInstance,
    appearance,
    asynchronous: false,
    allowPicking: false,
    releaseGeometryInstances: false
  });

  const scaleScratch = new Cesium.Cartesian3();
  let lastScale = 0;
  scene.preRender.addEventListener(() => {
    const height = scene.camera.positionCartographic?.height;
    // Only needed from high up (to hide the Moon/Sun behind the planet's glow). Lower down the globe itself
    // hides what is behind it, and this invisible shell would write depth beyond the true horizon: our
    // atmosphere stage reads depth as ground, so the empty ring between the sea's edge and the shell came out
    // as a dark band (and hid distant mountains) whenever you looked toward the horizon.
    const high = Number.isFinite(height) && height > growAboveMeters;
    occluder.show = high;
    const s = high ? atmosphereScale : 1.0 + offset;
    if (s === lastScale) return;
    lastScale = s;
    Cesium.Matrix4.fromScale(Cesium.Cartesian3.fromElements(s, s, s, scaleScratch), occluder.modelMatrix);
  });

  // Keep a reference so callers can remove it later if needed
  scene.primitives.add(occluder);
  return occluder;
}
