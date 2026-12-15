import * as Cesium from 'cesium';
import { isAwayFromEarth } from './anchor.js';

/**
 * Surface navigation: when the camera is close to the planet, you are "on" it. W/A/S/D (or arrow
 * keys) move forward / left / back / right PARALLEL to the surface, relative to where you face;
 * Mouse steering: while moving, the cursor offset from centre turns the view (M toggles it).
 * E / Space go up and Q / C go down; Shift is fast and Ctrl is turbo (much faster, and it
 * accelerates harder). Looking around is the drag (see
 * cesiumInteraction.js), and the wheel dollies along the view.
 *
 * Above SURFACE_MAX_HEIGHT_M this switches off and the orbit controls take over (the planet is a
 * ball you spin), so zooming out is how you escape the surface. Speed scales with altitude, so a
 * few metres up is a walking pace and tens of kilometres up crosses countries in seconds.
 */

export const SURFACE_MAX_HEIGHT_M = 100_000; // above this: orbit mode
const EYE_HEIGHT_M = 2; // closest approach to the terrain
const MIN_SPEED_MPS = 4;
const SPEED_PER_HEIGHT = 0.5; // m/s per metre of altitude
const MAX_SPEED_MPS = 40_000;
const FAST_FACTOR = 4; // Shift
const TURBO_FACTOR = 20; // Ctrl
const TURBO_MAX_SPEED_MPS = 400_000; // turbo can exceed the normal speed cap
const VERTICAL_FACTOR = 0.6; // up/down is slower than horizontal
// Mouse steering: while a movement key is held, the cursor's offset from the canvas centre turns the view.
const STEER_DEAD_ZONE = 0.15; // fraction of the half-size where nothing happens
const STEER_MAX_RATE = Cesium.Math.toRadians(70); // rad/s at the screen edge
const STEER_PITCH_LIMIT = Cesium.Math.toRadians(85);
const WGS84_ECCENTRICITY_SQ = 0.00669437999014;
const ACCEL_PER_SECOND = 7; // velocity smoothing (higher = snappier)
const TURBO_ACCEL_PER_SECOND = 18; // Ctrl: ramps up much faster

const KEY_MAP = {
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'back',
  ArrowDown: 'back',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  KeyE: 'up',
  Space: 'up',
  KeyQ: 'down',
  KeyC: 'down'
};

const isTypingTarget = (el) => {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    tag.startsWith('sl-') ||
    el.isContentEditable === true
  );
};

/**
 * @param {Cesium.Viewer} viewer
 * @param {{ steering?: object, onModeChange?: (surface: boolean) => void }} [opts]
 */
