import * as Cesium from 'cesium';
import { 
  clamp, 
  deg, 
  rad, 
  createEmitter,
  cameraCenterLngLat,
  MIN_VIEW_RANGE_M,
  MAX_VIEW_RANGE_M
} from './cesiumUtils.js';
import { addSunCameraLensEffect } from './sunPostProcess.js';
import { addPhysicalSun } from './sunPhysical.js';
import { addScatteringAtmosphere } from './scatteringAtmosphere.js';
import { showEarthWithMoon } from './cesiumMoonView.js';
import { createMoonMarker } from './moonMarker.js';
import { loadTerrain, updateTerrainExaggeration } from './cesiumAssets.js';
import { createHybridBuildings } from './buildingsHybrid.js';
import { configureAtmosphere, createAltitudeAtmosphere } from './cesiumAtmosphere.js';
import { configureInteraction, syncCameraToState } from './cesiumInteraction.js';
import { createSteering } from './steering.js';
import { createSurfaceControls } from './cesiumSurfaceControls.js';
import { landOnSurface, flyToSunEvent } from './cesiumSurfaceNav.js';
import { createEsriNoDataPolicy, createAdaptiveTileDetail } from './cesiumTileLoading.js';
import { createSkyBox } from './cesiumSkybox.js';
import { createMoonBody, MOON_RADIUS_M } from './moonBody.js';
import { createSunBody } from './sunBody.js';
import { createAnchors } from './anchor.js';
import { addAtmosphereRim } from './atmosphereRim.js';
import { createMapAdapter } from './cesiumAdapter.js';
import { configureCesiumCartography } from './cesiumCartography.js';
import { ESRI_DARK_TILES, ESRI_WORLD_IMAGERY_TILES } from '../config/endpoints.js';
import { createCapture } from './capture.js';
import { createTreeLayer } from './trees.js';
import { createAuroraLayer } from './auroraLayer.js';
import { matchImageryColour } from './imageryColorMatch.js';
import { addTerrainFade } from './terrainFade.js';
import { createRenderPacing } from './renderPacing.js';
import { addPolarCaps } from './polarCaps.js';
import { addOceanSurface } from './oceanSurface.js';
import { addLakes } from './lakes.js';
import { createInstruments } from './instruments.js';
import { createLandmarks } from './landmarks.js';

// Import skybox images to let Vite handle the paths/loading
import skyPX from '../assets/images/skybox_1/web/px.webp';
import skyNX from '../assets/images/skybox_1/web/nx.webp';
import skyPY from '../assets/images/skybox_1/web/py.webp';
import skyNY from '../assets/images/skybox_1/web/ny.webp';
import skyPZ from '../assets/images/skybox_1/web/pz.webp';
import skyNZ from '../assets/images/skybox_1/web/nz.webp';

import starmap4 from '../assets/images/starmap_4.png';
import viewSettings from '../config/viewSettings.json';

const SKYBOX_DARKNESS_BRIGHTNESS = Number.isFinite(viewSettings?.skyDarknessBrightness)
  ? Math.max(0, Math.min(1, viewSettings.skyDarknessBrightness))
  : 0.1;
const ATMOSPHERE_BRIGHTNESS_SHIFT = Number.isFinite(viewSettings?.atmosphereBrightnessShift)
  ? viewSettings.atmosphereBrightnessShift
  : -0.15;
const ATMOSPHERE_SATURATION_SHIFT = Number.isFinite(viewSettings?.atmosphereSaturationShift)
  ? viewSettings.atmosphereSaturationShift
  : -0.05;
const ATMOSPHERE_HUE_SHIFT = Number.isFinite(viewSettings?.atmosphereHueShift)
  ? viewSettings.atmosphereHueShift
  : 0.0;
const ATMOSPHERE_THICKNESS_SCALE = Number.isFinite(viewSettings?.atmosphereThicknessScale)
  ? Math.max(0.2, viewSettings.atmosphereThicknessScale)
  : 1.4;
