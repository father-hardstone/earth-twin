import * as Cesium from 'cesium';

/**
 * Decides when to draw and how many pixels to draw.
 *
 *  - Idle: when nothing is being touched, the camera rests and the tiles are in, the only movement left is drifting
 *    clouds, so every other frame is skipped. Any input brings the full rate back on the next frame.
 *  - Resolution: drawn at maxHeight (finer than most screens, so edges come out smooth). If the graphics card cannot
 *    keep up, the resolution comes down in small steps, not below minHeight, and goes back up once there is room.
 */
const IDLE_FRAME_MS = 1000 / 30;
const IDLE_AFTER_MS = 900;
const GPU_HIGH_MS = 12.5; // of the 16.7 ms a 60 fps frame has
const GPU_LOW_MS = 6.5;
const STEP = 0.87;

export function createRenderPacing(viewer, { maxHeight = 1440, minHeight = 1080 } = {}) {
  const scene = viewer.scene;
  const canvas = viewer.canvas;
  const gl = scene.context._gl;

  // ---- idle ----
  let activeUntil = performance.now() + 4000;
  let lastDraw = 0;
  let idle = false;
  let held = false;
  const lastView = new Cesium.Matrix4();
  const wake = () => {
    activeUntil = Math.max(activeUntil, performance.now() + IDLE_AFTER_MS);
  };
  const events = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart', 'touchmove', 'resize'];
  events.forEach((e) => window.addEventListener(e, wake, { passive: true, capture: true }));

  // ---- resolution ----
  const bounds = () => {
    const css = canvas.clientHeight || window.innerHeight || 1080;
    const max = Math.min(2, Math.max(1, maxHeight / css));
    return { max, min: Math.min(max, Math.max(1, minHeight / css)) };
  };
  let quality = 1; // share of the maximum scale
  const applyScale = () => {
    const { min, max } = bounds();
    const scale = Math.max(min, max * quality);
    if (Math.abs(viewer.resolutionScale - scale) > 0.01) viewer.resolutionScale = scale;
  };
  applyScale();
  window.addEventListener('resize', () => !held && applyScale());

  // Time on the graphics card, where the browser reports it; otherwise the time between frames (which can tell that
  // it is too slow, but not how much room is left).
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  let query = null;
  let timing = false;
  let samples = [];
  let lastChange = performance.now() + 4000; // let loading settle first
  let lastDown = -Infinity;
  let movedAt = performance.now();
  const judge = (now) => {
    if (held || samples.length < 24) return;
    // Only while the view moves: a change of resolution is visible as a jump, and a still picture must stay still.
    if (now - movedAt > 500) {
      samples = [];
      return;
    }
    const ms = samples.sort((a, b) => a - b)[samples.length >> 1];
    samples = [];
    const { min, max } = bounds();
    if (ms > GPU_HIGH_MS && now - lastChange > 1500 && max * quality > min + 0.01) {
      quality = Math.max(min / max, quality * STEP);
      lastChange = lastDown = now;
    } else if (ext && ms < GPU_LOW_MS && quality < 1 && now - lastChange > 6000 && now - lastDown > 20000) {
      quality = Math.min(1, quality / STEP);
      lastChange = now;
    } else return;
    applyScale();
  };

  return {
    get held() {
      return held;
    },
    /** While held (saving a picture): every frame is drawn and the resolution is left to the caller. */
    hold(on) {
      held = on;
      samples = [];
      lastChange = performance.now() + 2000;
      if (!on) wake();
    },
    get idle() {
      return idle;
    },
    /** Call once per animation frame; false means leave the last picture on screen. */
    shouldDraw(now) {
      if (held) return true;
      const moved = !Cesium.Matrix4.equalsEpsilon(scene.camera.viewMatrix, lastView, 1e-9, 1e-3);
      if (moved) {
        Cesium.Matrix4.clone(scene.camera.viewMatrix, lastView);
        movedAt = now;
        wake();
      }
      // Resting everywhere, near the ground too: the waves and drifting clouds still move smoothly at half rate, and
      // a still view at full rate kept a third of a processor core busy for nothing.
      idle = now > activeUntil && scene.globe.tilesLoaded;
      if (idle && now - lastDraw < IDLE_FRAME_MS - 4) return false;
      const gap = now - lastDraw;
      lastDraw = now;
      if (!ext && !idle && gap < 250) samples.push(gap > 20 ? GPU_HIGH_MS + 1 : GPU_HIGH_MS - 1);
      return true;
    },
    beginDraw() {
      if (!ext || query || held) return;
      query = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      timing = true;
    },
    endDraw() {
      if (timing) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        timing = false;
      } else if (query && gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) samples.push(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(query);
        query = null;
      }
      judge(performance.now());
    },
    destroy() {
      events.forEach((e) => window.removeEventListener(e, wake, { capture: true }));
      if (query) gl.deleteQuery(query);
    }
  };
}
