export function schedulePitchUpdate(ctx, pitch) {
  const { map, state } = ctx;
  if (state.pendingPitchUpdateRaf) {
    window.cancelAnimationFrame(state.pendingPitchUpdateRaf);
  }

  state.pendingPitchUpdateRaf = window.requestAnimationFrame(() => {
    state.pendingPitchUpdateRaf = null;
    try {
      if (ctx.cameraController?.setPitch) {
        ctx.cameraController.setPitch(pitch);
      } else {
        map.jumpTo({ pitch });
      }
    } catch (error) {
      console.warn('Pitch update failed:', error);
    }
  });
}

export function animatePitchTo(ctx, pitch, durationSec = 1.0) {
  const { map } = ctx;
  if (!map) return;

  try {
    if (typeof map.flyTo === 'function') {
      map.flyTo({ pitch, duration: durationSec });
      return;
    }
  } catch (error) {
    console.warn('Pitch animation failed:', error);
  }

  schedulePitchUpdate(ctx, pitch);
}
