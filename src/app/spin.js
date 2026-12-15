import * as Cesium from 'cesium';

const DEG_PER_SECOND = 1.5; // seen from far out; slower the closer you are, so the ground never rushes past
const PAUSE_AFTER_TOUCH_MS = 1200;

export function stopSpin(ctx) {
  ctx.state.stopSpin?.();
  ctx.state.stopSpin = null;
}

/** Turns the globe slowly while Auto-spin is on, pausing whenever you take over. */
export function scheduleSpin(ctx) {
  const { state, viewer } = ctx;
  if (!state.autoSpin || !viewer || state.stopSpin) return;

  let last = performance.now();
  let resumeAt = 0;
  let raf = 0;
  const pause = () => { resumeAt = performance.now() + PAUSE_AFTER_TOUCH_MS; };
  const tick = () => {
    raf = requestAnimationFrame(tick);
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (viewer.isDestroyed()) return stopSpin(ctx);
    if (now < resumeAt) return;
    const height = viewer.camera.positionCartographic?.height ?? 0;
    const speed = DEG_PER_SECOND * Math.min(1, height / 8_000_000);
    viewer.camera.rotate(Cesium.Cartesian3.UNIT_Z, Cesium.Math.toRadians(speed * dt));
  };
  const held = (e) => { if (e.buttons) pause(); };
  viewer.canvas.addEventListener('pointerdown', pause);
  viewer.canvas.addEventListener('pointermove', held);
  viewer.canvas.addEventListener('wheel', pause, { passive: true });
  tick();
  state.stopSpin = () => {
    cancelAnimationFrame(raf);
    viewer.canvas.removeEventListener('pointerdown', pause);
    viewer.canvas.removeEventListener('pointermove', held);
    viewer.canvas.removeEventListener('wheel', pause);
  };
}
