import * as Cesium from 'cesium';
import { isAwayFromEarth } from './anchor.js';
import {
  applyWheelZoom,
  getCameraViewRange,
  getOrbitView,
  getViewAnchor,
  isLookingAhead,
  isMovingByItself,
  setHeading,
  setOrbitView
} from './cesiumCamera.js';
import { heightToZoom } from './cesiumUtils.js';

/** Mouse control of the camera. What stays steady while dragging is decided by `steering` (see steering.js). */
export function configureInteraction(viewer, steering) {
  const controller = viewer.scene.screenSpaceCameraController;

  // Disable Cesium's default mouse camera inputs so they don't fight custom math.
  controller.enableRotate = false;
  controller.enableTranslate = false;
  controller.enableZoom = false;
  controller.zoomEventTypes = [];
  // Also ensure we are never tidally locked to a "north-up" axis.
  controller.constrainedAxis = undefined;

  // Cinematic infinite trackball rotation w/ momentum.
  // Track pointer velocity (dX/dY over time) and apply a quaternion-based rotation each frame.
  const canvas = viewer.scene?.canvas;
  if (!canvas) return;

  const handler = new Cesium.ScreenSpaceEventHandler(canvas);
  // While the camera belongs to the Moon or the Sun (anchor.js), none of this acts.
  const setInputAction = handler.setInputAction.bind(handler);
  handler.setInputAction = (fn, ...rest) => setInputAction((...args) => (isAwayFromEarth() ? undefined : fn(...args)), ...rest);

  // Wheel zoom is eased: each wheel event adds to a pending amount (in wheel notches) that is drained
  // exponentially every frame, so a notch glides in over ~ZOOM_SMOOTH_MS instead of jumping in one frame.
  // Total travel per notch is unchanged. Lower = snappier.
  const ZOOM_SMOOTH_MS = 120;
  let pendingZoomSteps = 0;
  const onWheel = (event) => {
    if (isAwayFromEarth()) return;
    event.preventDefault();
    const d = -event.deltaY;
    if (!Number.isFinite(d) || d === 0) return;
    const steps = Math.min(2.5, Math.max(0.35, Math.abs(d) / 120));
    // Reversing direction cancels what is left of the other direction right away.
    if (Math.sign(d) !== Math.sign(pendingZoomSteps)) pendingZoomSteps = 0;
    pendingZoomSteps += Math.sign(d) * steps;
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });

  let dragging = false;
  let lastPos = null;

  // Orbit drag is 1:1 "grab the globe": the angle turned per pixel is the angle one pixel subtends
  // at the ground (distance to the ground / planet radius), so the point under the cursor follows the
  // cursor at any altitude. On release the globe coasts at the recent drag speed and eases to a stop.
  const EARTH_RADIUS_M = 6378137;
  const COAST_DECAY_PER_SECOND = 3.2; // lower = glides longer
  const COAST_STALE_MS = 70; // pointer idle this long before release => no coast
  const MAX_RATE = 6.0; // rad/s safety cap
  const MAX_STEP_RAD = 0.6; // per-frame cap against event spikes

  // Pointer travel is not applied raw: it goes into a small buffer that is drained with exponential
  // easing, so tiny stops and starts of the hand are absorbed instead of showing as jitter. Total
  // travel is unchanged (still 1:1); it just arrives ~SMOOTH_TIME_MS late. Lower = tighter.
  const SMOOTH_TIME_MS = 55;
  let emaYawRate = 0; // smoothed applied angular speed while dragging (rad/s), seeds the coast
  let emaPitchRate = 0;
  let yawRate = 0;
  let pitchRate = 0;

  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const { Cartesian3, Cartographic } = Cesium;

  /** Turns the camera around the centre of the planet: `yaw` about axisYaw plus `pitch` about axisPitch. */
  const turnAbout = (camera, axisYaw, yaw, axisPitch, pitch) => {
    const axis = Cartesian3.add(
      Cartesian3.multiplyByScalar(axisYaw, yaw, new Cartesian3()),
      Cartesian3.multiplyByScalar(axisPitch, pitch, new Cartesian3()),
      new Cartesian3()
    );
    const angle = Cartesian3.magnitude(axis);
    // camera.rotate turns the opposite way to its angle.
    if (angle > 1e-12) camera.rotate(Cartesian3.divideByScalar(axis, angle, axis), -angle);
  };

  // Free: roll the globe around the screen's own axes. Nothing is held; north ends up anywhere.
  const rollFree = (camera, yaw, pitch) => turnAbout(camera, camera.upWC, yaw, camera.rightWC, pitch);

  // Steady: slide over the ground along your own forward and sideways directions, so tilt and horizon stay put.
  const slideSteady = (camera, yaw, pitch) => {
    const up = Cartesian3.normalize(camera.positionWC, new Cartesian3());
    // "Ahead" on the ground: where you look, flattened (the top of the screen when looking straight down).
    const ahead = Cartesian3.add(camera.directionWC, camera.upWC, new Cartesian3());
    Cartesian3.subtract(ahead, Cartesian3.multiplyByScalar(up, Cartesian3.dot(ahead, up), new Cartesian3()), ahead);
    if (Cartesian3.magnitude(ahead) < 1e-6) return rollFree(camera, yaw, pitch);
    Cartesian3.normalize(ahead, ahead);
    turnAbout(camera, ahead, yaw, Cartesian3.cross(ahead, up, new Cartesian3()), pitch);
  };

  // North up: sideways turns the globe around its poles, up and down travels between them.
  const POLE_LIMIT = Cesium.Math.toRadians(88);
  const slideNorth = (camera, yaw, pitch) => {
    const carto = Cartographic.clone(camera.positionCartographic);
    const { heading, pitch: look } = camera;
    carto.longitude += yaw / Math.max(0.1, Math.cos(carto.latitude));
    carto.latitude = clamp(carto.latitude - pitch, -POLE_LIMIT, POLE_LIMIT);
    camera.setView({
      destination: Cartographic.toCartesian(carto),
      orientation: { heading, pitch: look, roll: 0 }
    });
  };

  // Auto holds you steady once the planet is close enough to have an up and a down.
  const STEADY_BELOW_M = 3_000_000;
  let steady = false;
  const currentStyle = (camera) => {
    if (steering.mode !== 'auto') return steering.mode;
    steady = (getHeightMeters(camera) ?? Infinity) < STEADY_BELOW_M * (steady ? 1.1 : 0.9);
    return steady ? 'steady' : 'free';
  };
  const applyRotation = (camera, yaw, pitch) => {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    if (Math.abs(yaw) < 1e-12 && Math.abs(pitch) < 1e-12) return;
    const style = currentStyle(camera);
    if (style === 'north') slideNorth(camera, yaw, pitch);
    else if (style === 'steady') slideSteady(camera, yaw, pitch);
    else rollFree(camera, yaw, pitch);
  };

  // After a change of mode, or on coming in close, ease into what the mode keeps: a level horizon, north on top.
  const LEVEL_RATE = 5; // per second
  const settle = (camera, dtSec) => {
    const style = currentStyle(camera);
    if (style === 'free' || isMovingByItself(viewer)) return;
    // Nothing to level (the usual case): stop before asking where the ground is, which costs a ray test every frame.
    const tilted = Math.abs(Cesium.Math.negativePiToPi(camera.roll)) > 1e-4 && camera.pitch > -1.5;
    if (!tilted && style !== 'north') return;
    if (!getViewAnchor(viewer.scene)) return;
    const keep = Math.exp(-LEVEL_RATE * dtSec);
    const ease = (angle) => (Math.abs(angle) < 0.002 ? 0 : angle * keep);
    // Looking straight down, roll and heading are the same turn: only a tilted view has a horizon to level.
    const roll = Cesium.Math.negativePiToPi(camera.roll);
    if (Math.abs(roll) > 1e-4 && camera.pitch > -1.5) {
      camera.setView({ orientation: { heading: camera.heading, pitch: camera.pitch, roll: ease(roll) } });
    }
    if (style === 'north' && isLookingAhead(viewer)) {
      const off = Cesium.Math.negativePiToPi(camera.heading);
      if (Math.abs(off) > 1e-4) setHeading(viewer, ease(off));
    } else if (style === 'north') {
      const view = getOrbitView(viewer);
      const off = Cesium.Math.negativePiToPi(view.heading);
      if (Math.abs(off) > 1e-4) setOrbitView(viewer, { ...view, heading: ease(off) });
    }
  };

  const getHeightMeters = (camera) => {
    const h = camera?.positionCartographic?.height;
    if (Number.isFinite(h)) return h;
    try {
      return Cesium.Cartographic.fromCartesian(camera.position).height;
    } catch (e) {
      return undefined;
    }
  };

  // Radians of globe rotation per screen pixel so the ground under the cursor tracks it.
  const orbitRadiansPerPixel = (camera, viewportHeightPx) => {
    const h = getHeightMeters(camera);
    if (!Number.isFinite(h)) return 0;
    const fovy = camera.frustum?.fovy ?? camera.frustum?.fov ?? 1;
    const pxAngle = fovy / Math.max(1, viewportHeightPx); // radians one pixel subtends
    // Distance along the view ray to the ground (longer when looking obliquely).
    const sinDown = clamp(-Math.sin(camera.pitch), 0.35, 1);
    const groundDist = Math.max(2, h) / sinDown;
    return (pxAngle * groundDist) / EARTH_RADIUS_M;
  };

  let lastMoveAt = 0;

  // First-person look-around. Orbit-style drag (spin the planet under the camera) is right when
  // you view the globe or look down at the map, but near the ground, looking toward the horizon or
  // sky, its altitude-scaled sensitivity is ~zero and it moves the camera instead of turning it.
  // There, dragging turns your head: heading/pitch about the camera, horizon kept level.
  const LOOK_MAX_HEIGHT_M = 20_000;
  const LOOK_ENTER_PITCH = Cesium.Math.toRadians(-25); // looking at/above this => look-around
  const LOOK_EXIT_PITCH = Cesium.Math.toRadians(-45); // looking further down => map drag again
  const LOOK_PITCH_LIMIT = Cesium.Math.toRadians(89);
  let lookMode = false;
  let pendingDx = 0; // pointer travel since the last frame, used directly in look-around
  let pendingDy = 0;
  const updateLookMode = (camera, height) => {
    if (!Number.isFinite(height) || height > LOOK_MAX_HEIGHT_M || steering.mode === 'north') {
      lookMode = false;
    } else if (lookMode) {
      if (camera.pitch < LOOK_EXIT_PITCH) lookMode = false;
    } else if (camera.pitch > LOOK_ENTER_PITCH) {
      lookMode = true;
    }
    return lookMode;
  };
  const applyLook = (camera, yawLeft, pitchUp) => {
    if (!Number.isFinite(yawLeft) || !Number.isFinite(pitchUp)) return;
    if (Math.abs(yawLeft) < 1e-12 && Math.abs(pitchUp) < 1e-12) return;
    const heading = camera.heading - yawLeft; // turning left = heading decreases
    const pitch = clamp(camera.pitch + (steering.holdTilt ? 0 : pitchUp), -LOOK_PITCH_LIMIT, LOOK_PITCH_LIMIT);
    camera.setView({ orientation: { heading, pitch, roll: 0 } });
  };

  // Right-drag (or middle-drag, or Ctrl+drag): swing around the spot in the middle of the view. Sideways turns, up and
  // down tilts. North up leaves out the turning, Hold tilt the tilting.
  let swinging = false;
  let swingPos = null;
  let pendingTurn = 0; // pixels
  let pendingTilt = 0;
  const swingStart = (e) => {
    swinging = true;
    swingPos = Cesium.Cartesian2.clone(e.position);
    yawRate = 0;
    pitchRate = 0;
    viewer.camera.cancelFlight();
  };
  const swingEnd = () => {
    swinging = false;
    swingPos = null;
  };
  const swingMove = (pos) => {
    if (!swinging || !swingPos) return false;
    pendingTurn += pos.x - swingPos.x;
    pendingTilt += pos.y - swingPos.y;
    swingPos = Cesium.Cartesian2.clone(pos);
    return true;
  };
  const { RIGHT_DOWN, RIGHT_UP, MIDDLE_DOWN, MIDDLE_UP, LEFT_DOWN, LEFT_UP, MOUSE_MOVE } = Cesium.ScreenSpaceEventType;
  const { CTRL } = Cesium.KeyboardEventModifier;
  handler.setInputAction(swingStart, RIGHT_DOWN);
  handler.setInputAction(swingEnd, RIGHT_UP);
  handler.setInputAction(swingStart, MIDDLE_DOWN);
  handler.setInputAction(swingEnd, MIDDLE_UP);
  handler.setInputAction(swingStart, LEFT_DOWN, CTRL);
  handler.setInputAction(swingEnd, LEFT_UP, CTRL);
  handler.setInputAction((m) => swingMove(m.endPosition), MOUSE_MOVE, CTRL);
  const applySwing = (turnPx, tiltPx) => {
    const turn = steering.mode === 'north' ? 0 : (turnPx / Math.max(1, canvas.clientWidth)) * Math.PI;
    const tilt = steering.holdTilt ? 0 : (-tiltPx / Math.max(1, canvas.clientHeight)) * Math.PI * 0.6;
    if (!turn && !tilt) return;
    const view = getOrbitView(viewer);
    if (!view.point) return applyLook(viewer.camera, turn, -tilt); // sky: nothing to swing around, so look around
    setOrbitView(viewer, {
      ...view,
      heading: view.heading + turn,
      pitch: clamp(view.pitch + tilt, -Math.PI / 2, Cesium.Math.toRadians(-1))
    });
  };

  handler.setInputAction((movement) => {
    dragging = true;
    viewer.camera.cancelFlight();
    lastPos = movement?.position ? Cesium.Cartesian2.clone(movement.position) : null;
    yawRate = 0; // grabbing the globe stops any coasting
    pitchRate = 0;
    emaYawRate = 0;
    emaPitchRate = 0;
    pendingDx = 0;
    pendingDy = 0;
    lastMoveAt = performance.now();
  }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

  handler.setInputAction((movement) => {
    const pos = movement?.endPosition;
    if (!pos || swingMove(pos) || !dragging) return;

    if (lastPos) {
      pendingDx += pos.x - lastPos.x;
      pendingDy += pos.y - lastPos.y;
      lastMoveAt = performance.now();
    }
    lastPos = Cesium.Cartesian2.clone(pos);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  handler.setInputAction(() => {
    swingEnd(); // Ctrl may have been let go first
    if (!dragging) return;
    dragging = false;
    lastPos = null;
    // Coast at the smoothed drag speed, unless the pointer had already come to rest.
    const now = performance.now();
    yawRate = 0;
    pitchRate = 0;
    if (now - lastMoveAt <= COAST_STALE_MS && !lookMode) {
      yawRate = clamp(emaYawRate, -MAX_RATE, MAX_RATE);
      pitchRate = clamp(emaPitchRate, -MAX_RATE, MAX_RATE);
    }
  }, Cesium.ScreenSpaceEventType.LEFT_UP);

  // Momentum + smoothing loop
  let lastFrameAt = performance.now();
  const removePreRender = viewer.scene.preRender.addEventListener(() => {
    // Keep axis unlocked even if other code sets it.
    controller.constrainedAxis = undefined;
    if (isAwayFromEarth()) {
      lastFrameAt = performance.now();
      return;
    }

    const camera = viewer.camera;
    if (!camera) return;

    const now = performance.now();
    const dtSec = Math.max(0.001, Math.min(0.05, (now - lastFrameAt) / 1000));
    lastFrameAt = now;

    // Drain the pointer buffer: a fraction per frame (frame-rate independent), all of it once tiny.
    const drain = 1 - Math.exp(-dtSec / (SMOOTH_TIME_MS / 1000));
    const small = Math.abs(pendingDx) + Math.abs(pendingDy) < 0.05;
    const takeX = small ? pendingDx : pendingDx * drain;
    const takeY = small ? pendingDy : pendingDy * drain;
    pendingDx -= takeX;
    pendingDy -= takeY;

    if (pendingZoomSteps !== 0) {
      const dr = 1 - Math.exp(-dtSec / (ZOOM_SMOOTH_MS / 1000));
      const take = Math.abs(pendingZoomSteps) < 0.01 ? pendingZoomSteps : pendingZoomSteps * dr;
      pendingZoomSteps -= take;
      if (!applyWheelZoom(viewer, take * 120, true)) pendingZoomSteps = 0; // at a limit: drop the rest
    }

    if (pendingTurn !== 0 || pendingTilt !== 0) {
      const last = Math.abs(pendingTurn) + Math.abs(pendingTilt) < 0.05;
      const turnPx = last ? pendingTurn : pendingTurn * drain;
      const tiltPx = last ? pendingTilt : pendingTilt * drain;
      pendingTurn -= turnPx;
      pendingTilt -= tiltPx;
      applySwing(turnPx, tiltPx);
    } else if (!dragging && !swinging) {
      settle(camera, dtSec);
    }

    const inLookMode = updateLookMode(camera, getHeightMeters(camera));
    if (inLookMode) {
      // 1:1 look: radians per pixel, so the world follows the cursor (drag right => the view turns
      // left). No momentum; the camera stops when the (smoothed) pointer does.
      const fovy = camera.frustum?.fovy ?? camera.frustum?.fov ?? 1;
      const radPerPx = fovy / Math.max(1, canvas.height / viewer.scene.pixelRatio);
      applyLook(camera, takeX * radPerPx, takeY * radPerPx);
      yawRate = 0;
      pitchRate = 0;
      return;
    }

    const radPerPx = orbitRadiansPerPixel(camera, canvas.height / viewer.scene.pixelRatio);
    let yaw = clamp(-takeX * radPerPx, -MAX_STEP_RAD, MAX_STEP_RAD);
    let pitch = clamp(-takeY * radPerPx, -MAX_STEP_RAD, MAX_STEP_RAD);

    if (dragging) {
      const k = 1 - Math.exp(-18 * dtSec);
      emaYawRate += (yaw / dtSec - emaYawRate) * k;
      emaPitchRate += (pitch / dtSec - emaPitchRate) * k;
    } else if (yawRate !== 0 || pitchRate !== 0) {
      // Coast: exponential ease-out, frame-rate independent (any buffered travel still drains too).
      const damp = Math.exp(-COAST_DECAY_PER_SECOND * dtSec);
      yawRate *= damp;
      pitchRate *= damp;
      if (Math.abs(yawRate) < 2e-4 && Math.abs(pitchRate) < 2e-4) {
        yawRate = 0;
        pitchRate = 0;
      }
      yaw += yawRate * dtSec;
      pitch += pitchRate * dtSec;
    }
    if (yaw !== 0 || pitch !== 0) applyRotation(camera, yaw, pitch);
  });

  // Best-effort cleanup hook for callers that want it.
  return () => {
    try {
      removePreRender?.();
    } catch (e) {}
    try {
      handler.destroy();
    } catch (e) {}
    try {
      canvas.removeEventListener('wheel', onWheel);
    } catch (e) {}
  };
}

export function syncCameraToState(viewer, state, emitter) {
  const camera = viewer.scene.camera;
  
  // Calculate current pitch in degrees (0 to 90 format for UI)
  const pitchRad = camera.pitch;
  const pitchDeg = Cesium.Math.toDegrees(pitchRad) + 90;
  
  // Update state
  const lastPitch = state.pitch;
  state.pitch = pitchDeg;
  
  // Only emit if changed significantly to prevent UI thrashing
  if (Math.abs(lastPitch - pitchDeg) > 0.01) {
    emitter.emit('pitch', pitchDeg);
  }

  const height = camera.positionCartographic?.height;
  if (!Number.isFinite(height)) return;

  state.height = height;

  const zoom = heightToZoom(getCameraViewRange(viewer));
  const lastZoom = state.lastCameraZoom;
  if (!Number.isFinite(lastZoom) || Math.abs(lastZoom - zoom) > 0.04) {
    state.lastCameraZoom = zoom;
    emitter.emit('zoom');
  }
}
