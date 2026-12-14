import * as Cesium from 'cesium';

/**
 * Tile loading: fewer wasted requests, no "Map data not yet available" slabs, detail that follows
 * what the camera is doing.
 */

// Esri answers tile requests where it has no imagery with a normal-looking 256px JPEG that says
// "Map data not yet available". It is byte-identical everywhere (checked at z17-19, different places).
// Cesium would draw it as if it were terrain. This policy recognises it and discards the tile, so
// the layer falls back to the parent tile (blurrier, but it is the real picture).
const ESRI_NO_DATA_TILE = 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/19/262143/262143';

export function createEsriNoDataPolicy() {
  return new Cesium.DiscardMissingTileImagePolicy({
    missingImageUrl: ESRI_NO_DATA_TILE,
    // A real photo tile will not match the placeholder on all of these.
    pixelsToCheck: [
      new Cesium.Cartesian2(0, 0),
      new Cesium.Cartesian2(200, 20),
      new Cesium.Cartesian2(20, 200),
      new Cesium.Cartesian2(80, 110),
      new Cesium.Cartesian2(160, 130),
      new Cesium.Cartesian2(255, 255)
    ],
    disableCheckIfAllPixelsAreTransparent: false
  });
}

const SSE_STILL = 1.6; // crisp when the camera rests
const SSE_MOVING = 3.2; // coarser while flying: fewer, more useful tile requests
const SSE_SLOW_GPU_MAX = 5.0; // when the frame rate drops, trade detail for speed
const TARGET_FRAME_MS = 1000 / 50;

/**
 * Adapts Globe.maximumScreenSpaceError each frame:
 *  - the faster the camera moves (relative to its height), the lower the detail, so the network and
 *    GPU are not spent on tiles you are about to fly past; it refines smoothly once you slow down;
 *  - if frames take too long, detail drops further until the frame rate recovers.
 */
export function createAdaptiveTileDetail(viewer, isIdle = () => false, isHeld = () => false) {
  const scene = viewer.scene;
  const globe = scene.globe;
  const prevPos = new Cesium.Cartesian3();
  let havePrev = false;
  let lastT = performance.now();
  let frameMs = 16;
  let slowBias = 0; // 0..1: how much extra coarseness the GPU/CPU load asks for
  let sse = SSE_STILL;

  const remove = scene.postRender.addEventListener(() => {
    if (isHeld()) return; // a picture is being saved, with its own detail setting
    const now = performance.now();
    const dt = Math.min(250, now - lastT);
    lastT = now;
    if (dt <= 0) return;
    if (!isIdle()) frameMs += (dt - frameMs) * 0.08; // idle frames are slow on purpose

    const pos = scene.camera.positionWC;
    let speedRel = 0; // camera speed in "heights per second"
    if (havePrev) {
      const moved = Cesium.Cartesian3.distance(pos, prevPos);
      const h = Math.max(50, scene.camera.positionCartographic?.height ?? 1e6);
      speedRel = moved / h / (dt / 1000);
    }
    Cesium.Cartesian3.clone(pos, prevPos);
    havePrev = true;

    // Move speed -> 0..1 (a fifth of a height per second is "moving", 1.5 is "flying").
    const move = Cesium.Math.clamp((speedRel - 0.2) / 1.3, 0, 1);
    // Load: a few frames over budget raises the bias, headroom lowers it (slowly, to avoid flicker).
    if (frameMs > TARGET_FRAME_MS * 1.25) slowBias = Math.min(1, slowBias + 0.01);
    else if (frameMs < TARGET_FRAME_MS * 1.05) slowBias = Math.max(0, slowBias - 0.004);

    const target = Cesium.Math.lerp(SSE_STILL, SSE_MOVING, move) + slowBias * (SSE_SLOW_GPU_MAX - SSE_MOVING);
    // Coarsen quickly, refine slowly: the picture should not shimmer.
    sse += (target - sse) * (target > sse ? 0.2 : 0.05);
    if (Math.abs(globe.maximumScreenSpaceError - sse) > 0.05) globe.maximumScreenSpaceError = sse;
  });

  return {
    destroy() {
      try {
        remove();
      } catch (e) {}
    }
  };
}