const SKYBOX_FADE_OUT_SPEED = 2.4;
const SKYBOX_FADE_IN_SPEED = 1.35;
const SKYBOX_BRIGHT_HOLD_MS = 120;
const SKYBOX_SOURCES_NORMAL = {
  positiveX: skyNX, // x- is right
  negativeX: skyPX, // x+ is left
  positiveY: skyPY, // y+ is up
  negativeY: skyNY, // y- is bottom
  positiveZ: skyPZ, // z+ is front
  negativeZ: skyNZ  // z- is back
};


/** Esri satellite pictures, with the close-up photos colour-matched to the wider ones. */
function satelliteImagery() {
  const noData = createEsriNoDataPolicy();
  const provider = new Cesium.UrlTemplateImageryProvider({
    url: ESRI_WORLD_IMAGERY_TILES[0],
    maximumLevel: 19,
    tileDiscardPolicy: noData,
    credit: new Cesium.Credit('Imagery © Esri, Maxar, Earthstar Geographics')
  });
  return matchImageryColour(provider, ESRI_WORLD_IMAGERY_TILES[0], noData);
}

export async function initCesiumGlobe(ctx, containerEl, initialView) {
  if (!containerEl) throw new Error('Missing Cesium container element');

  containerEl.innerHTML = '';

  const viewer = new Cesium.Viewer(containerEl, {
    animation: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    navigationHelpButton: false,
    sceneModePicker: false,
    selectionIndicator: false,
    timeline: false,
    vrButton: false,
    // Nothing here needs sorted see-through layers, and its float buffers cost ~85 MB of graphics memory.
    orderIndependentTranslucency: false,
    // Explicit base imagery: the default (Cesium ion / Bing) needs a valid ion token,
    // and without one the base layer never becomes ready so the globe never draws.
    // Esri is Web Mercator: it ends near 85 degrees. Clip it there; the polar-cap layers (below) take over.
    baseLayer: new Cesium.ImageryLayer(satelliteImagery(), {
      rectangle: Cesium.Rectangle.fromDegrees(-180, -84.9, 180, 84.9)
    }),
    globe: new Cesium.Globe(Cesium.Ellipsoid.WGS84)
  });

  // Polar caps (Esri has no imagery past ~85 degrees): NASA VIIRS, faded in under Esri's edge.
  addPolarCaps(viewer);
  const ocean = addOceanSurface(viewer);
  viewer.earthTwinWantsTerrain = () => !!ctx.state.terrainEnabled; // (lakes wait for the real terrain)
  const lakes = addLakes(viewer); // inland water: the terrain's water mask has only the oceans
  ctx.setOceanEnabled = (on) => {
    ocean.setEnabled(!!on);
    lakes.setEnabled(!!on);
  };
  ctx.setOceanEnabled(ctx.state.waterMaskEnabled);

  // Use a resilient render loop: Cesium's default loop stops permanently on a single render error.
  // We want to survive transient 0x0 canvas frames (which can happen during layout/fullscreen changes).
  viewer.useDefaultRenderLoop = false;

  // Performance & Quality Optimization Pipeline
  // Tile detail is driven by createAdaptiveTileDetail (below): crisp at rest, coarser while moving.
  viewer.scene.globe.maximumScreenSpaceError = 2.0;
  viewer.scene.globe.preloadAncestors = true; // Surface textures load first
  viewer.scene.globe.tileCacheSize = 512; // Fewer tiles than this and ones just seen are dropped and popped back in
  viewer.scene.globe.depthTestAgainstTerrain = true;

  // Interaction & Controls Setup
  const steering = createSteering();
  ctx.steering = steering;
  const cleanupInteraction = configureInteraction(viewer, steering);
  const surfaceControls = createSurfaceControls(viewer, {
    steering,
    onModeChange: (surface) => {
      const status = ctx.elements?.status;
      if (!status) return;
      status.textContent = surface
        ? 'Surface mode: W/A/S/D move, Q/E down/up, Shift fast, drag to look'
        : 'Orbit mode';
      window.setTimeout(() => {
        if (status.textContent.startsWith('Surface mode') || status.textContent === 'Orbit mode') {
          status.textContent = 'Ready';
        }
      }, 4000);
    }
  });
  const belowLabels = viewer.imageryLayers.length;
  const cartography = configureCesiumCartography(viewer);
  // Dark Matter view: a plain dark map over the satellite picture (under the labels). Made on first use.
  let darkLayer = null;
  ctx.setDarkMapVisible = (visible) => {
    if (visible && !darkLayer) {
      darkLayer = viewer.imageryLayers.addImageryProvider(
        new Cesium.UrlTemplateImageryProvider({
          url: ESRI_DARK_TILES,
          maximumLevel: 16,
          credit: new Cesium.Credit('Dark map © Esri')
        }),
        belowLabels
      );
    }
    if (darkLayer) darkLayer.show = !!visible;
  };
  // Expose a hook for shared UI logic (scene.js) to toggle cartography.
  ctx.setCartographyVisible = cartography?.setVisible;

  let buildingsLayer = null;
  let terrainInUse = '';
  const refreshTerrain = async () => {
    // 1. Terrain & Water Mask. Only when it changed: a new provider throws away every loaded tile.
    const wanted = `${ctx.state.terrainEnabled}`;
    if (wanted !== terrainInUse) {
      terrainInUse = wanted;
      if (ctx.state.terrainEnabled) await loadTerrain(viewer);
      else viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
    }

    // 2. Hybrid 3D buildings (Google mesh + OSM footprint fallback)
    if (!buildingsLayer) {
      buildingsLayer = await createHybridBuildings(viewer, ctx);
      ctx.buildingsLayer = buildingsLayer;
    }
    buildingsLayer?.setVisible(ctx.state.buildingsEnabled);
    
    updateTerrainExaggeration(viewer, ctx.state.terrainExaggeration || 1.15);
  };

  // Initial load
  refreshTerrain();

  // UHD Visuals (Tuned for Skybox clarity and maximum sharpness)
  // Drawn at 1440 px height (supersampled when the window is smaller) and downsampled by the browser; comes down
  // towards 1080 by itself when the graphics card cannot keep up. Also halves the frame rate while idle.
  const pacing = createRenderPacing(viewer, { maxHeight: 1440, minHeight: 1080 });
  viewer.scene.msaaSamples = 1; // Disabled per user request
  viewer.scene.postProcessStages.fxaa.enabled = false; // Disabled per user request
  const adaptiveTiles = createAdaptiveTileDetail(viewer, () => pacing.idle, () => pacing.held);

  ctx.capture = createCapture(viewer, pacing);
  ctx.trees = createTreeLayer(viewer, { enabled: ctx.state.treesEnabled });
  ctx.instruments = createInstruments(ctx, viewer); // compass, flight panel, orbit locator: one at a time
  ctx.landmarks = createLandmarks(viewer, { enabled: ctx.state.buildingsEnabled }); // towers, statues, the pyramids

  // Lighting & Sun
  viewer.clock.currentTime = Cesium.JulianDate.now();
  viewer.clock.multiplier = 1;
  viewer.clock.shouldAnimate = true;
  viewer.scene.globe.enableLighting = true;
  
  viewer.scene.sun.show = true;
  viewer.scene.sunBloom = false;
  viewer.scene.sun.glowFactor = 0;

  // Add a depth-writing occluder slightly above the globe so the native
  // atmosphere rim can occlude the Moon and other scene geometry.
  addAtmosphereRim(viewer, { offset: 0.002 });

  // Disable Cesium's built-in moon; we render a custom scaled primitive instead.
  // Removed, not just hidden: something switched it back on, and with the logarithmic depth buffer it draws nothing yet
  // writes depth over a wide patch of sky. The air then took that sky for ground: stars in a daytime sky, the sunrise
  // glow gone, depending on how far you tilted the view.
  if (viewer.scene.moon) {
    viewer.scene.moon = viewer.scene.moon.destroy();
  }
  // The Moon and the Sun as bodies at their real places, and the camera anchored to one of them or to the Earth.
  const moon = createMoonBody(viewer);
  const sun = createSunBody(viewer);
  const anchors = createAnchors(viewer, { moon, sun });
  ctx.anchors = anchors;
  ctx.locateMoon = () => anchors.go('moon');
  ctx.flyToSun = () => anchors.go('sun');
  ctx.flyToEarth = () => anchors.go('earth');
  ctx.faceEarth = () => anchors.findEarth();
  ctx.showEarthFromMoon = () => anchors.earthrise();
  ctx.showEarthMoon = () => showEarthWithMoon(ctx, viewer, moon.primitive);
  ctx.landOnSurface = () => landOnSurface(viewer);
  ctx.flyToSunEvent = () => flyToSunEvent(viewer);
  const moonMarker = createMoonMarker(
    viewer,
    containerEl,
    moon.primitive,
    MOON_RADIUS_M * 1.55
  );
  ctx.toggleMoonMarker = () => moonMarker.toggle();
  // Natural Palette: Improved horizon fade to remove "plastic" feel
  configureAtmosphere(viewer, {
    thicknessScale: ATMOSPHERE_THICKNESS_SCALE,
    rayleigh: new Cesium.Cartesian3(4.5e-6, 11.5e-6, 28.0e-6),
    mie: new Cesium.Cartesian3(25e-6, 25e-6, 25e-6),
    anisotropy: 0.85 // Reduced anisotropy for a more natural horizon glow
  });
  
  createAltitudeAtmosphere(viewer, {
    thicknessScale: ATMOSPHERE_THICKNESS_SCALE,
    mie: new Cesium.Cartesian3(25e-6, 25e-6, 25e-6),
    anisotropy: 0.85,
    saturationShift: ATMOSPHERE_SATURATION_SHIFT
  });
  viewer.scene.skyAtmosphere.brightnessShift = ATMOSPHERE_BRIGHTNESS_SHIFT;
  viewer.scene.skyAtmosphere.saturationShift = ATMOSPHERE_SATURATION_SHIFT;
  viewer.scene.skyAtmosphere.hueShift = ATMOSPHERE_HUE_SHIFT;
  viewer.scene.globe.terrainExaggeration = ctx.state.terrainExaggeration || 1.15;
  viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#0d1626'); // Deep oceanic base


  // --- High-Resolution Cube Map Starfield (skybox_1) ---
  viewer.scene.skyBox = createSkyBox(SKYBOX_SOURCES_NORMAL);
  viewer.scene.skyBox.show = true;

  // Star brightness is a single number the atmosphere stage multiplies the sky by (0.1 = washed out, 1 = full).
  let scattering = null;
  let skyboxFade = 1.0;
  let skyboxFadeTarget = 1.0;
  let raysVisible = false;
  let lastRaysVisibleAt = 0;
  const applySkyboxState = () => {
    scattering?.setStarBrightness(SKYBOX_DARKNESS_BRIGHTNESS + (1 - SKYBOX_DARKNESS_BRIGHTNESS) * skyboxFade);
  };

  // --- Alternative: High-Resolution Equirectangular Starfield (starmap_4) ---
  /*
  viewer.scene.skyBox.show = false;
  const starfieldPrimitive = new Cesium.Primitive({
    // ... (rest of the code)
  });
  */

  // Add Sun Camera Lens Effect
  const lensTime0 = performance.now() / 1000;
  try {
    const onSunVisible = (visible) => {
      raysVisible = !!visible;
      if (raysVisible) {
        lastRaysVisibleAt = performance.now();
        moon.primitive.show = true;
      }
    };
    // Our own sun-aware scattering atmosphere (must run before the sun stage so the Sun's glare
    // is drawn on top of the sky).
    addTerrainFade(viewer); // first: it works on the bare ground, under the air and clouds
    scattering = addScatteringAtmosphere(viewer, { clouds: !!ctx.state.cloudsEnabled });
    // Aurora is light added over that sky, before the Sun's glare.
    const aurora = createAuroraLayer(viewer, { enabled: ctx.state.auroraEnabled });
    ctx.aurora = aurora;
    ctx.flyToAurora = () => {
      ctx.state.auroraEnabled = true;
      aurora.setVisible(true);
      ctx.syncUiToState?.();
      return aurora.flyToNearest();
    };
    // Clouds live inside this stage; the Clouds switch just fades them in and out.
    ctx.setAtmosphereVisible = (on) => {
      if (scattering.isEnabled() === !!on) return;
      scattering.setEnabled(on);
      // Off means no air at all, not Cesium's own atmosphere instead.
      viewer.scene.skyAtmosphere.show = false;
      viewer.scene.globe.showGroundAtmosphere = false;
      viewer.scene.fog.enabled = false;
    };
    viewer._cloudLayers = { setVisible: (on) => scattering.setClouds(on) };
    // 'both' (default): refracted, glaring physical sun + a camera lens layer (spikes, ghosts).
    // 'physical': eye view only. 'lens': the legacy lens-flare-only look.
    const sunMode = viewSettings?.sunMode;
    if (sunMode === 'lens') {
      addSunCameraLensEffect(viewer, lensTime0, onSunVisible);
    } else {
      const lensStrength = sunMode === 'physical' ? 0 : (viewSettings?.sunLensStrength ?? 1.0);
      addPhysicalSun(viewer, onSunVisible, { lensStrength, paintedSky: false });
    }
  } catch (e) {
    console.warn('Could not add sun camera lens stage:', e);
  }

  // Camera constraints — stop before clipping through the globe surface.
  try {
    const cameraController = viewer.scene.screenSpaceCameraController;
    cameraController.enableCollisionDetection = true;
    cameraController.minimumZoomDistance = MIN_VIEW_RANGE_M;
    cameraController.maximumZoomDistance = MAX_VIEW_RANGE_M;

    // Wheel zoom handled in configureInteraction (consistent range-based zoom).
    cameraController.tiltEventTypes = [];
    cameraController.lookEventTypes = [];
    cameraController.zoomEventTypes = [];
    cameraController.enableZoom = false;

    // Leave axis unconstrained to allow infinite tumbling (custom trackball rotation).
    cameraController.constrainedAxis = undefined;
  } catch (e) {}

  // Apply initial FOV from state
  if (ctx.state && ctx.state.fov) {
    viewer.camera.frustum.fov = (ctx.state.fov * Math.PI) / 180;
  }

  const emitter = createEmitter();
  let destroyed = false;
  let lastCenter = null;
  let lastZoom = null;
  let lastHeading = null;
  let lastPitch = null;
  let moveEndTimer = 0;

  const fireMoveEndSoon = () => {
    window.clearTimeout(moveEndTimer);
    moveEndTimer = window.setTimeout(() => {
      emitter.emit('moveend');
    }, 110);
  };

  const mapAdapter = createMapAdapter(viewer, containerEl, emitter, fireMoveEndSoon);

  // Interaction Sync
  mapAdapter.on('cesium-refresh-terrain', () => {
    refreshTerrain();
  });

  // FPS Monitor and Render Loop
  let lastFpsUpdate = 0;
  let frameCount = 0;
  const postRenderUnsub = viewer.scene.postRender.addEventListener(() => {
    if (destroyed) return;

    // FPS Counter
    frameCount++;
    const now = performance.now();
    if (now - lastFpsUpdate > 1000) {
      const fps = Math.round((frameCount * 1000) / (now - lastFpsUpdate));
      if (ctx.elements.fpsMonitor) {
        // Resting on purpose (nothing moves, so frames are drawn on demand): say so, not "1 FPS" in red.
        ctx.elements.fpsMonitor.textContent = pacing.idle ? 'Idle' : `${fps} FPS`;
        // Color coding for visual feedback
        if (pacing.idle) ctx.elements.fpsMonitor.style.color = 'rgba(200, 210, 230, 0.5)'; // resting on purpose
        else if (fps >= 55) ctx.elements.fpsMonitor.style.color = 'rgba(100, 255, 100, 0.5)';
        else if (fps >= 30) ctx.elements.fpsMonitor.style.color = 'rgba(255, 255, 100, 0.5)';
        else ctx.elements.fpsMonitor.style.color = 'rgba(255, 100, 100, 0.5)';
      }
      frameCount = 0;
      lastFpsUpdate = now;
    }

    emitter.emit('render');

    // Keep cartography detail level in sync with camera height.
    try {
      cartography?.update?.();
    } catch (e) {}

    // 3D compass: follow camera yaw/pitch/roll (visualized as a vintage compass).
    try {
      const model = ctx.elements?.compass3dModel;
      if (model) {
        // Heading: rotate compass opposite to camera so "N" indicates world-north direction on screen.
        const yaw = -viewer.camera.heading;
        // Pitch/Roll: tilt with the camera for a responsive 3D feel.
        const pitch = viewer.camera.pitch;
        const roll = viewer.camera.roll;

        model.style.setProperty('--compass-yaw', `${yaw}rad`);
        model.style.setProperty('--compass-pitch', `${pitch}rad`);
        model.style.setProperty('--compass-roll', `${roll}rad`);
      }
    } catch (e) {}

    try {
      ctx.instruments?.update();
    } catch (e) {}

    // Stars are washed out by a daylit sky: hide the starfield when looking through daylit air.
    let daylitSky = false;
    try {
      const camPos = viewer.camera.positionWC;
      const r = Cesium.Cartesian3.magnitude(camPos);
      const sunPos = viewer.scene.context.uniformState.sunPositionWC;
      if (r > 1 && Cesium.Cartesian3.magnitude(sunPos) > 1) {
        const density = Math.exp(-Math.max(0, r - 6371000) / 8500);
        const sunElev = Cesium.Cartesian3.dot(
          Cesium.Cartesian3.divideByScalar(camPos, r, new Cesium.Cartesian3()),
          Cesium.Cartesian3.normalize(sunPos, new Cesium.Cartesian3())
        );
        daylitSky = density * Cesium.Math.clamp(sunElev * 3 + 0.5, 0, 1) > 0.35;
      }
    } catch (e) {}
    const keepDark = raysVisible || daylitSky || (now - lastRaysVisibleAt) < SKYBOX_BRIGHT_HOLD_MS;
    skyboxFadeTarget = keepDark ? 0.0 : 1.0;
    const fadeSpeed = skyboxFadeTarget < skyboxFade ? SKYBOX_FADE_OUT_SPEED : SKYBOX_FADE_IN_SPEED;
    const step = Math.max(0.01, fadeSpeed / 60);
    if (skyboxFade < skyboxFadeTarget) {
      skyboxFade = Math.min(skyboxFadeTarget, skyboxFade + step);
      applySkyboxState();
    } else if (skyboxFade > skyboxFadeTarget) {
      skyboxFade = Math.max(skyboxFadeTarget, skyboxFade - step);
      applySkyboxState();
    }

    // Synchronize camera state with UI (Pitch, Zoom, etc.)
    syncCameraToState(viewer, ctx.state, emitter);

    // Fire moveend events for secondary logic
    const c = cameraCenterLngLat(viewer.scene);
    if (c && (!lastCenter || Math.abs(lastCenter.lng - c.lng) > 1e-6 || Math.abs(lastCenter.lat - c.lat) > 1e-6)) {
      lastCenter = c;
      fireMoveEndSoon();
    }
  });

  // Custom render loop (see note above).
  let renderRaf = 0;
  let lastRenderErrorAt = 0;
  // Only when the map's box really changes size: asking for it every frame made the browser lay the whole page out
  // again each time (the HUD changes a little every frame), a steady cost of processor time doing nothing.
  let needsResize = true;
  const sizeWatch = new ResizeObserver(() => {
    needsResize = true;
  });
  sizeWatch.observe(viewer.container);
  // Cesium's Viewer also measures itself after every frame's update: the same cost, so it is left to the watcher above.
  viewer.scene.postUpdate.removeEventListener(Cesium.Viewer.prototype.resize, viewer);
  const renderLoop = () => {
    if (destroyed) return;
    renderRaf = window.requestAnimationFrame(renderLoop);
    if (!pacing.shouldDraw(performance.now())) return;
    try {
      if (needsResize) {
        needsResize = false;
        viewer.resize();
      }
      pacing.beginDraw();
      try {
        viewer.render();
      } finally {
        pacing.endDraw();
      }
    } catch (e) {
      const msg = String(e?.message || e || '');
      const isZeroSize =
        msg.includes('Expected width to be greater than 0') ||
        msg.includes('Expected height to be greater than 0') ||
        msg.includes('actual value was 0');
      const isRecoverable =
        isZeroSize ||
        msg.includes('offsetInVertices') ||
        msg.includes('vertex array size') ||
        msg.includes('normalized result is not a number');
      // Ignore transient layout / CloudCollection buffer errors; keep loop running.
      if (!isRecoverable) {
        const now = performance.now();
        if (now - lastRenderErrorAt > 1500) {
          lastRenderErrorAt = now;
          console.warn('Cesium render error (continuing):', e);
        }
      }
    }
  };
  renderRaf = window.requestAnimationFrame(renderLoop);

  const clickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  clickHandler.setInputAction((movement) => {
    const cartesian = viewer.scene.camera.pickEllipsoid(movement.position, Cesium.Ellipsoid.WGS84);
    if (!cartesian) return;
    const carto = Cesium.Cartographic.fromCartesian(cartesian, Cesium.Ellipsoid.WGS84);
    const lngLat = { lng: deg(carto.longitude), lat: deg(carto.latitude) };
    emitter.emit('click', { lngLat, position: movement.position, point: movement.position });
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  // Initial view
  try {
    const v = initialView || {};
    mapAdapter.jumpTo({
      center: [v.lng ?? 0, v.lat ?? 0],
      zoom: v.zoom ?? 0,
      bearing: v.bearing ?? 0,
      pitch: v.pitch ?? 0
    });
  } catch (e) {}

  ctx.viewer = viewer;
  ctx.Cesium = Cesium;
  ctx.map = mapAdapter;
  ctx.maplibregl = null;
  ctx.renderer = 'cesium';

  const destroy = () => {
    destroyed = true;
    try {
      window.clearTimeout(moveEndTimer);
    } catch (e) {}
    try {
      window.cancelAnimationFrame(renderRaf);
    } catch (e) {}
    try {
      cleanupInteraction?.();
    } catch (e) {}
    try {
      surfaceControls.destroy();
      ctx.instruments?.destroy();
      ctx.landmarks?.destroy();
    } catch (e) {}
    try {
      pacing.destroy();
    } catch (e) {}
    try {
      adaptiveTiles.destroy();
    } catch (e) {}
    try {
      cartography?.destroy?.();
    } catch (e) {}
    try {
      moonMarker.destroy();
    } catch (e) {}
    try {
      buildingsLayer?.destroy?.();
    } catch (e) {}
    try {
      clickHandler.destroy();
    } catch (e) {}
    try {
      postRenderUnsub?.();
    } catch (e) {}
    try {
      viewer.destroy();
    } catch (e) {}
    try {
      containerEl.innerHTML = '';
    } catch (e) {}
  };

  return { viewer, map: mapAdapter, destroy };
}
