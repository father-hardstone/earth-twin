/**
 * Saves the view as a picture much larger than the screen. The globe is drawn at the wanted size and given a few frames
 * to settle (clouds build up over several) before the frame is copied out.
 *
 * sharpMap also loads map tiles to match the larger size. They are closer-range satellite photos, often from another
 * date, so colours can differ from the screen and seams can show. Without it the picture looks exactly like the screen.
 */
const TILE_WAIT_MS = 30_000;
const SETTLE_FRAMES = 40;
const BASE_SSE = 1.6; // tile detail on screen (see cesiumTileLoading.js)

export function createCapture(viewer, pacing) {
  const scene = viewer.scene;
  const gl = scene.context._gl;
  let busy = false;

  /** longSide: pixels along the longer edge, or 0 for the size on screen. sharpMap: see above. Resolves to {blob, width, height}. */
  return async function capture(longSide, sharpMap = false) {
    if (busy) throw new Error('busy');
    busy = true;
    const { canvas } = viewer;
    const globe = scene.globe;
    const before = { scale: viewer.resolutionScale, sse: globe.maximumScreenSpaceError, cache: globe.tileCacheSize };
    pacing.hold(true);
    scene.capturingPicture = longSide > 0; // large pictures get finer Sun rays; "Screen" stays as seen
    canvas.style.pointerEvents = 'none'; // a drag in the middle would smear the picture
    try {
      const css = Math.max(canvas.clientWidth, canvas.clientHeight);
      const limit = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
      const scale = longSide ? Math.min(longSide, limit) / css : before.scale;
      viewer.resolutionScale = scale;
      // Cesium measures tile error in screen pixels, so sharper tiles need it lowered; otherwise the same tiles stay.
      if (sharpMap) globe.maximumScreenSpaceError = Math.min(before.sse, BASE_SSE * Math.min(1, before.scale / scale));
      globe.tileCacheSize = 1024;

      const started = performance.now();
      let settled = 0;
      return await new Promise((resolve, reject) => {
        const lost = (e) => {
          e.preventDefault();
          done(() => reject(new Error('The graphics card could not handle that size')));
        };
        const remove = scene.postRender.addEventListener(() => {
          const ready = globe.tilesLoaded || performance.now() - started > TILE_WAIT_MS;
          settled = ready ? settled + 1 : 0;
          if (settled < SETTLE_FRAMES) return;
          // Copy now: the browser clears the drawing buffer once this frame has been shown.
          const copy = document.createElement('canvas');
          copy.width = canvas.width;
          copy.height = canvas.height;
          copy.getContext('2d').drawImage(canvas, 0, 0);
          done(() =>
            copy.toBlob(
              (blob) => (blob ? resolve({ blob, width: copy.width, height: copy.height }) : reject(new Error('empty'))),
              'image/png'
            )
          );
        });
        const done = (then) => {
          remove();
          canvas.removeEventListener('webglcontextlost', lost);
          then();
        };
        canvas.addEventListener('webglcontextlost', lost);
      });
    } finally {
      viewer.resolutionScale = before.scale;
      globe.maximumScreenSpaceError = before.sse;
      globe.tileCacheSize = before.cache;
      canvas.style.pointerEvents = '';
      pacing.hold(false);
      scene.capturingPicture = false;
      busy = false;
    }
  };
}
