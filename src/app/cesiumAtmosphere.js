import * as Cesium from 'cesium';

export function configureAtmosphere(viewer, settings) {
  const { 
    thicknessScale = 1.4, 
    rayleigh = new Cesium.Cartesian3(4.5e-6, 11.5e-6, 28.0e-6),
    mie = new Cesium.Cartesian3(25e-6, 25e-6, 25e-6),
    anisotropy = 0.92
  } = settings;

  const scene = viewer.scene;
  
  // Sky Atmosphere (Space view)
  scene.skyAtmosphere.show = true;
  scene.skyAtmosphere.atmosphereRayleighScaleHeight = 12000.0 * thicknessScale;
  scene.skyAtmosphere.atmosphereMieScaleHeight = 4500.0 * thicknessScale;
  scene.skyAtmosphere.atmosphereRayleighCoefficient = rayleigh;
  scene.skyAtmosphere.atmosphereMieCoefficient = mie;
  scene.skyAtmosphere.atmosphereMieAnisotropy = anisotropy;

  // Ground Atmosphere (Surface view)
  scene.globe.showGroundAtmosphere = true;
  scene.globe.atmosphereRayleighScaleHeight = 15000.0 * thicknessScale;
  scene.globe.atmosphereMieScaleHeight = 5000.0 * thicknessScale;
  scene.globe.atmosphereRayleighCoefficient = rayleigh;
  scene.globe.atmosphereMieCoefficient = mie;
  scene.globe.atmosphereMieAnisotropy = anisotropy;

  // Fog & Haze
  scene.fog.enabled = true;
  scene.fog.density = 2.0e-4;
  scene.fog.screenSpaceErrorFactor = 2.0;
}

export function updateSkyboxFade(viewer, state) {
  const { 
    skyboxFade, 
    skyboxFadeBoxes, 
    skyboxFadeIndex, 
    SKYBOX_FADE_LEVELS 
  } = state;

  if (!skyboxFadeBoxes) return skyboxFadeIndex;

  const index = Math.max(0, Math.min(SKYBOX_FADE_LEVELS, Math.round(skyboxFade * SKYBOX_FADE_LEVELS)));
  if (index === skyboxFadeIndex) return index;

  const targetSkyBox = skyboxFadeBoxes[index];
  if (targetSkyBox) {
    viewer.scene.skyBox = targetSkyBox;
  }
  return index;
}

// The thick, hazy atmosphere that looks good from orbit turns the whole sky orange when you stand
// inside it (the long path scatters the blue away), and its strong forward-scatter haze makes a
// hard-edged yellow blob with a green fringe around the Sun. Blend to a thinner, clearer, less
// saturated atmosphere as the camera comes down: orbit tuning above SURFACE_BLEND_TOP_M, surface
// tuning below SURFACE_BLEND_BOTTOM_M.
const SURFACE = {
  thicknessScale: 0.9,
  mieFactor: 0.4, // haze strength relative to the orbit setting
  anisotropy: 0.72, // wider, softer aureole than the orbit setting
  saturationShift: 0.12 // some saturation keeps the sunset sky deep blue instead of grey
};
const SURFACE_BLEND_BOTTOM_M = 25_000;
const SURFACE_BLEND_TOP_M = 1_500_000;

/**
 * @param {Cesium.Viewer} viewer
 * @param {{thicknessScale:number, mie:Cesium.Cartesian3, anisotropy:number, saturationShift:number}} orbit
 */
export function createAltitudeAtmosphere(viewer, orbit) {
  const scene = viewer.scene;
  let lastW = NaN;
  const mie = new Cesium.Cartesian3();

  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const lerp = (a, b, t) => a + (b - a) * t;

  return scene.preRender.addEventListener(() => {
    const h = scene.camera.positionCartographic?.height;
    if (!Number.isFinite(h)) return;
    const w = smooth(SURFACE_BLEND_BOTTOM_M, SURFACE_BLEND_TOP_M, h); // 0 = surface, 1 = orbit
    if (Math.abs(w - lastW) < 0.004) return;
    lastW = w;

    const k = lerp(SURFACE.thicknessScale, orbit.thicknessScale, w);
    const mieF = lerp(SURFACE.mieFactor, 1, w);
    const aniso = lerp(SURFACE.anisotropy, orbit.anisotropy, w);
    Cesium.Cartesian3.multiplyByScalar(orbit.mie, mieF, mie);

    const sky = scene.skyAtmosphere;
    sky.atmosphereRayleighScaleHeight = 12000.0 * k;
    sky.atmosphereMieScaleHeight = 4500.0 * k;
    sky.atmosphereMieCoefficient = mie;
    sky.atmosphereMieAnisotropy = aniso;
    sky.saturationShift = lerp(SURFACE.saturationShift, orbit.saturationShift, w);

    const globe = scene.globe;
    globe.atmosphereRayleighScaleHeight = 15000.0 * k;
    globe.atmosphereMieScaleHeight = 5000.0 * k;
    globe.atmosphereMieCoefficient = mie;
    globe.atmosphereMieAnisotropy = aniso;
  });
}
