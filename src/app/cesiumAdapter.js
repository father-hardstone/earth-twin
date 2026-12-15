import { 
  clamp, 
  deg, 
  heightToZoom
} from './cesiumUtils.js';
import {
  animateOrbitView,
  flyToOrbitView,
  getCameraViewRange,
  getHeightAboveGround,
  getOrbitView,
  getViewAnchor,
  resolveViewTarget,
  setOrbitView
} from './cesiumCamera.js';
import { groundHeight } from './cesiumSurfaceNav.js';
import * as Cesium from 'cesium';
import { currentAnchors } from './anchor.js';

// While the camera is anchored to the Moon or the Sun, everything the panel, compass and buttons ask (where am I, how
// high, which way, how tilted) and tell (go there, tilt, zoom) is about that body, in its own latitude and longitude.
const away = () => {
  const a = currentAnchors();
  return a?.body ? a : null;
};

/**
 * Creates a MapLibre-compatible adapter for the Cesium viewer.
 * This allows the UI to interact with Cesium using familiar MapLibre methods.
 */
export function createMapAdapter(viewer, containerEl, emitter, fireMoveEndSoon) {
  return {
    __renderer: 'cesium',
    getCenter() {
      if (away()) return away().getCenter();
      const anchor = getViewAnchor(viewer.scene);
      if (anchor) return { lng: anchor.lng, lat: anchor.lat };
      const under = viewer.scene.camera.positionCartographic; // looking at the sky: the place below
      return { lng: deg(under.longitude), lat: deg(under.latitude) };
    },
    getZoom() {
      if (away()) return away().getZoom();
      return heightToZoom(getCameraViewRange(viewer));
    },
    getBearing() {
      if (away()) return away().getBearing();
      return deg(viewer.scene.camera.heading);
    },
    getPitch() {
      if (away()) return away().getPitch();
      return clamp(deg(getOrbitView(viewer).pitch) + 90, 0, 90);
    },
    /** Metres between the camera and the ground (or sea) right below it. */
    getHeightAboveGround() {
      if (away()) return away().getHeightAboveGround();
      return getHeightAboveGround(viewer);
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
    /** Which body the camera is with: 'earth', 'moon' or 'sun'. */
    getBody() {
      return away()?.body ?? 'earth';
    },
    jumpTo(opts = {}) {
      if (away()) {
        away().jumpTo(opts);
        emitter.emit('move');
        return;
      }
      setOrbitView(viewer, resolveViewTarget(viewer, opts));
      emitter.emit('move');
      fireMoveEndSoon();
    },
    /** duration in seconds. Somewhere else (center given): a flight; otherwise a smooth move on the spot. */
    async flyTo(opts = {}) {
      if (away()) return away().flyTo(opts);
      const seconds = Number.isFinite(opts.duration) ? Number(opts.duration) : undefined;
      if (!Array.isArray(opts.center)) {
        animateOrbitView(viewer, resolveViewTarget(viewer, opts), seconds ?? 0.8);
        return;
      }
      const ground = await groundHeight(
        viewer,
        Cesium.Cartographic.fromDegrees(Number(opts.center[0]), Number(opts.center[1]))
      );
      flyToOrbitView(viewer, resolveViewTarget(viewer, opts, ground), seconds);
    },
    easeTo(opts = {}) {
      return this.flyTo(opts);
    }
  };
}