export function createSurfaceControls(viewer, opts = {}) {
  const scene = viewer.scene;
  const camera = viewer.camera;
  const held = { forward: false, back: false, left: false, right: false, up: false, down: false };
  let fast = false;
  let turbo = false;
  let surfaceMode = false;
  let lastAt = performance.now();
  let vForward = 0; // smoothed velocities, m/s
  let vRight = 0;
  let vUp = 0;
  const carto = new Cesium.Cartographic();
  const ellipsoid = Cesium.Ellipsoid.WGS84;

  let steerEnabled = true;
  let mouseX = 0; // cursor offset from canvas centre, -1..1 (null when not over the canvas)
  let mouseY = 0;
  let mouseOver = false;
  const canvas = scene.canvas;
  // The canvas's place on the page, kept up to date rather than measured on every mouse move (measuring forces the
  // browser to lay the page out again).
  let r = canvas.getBoundingClientRect();
  const measure = () => {
    r = canvas.getBoundingClientRect();
  };
  const placeWatch = new ResizeObserver(measure);
  placeWatch.observe(canvas);
  window.addEventListener('scroll', measure, { passive: true, capture: true });
  const onMouseMove = (e) => {
    mouseOver = e.target === canvas; // over UI overlays: no steering
    mouseX = ((e.clientX - r.left) / r.width - 0.5) * 2;
    mouseY = ((e.clientY - r.top) / r.height - 0.5) * 2;
  };
  const onMouseLeave = () => {
    mouseOver = false;
  };
  window.addEventListener('mousemove', onMouseMove);
  document.addEventListener('mouseleave', onMouseLeave);
  const steerAxis = (v) => {
    const a = Math.abs(v);
    if (a <= STEER_DEAD_ZONE) return 0;
    const t = Math.min(1, (a - STEER_DEAD_ZONE) / (1 - STEER_DEAD_ZONE));
    return Math.sign(v) * t * t; // gentle quadratic response
  };

  const clearHeld = () => {
    for (const k of Object.keys(held)) held[k] = false;
    fast = false;
    turbo = false;
  };

  const onKeyDown = (e) => {
    if (e.metaKey || e.altKey || isTypingTarget(e.target)) return;
    if (e.key === 'Control') {
      turbo = true;
      return;
    }
    if (e.key === 'Shift') {
      fast = true;
      return;
    }
    turbo = e.ctrlKey; // stay in sync if Ctrl went down while the page wasn't focused
    if (e.code === 'KeyM' && surfaceMode) {
      steerEnabled = !steerEnabled;
      return;
    }
    const action = KEY_MAP[e.code];
    if (!action || !surfaceMode) return;
    held[action] = true;
    // Ctrl+key would otherwise be a browser shortcut (Ctrl+S, Ctrl+D...); keep them for flying.
    // (Reserved ones such as Ctrl+W cannot be intercepted by any web page.)
    if (e.ctrlKey || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  };
  const onKeyUp = (e) => {
    if (e.key === 'Control') {
      turbo = false;
      return;
    }
    if (e.key === 'Shift') {
      fast = false;
      return;
    }
    const action = KEY_MAP[e.code];
    if (action) held[action] = false;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', clearHeld);

  const setMode = (on) => {
    if (on === surfaceMode) return;
    surfaceMode = on;
    if (!on) {
      clearHeld();
      vForward = vRight = vUp = 0;
    }
    try {
      opts.onModeChange?.(on);
    } catch (e) {}
  };

  const step = () => {
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0.001, (now - lastAt) / 1000));
    lastAt = now;

    const height = camera.positionCartographic?.height;
    if (!Number.isFinite(height)) return;
    // Hysteresis so hovering at the threshold doesn't flicker between modes.
    setMode(surfaceMode ? height < SURFACE_MAX_HEIGHT_M * 1.05 : height < SURFACE_MAX_HEIGHT_M * 0.95);
    if (!surfaceMode) return;

    const normal = Cesium.Math.clamp(height * SPEED_PER_HEIGHT, MIN_SPEED_MPS, MAX_SPEED_MPS);
    const speedBase = turbo
      ? Math.min(normal * TURBO_FACTOR, TURBO_MAX_SPEED_MPS)
      : normal * (fast ? FAST_FACTOR : 1);
    const wantF = (held.forward ? 1 : 0) - (held.back ? 1 : 0);
    const wantR = (held.right ? 1 : 0) - (held.left ? 1 : 0);
    const wantU = (held.up ? 1 : 0) - (held.down ? 1 : 0);

    const k = 1 - Math.exp(-(turbo ? TURBO_ACCEL_PER_SECOND : ACCEL_PER_SECOND) * dt);
    vForward += (wantF * speedBase - vForward) * k;
    vRight += (wantR * speedBase - vRight) * k;
    vUp += (wantU * speedBase * VERTICAL_FACTOR - vUp) * k;

    if (Math.abs(vForward) < 0.01 && Math.abs(vRight) < 0.01 && Math.abs(vUp) < 0.01) {
      if (!wantF && !wantR && !wantU) return;
    }
    if (wantF || wantR || wantU) camera.cancelFlight();

    let heading = camera.heading;
    let pitch = camera.pitch;
    if (steerEnabled && mouseOver && (wantF || wantR || wantU)) {
      if (opts.steering?.mode !== 'north') heading += steerAxis(mouseX) * STEER_MAX_RATE * dt;
      if (!opts.steering?.holdTilt) {
        pitch = Cesium.Math.clamp(pitch - steerAxis(mouseY) * STEER_MAX_RATE * dt, -STEER_PITCH_LIMIT, STEER_PITCH_LIMIT);
      }
    }
    Cesium.Cartographic.clone(camera.positionCartographic, carto);

    // Heading is clockwise from north: forward = (north cos h, east sin h), right = (-sin h, cos h).
    const dNorth = (Math.cos(heading) * vForward - Math.sin(heading) * vRight) * dt;
    const dEast = (Math.sin(heading) * vForward + Math.cos(heading) * vRight) * dt;

    const sinLat = Math.sin(carto.latitude);
    const eccSq = WGS84_ECCENTRICITY_SQ;
    const w = Math.sqrt(1 - eccSq * sinLat * sinLat);
    const N = ellipsoid.maximumRadius / w; // prime-vertical radius
    const M = (ellipsoid.maximumRadius * (1 - eccSq)) / (w * w * w); // meridional radius
    carto.latitude = Cesium.Math.clamp(carto.latitude + dNorth / (M + carto.height), -1.5533, 1.5533);
    carto.longitude = Cesium.Math.negativePiToPi(
      carto.longitude + dEast / ((N + carto.height) * Math.max(0.02, Math.cos(carto.latitude)))
    );
    carto.height += vUp * dt;

    // Never go through the ground.
    let floor = EYE_HEIGHT_M;
    try {
      const g = scene.globe.getHeight(carto);
      if (Number.isFinite(g)) floor = g + EYE_HEIGHT_M;
    } catch (e) {}
    carto.height = Math.max(carto.height, floor);

    camera.setView({
      destination: Cesium.Cartographic.toCartesian(carto, ellipsoid, new Cesium.Cartesian3()),
      orientation: { heading, pitch, roll: 0 }
    });
  };

  let warned = false;
  const removeListener = scene.preRender.addEventListener(() => {
    if (isAwayFromEarth()) return; // the Moon and the Sun have their own (anchor.js)
    try {
      step();
    } catch (e) {
      if (!warned) {
        warned = true;
        console.warn('Surface controls error (movement disabled this frame):', e);
      }
    }
  });

  return {
    isSurfaceMode: () => surfaceMode,
    setMouseSteering: (on) => {
      steerEnabled = !!on;
    },
    isMouseSteering: () => steerEnabled,
    destroy() {
      try {
        removeListener();
      } catch (e) {}
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', clearHeld);
      window.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseleave', onMouseLeave);
    }
  };
}
