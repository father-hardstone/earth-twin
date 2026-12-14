export function applyInteractionWeight(ctx) {
  const { map } = ctx;
  if (!map) return;

  const canvas = map.getCanvas?.();
  const container = map.getCanvasContainer?.() ?? map.getContainer?.();
  if (!canvas || !container) return;

  // Disable handlers we replace; keep MapLibre scrollZoom for consistent zoom.
  try {
    map.dragRotate?.disable?.();
    map.doubleClickZoom?.disable?.();
    map.touchZoomRotate?.disableRotation?.();
    map.dragPan?.enable?.();
  } catch (e) {}

  // --- Cesium: let the native controller handle LMB globe spinning ---
  // Cesium's built-in rotate handler properly orbits the camera in 3D without
  // clipping at the poles, so we enable it and only disable look/tilt/translate.
  if (ctx.renderer === 'cesium' && ctx.viewer?.scene?.camera) {
    try {
      const ssc = ctx.viewer.scene.screenSpaceCameraController;
      // Let Cesium handle left-drag globe rotation natively — it orbits the
      // camera properly in 3D without the pole-clipping our old jumpTo handler had.
      ssc.enableRotate = false;
      ssc.enableLook = false;
      ssc.enableTilt = false; // right-drag is handled in cesiumInteraction.js
      ssc.enableTranslate = false;
      ssc.enableZoom = false;
      ssc.zoomEventTypes = [];
      ssc.constrainedAxis = undefined;

      // Cinematic caps: tight rotation + laxer zoom.
      ssc.maximumMovementRatio = 0.12;
      ssc.inertiaSpin = 0.92;
      ssc.inertiaTilt = 0.92;
      ssc.inertiaZoom = 0.78;
      // Rotate rates only apply when enableRotate=true.
      ssc.maximumZoomRate = 600000;
      ssc.minimumZoomRate = 20;
    } catch (e) {}
  }

  // --- Zoom (MapLibre scrollZoom tuned for consistency) ---
  // Custom wheel handlers are inconsistent across devices because deltaY varies
  // (trackpad vs mouse wheel vs pinch/ctrl zoom). Let MapLibre normalize input.
  try {
    map.scrollZoom?.enable?.({ around: 'center' });
    // Slower/heavier feel than default, but consistent.
    // Defaults: wheel ~ 1/450, trackpad ~ 1/100
    map.scrollZoom?.setWheelZoomRate?.(1 / 700);
    map.scrollZoom?.setZoomRate?.(1 / 160);
  } catch (e) {}

  // RMB pointer handlers for pitch.
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
}
