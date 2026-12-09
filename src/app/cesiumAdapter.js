import { 
  clamp, 
  deg, 
  heightToZoom, 
  cameraCenterLngLat 
} from './cesiumUtils.js';
import {
  getCameraViewRange,
  resolveViewTarget,
  flyCameraView
} from './cesiumCamera.js';

/**
 * Creates a MapLibre-compatible adapter for the Cesium viewer.
 * This allows the UI to interact with Cesium using familiar MapLibre methods.
 */
export function createMapAdapter(viewer, containerEl, emitter, fireMoveEndSoon) {
  return {
    __renderer: 'cesium',
    getCenter() {
      return cameraCenterLngLat(viewer.scene) ?? { lng: 0, lat: 0 };
    },
    getZoom() {
      return heightToZoom(getCameraViewRange(viewer));
    },
    getBearing() {
      return deg(viewer.scene.camera.heading);
    },
    getPitch() {
      const p = deg(viewer.scene.camera.pitch);
      return clamp(p + 90, 0, 89.0);
    },
    getCanvas() {
      return viewer.scene.canvas;
    },
    getContainer() {
      return containerEl;
    },
    getCanvasContainer() {
      return containerEl;
    },
    triggerRepaint() {
      try {
        viewer.scene.requestRender();
      } catch (e) {}
    },
    on(event, handler) {
      return emitter.on(event, handler);
    },
    off(event, handler) {
      return emitter.off(event, handler);
    },
    once(event, handler) {
      return emitter.once(event, handler);
    },
    emit(event, ...args) {
      return emitter.emit(event, ...args);
    },
    jumpTo(opts = {}) {
      const target = resolveViewTarget(viewer, opts);
      flyCameraView(viewer, target, 0);
      emitter.emit('move');
      fireMoveEndSoon();
    },
    flyTo(opts = {}) {
      const target = resolveViewTarget(viewer, opts);
      flyCameraView(viewer, target, Number.isFinite(opts.duration) ? Number(opts.duration) : 1.2);
    },
    easeTo(opts = {}) {
      return this.flyTo(opts);
    }
  };
}
