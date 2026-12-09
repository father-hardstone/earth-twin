const DEFAULT_FOV = 70;
const MIN_FOV = 30;
const MAX_FOV = 120;

let pendingFovRaf = 0;

function easeOutQuad(t) {
  return t * (2 - t);
}

export function animateFovTo(ctx, targetFov = DEFAULT_FOV, durationSec = 1.0) {
  const { viewer, state, elements } = ctx;
  if (!viewer) return;

  const target = Math.min(MAX_FOV, Math.max(MIN_FOV, Number(targetFov)));
  const startFov = Number.isFinite(state.fov) ? state.fov : DEFAULT_FOV;
  if (Math.abs(startFov - target) < 0.05) return;

  if (pendingFovRaf) {
    window.cancelAnimationFrame(pendingFovRaf);
    pendingFovRaf = 0;
  }

  const startTime = performance.now();
  const durationMs = Math.max(0, Number(durationSec) || 0) * 1000;

  const step = (now) => {
    const rawT = durationMs <= 0 ? 1 : Math.min(1, (now - startTime) / durationMs);
    const t = easeOutQuad(rawT);
    const fov = startFov + (target - startFov) * t;

    state.fov = fov;
    viewer.camera.frustum.fov = (fov * Math.PI) / 180;
    elements.fovRange.value = Math.round(fov);
    elements.fovValue.textContent = `${Math.round(fov)}°`;

    if (rawT < 1) {
      pendingFovRaf = window.requestAnimationFrame(step);
    } else {
      pendingFovRaf = 0;
      state.fov = target;
      viewer.camera.frustum.fov = (target * Math.PI) / 180;
      elements.fovRange.value = target;
      elements.fovValue.textContent = `${target}°`;
    }
  };

  pendingFovRaf = window.requestAnimationFrame(step);
}
