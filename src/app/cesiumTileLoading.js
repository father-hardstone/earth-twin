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

const CHECK_PIXELS = [[0, 0], [200, 20], [20, 200], [80, 110], [160, 130], [255, 255]];

/**
 * Same job as Cesium's DiscardMissingTileImagePolicy, much lighter: that one copies every pixel of every tile on the
 * main thread (over a second of work per eight seconds of moving near the ground), and is asked more than once per
 * tile. The placeholder is always the same file, so a tile whose file has another size is a real picture (no pixels
 * read at all); only same-sized ones have their six test pixels compared. Each tile's answer is remembered.
 */
export function createEsriNoDataPolicy() {
  const probe = new OffscreenCanvas(CHECK_PIXELS.length, 1).getContext('2d', { willReadFrequently: true });
  const sample = (image) => {
    probe.clearRect(0, 0, CHECK_PIXELS.length, 1);
    CHECK_PIXELS.forEach(([x, y], i) => probe.drawImage(image, x, y, 1, 1, i, 0, 1, 1));
    return probe.getImageData(0, 0, CHECK_PIXELS.length, 1).data;
  };
  const answers = new WeakMap();
  let missing = null; // { bitmap: flipped, image: upright } placeholder pixels
  let missingBytes = -1;
  let ready = false;
  fetch(ESRI_NO_DATA_TILE)
    .then((res) => res.blob())
    .then(async (blob) => {
      missingBytes = blob.size;
      const flipped = await createImageBitmap(blob, { imageOrientation: 'flipY' });
      const upright = await createImageBitmap(blob);
      missing = { bitmap: sample(flipped), image: sample(upright) };
    })
    .catch(() => {})
    .finally(() => {
      ready = true;
    });
  return {
    isReady: () => ready,
    shouldDiscardImage(image) {
      if (!missing || !image || image.width !== 256 || image.height !== 256) return false;
      if (answers.has(image)) return answers.get(image);
      if (image.blob && missingBytes > 0 && image.blob.size !== missingBytes) {
        answers.set(image, false);
        return false;
      }
      // Cesium's bitmaps are stored upside down; other images are not.
      const ref = typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap ? missing.bitmap : missing.image;
      const px = sample(image);
      let same = true;
      for (let i = 0; i < px.length && same; i++) same = Math.abs(px[i] - ref[i]) <= 2;
      answers.set(image, same);
      return same;
    },
    /** For pictures made from a tile already checked (the recoloured ones): nothing to look at. */
    remember(image, discard) {
      if (image && typeof image === 'object') answers.set(image, discard);
    }
  };
}

const SSE_STILL = 1.6; // crisp when the camera rests
const SSE_MOVING = 2.2; // a little coarser while flying; more than this and tiles visibly swap on every move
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
  let stillSince = performance.now();
  globe.maximumScreenSpaceError = SSE_STILL;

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

    // At rest nothing changes at all: any change of detail swaps tiles, and a still picture must stay still. (The
    // frame time wobbles around its target, and following it made the ground flicker between two sets of tiles.)
    if (speedRel > 0.002) stillSince = now;
    if (now - stillSince > 400) return;

    // Move speed -> 0..1 (a fifth of a height per second is "moving", 1.5 is "flying").
    const move = Cesium.Math.clamp((speedRel - 0.6) / 1.9, 0, 1);
    // Load: a few frames over budget raises the bias, headroom lowers it (slowly, to avoid flicker).
    if (frameMs > TARGET_FRAME_MS * 1.25) slowBias = Math.min(1, slowBias + 0.01);
    else if (frameMs < TARGET_FRAME_MS * 1.05) slowBias = Math.max(0, slowBias - 0.004);

    const target = Cesium.Math.lerp(SSE_STILL, SSE_MOVING, move) + slowBias * (SSE_SLOW_GPU_MAX - SSE_MOVING);
    // Coarsen quickly, refine slowly: the picture should not shimmer.
    sse += (target - sse) * (target > sse ? 0.03 : 0.025); // both ways slowly: tiles change a few at a time
    // In steps, so a setting hovering around one value does not keep swapping the same tiles back and forth.
    const stepped = Math.round(sse / 0.2) * 0.2;
    if (Math.abs(globe.maximumScreenSpaceError - stepped) > 0.19) globe.maximumScreenSpaceError = stepped;
  });

  return {
    destroy() {
      try {
        remove();
      } catch (e) {}
    }
  };
}
