import * as Cesium from 'cesium';
import { applyWheelZoom, getCameraViewRange } from './cesiumCamera.js';
import { heightToZoom } from './cesiumUtils.js';

export function configureInteraction(viewer) {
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

  // Wheel zoom is eased: each wheel event adds to a pending amount (in wheel notches) that is drained
  // exponentially every frame, so a notch glides in over ~ZOOM_SMOOTH_MS instead of jumping in one frame.
  // Total travel per notch is unchanged. Lower = snappier.
  const ZOOM_SMOOTH_MS = 120;
  let pendingZoomSteps = 0;
  const onWheel = (event) => {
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

  const applyRotation = (camera, yaw, pitch) => {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    if (Math.abs(yaw) < 1e-12 && Math.abs(pitch) < 1e-12) return;

    // Axis-free: rotate around the camera's current local axes (not world north/up).
    const rightAxis = Cesium.Cartesian3.clone(camera.right);
    const upAxis = Cesium.Cartesian3.clone(camera.up);

    // Compose rotations using quaternions for stable tumbling across poles.
    const qYaw = Cesium.Quaternion.fromAxisAngle(upAxis, yaw);
    const qPitch = Cesium.Quaternion.fromAxisAngle(rightAxis, pitch);
    const q = Cesium.Quaternion.multiply(qYaw, qPitch, new Cesium.Quaternion());
    Cesium.Quaternion.normalize(q, q);

    const rot = Cesium.Matrix3.fromQuaternion(q);

    const axisFromMat = (m) => {
      const x = m[7] - m[5];
      const y = m[2] - m[6];
      const z = m[3] - m[1];
      const axis = new Cesium.Cartesian3(x, y, z);
      const mag = Cesium.Cartesian3.magnitude(axis);
      if (mag < 1e-12) return null;
      return Cesium.Cartesian3.multiplyByScalar(axis, 1 / mag, axis);
    };

    const angleFromMat = (m) => {
      const trace = m[0] + m[4] + m[8];
      const cos = Math.max(-1, Math.min(1, (trace - 1) * 0.5));
      return Math.acos(cos);
    };

    const axis = axisFromMat(rot);
    const angle = angleFromMat(rot);
    if (!axis || !Number.isFinite(angle) || angle < 1e-12) return;

    // Use Cesium's camera.rotate for the actual camera update.
    camera.rotate(axis, angle);
  };

  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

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
    if (!Number.isFinite(height) || height > LOOK_MAX_HEIGHT_M) {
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
    const pitch = clamp(camera.pitch + pitchUp, -LOOK_PITCH_LIMIT, LOOK_PITCH_LIMIT);
    camera.setView({ orientation: { heading, pitch, roll: 0 } });
  };

  handler.setInputAction((movement) => {
    dragging = true;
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
    if (!dragging) return;
    const pos = movement?.endPosition;
    if (!pos) return;

    if (lastPos) {
      pendingDx += pos.x - lastPos.x;
      pendingDy += pos.y - lastPos.y;
      lastMoveAt = performance.now();
    }
    lastPos = Cesium.Cartesian2.clone(pos);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  handler.setInputAction(() => {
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

    const inLookMode = updateLookMode(camera, getHeightMeters(camera));
    if (inLookMode) {
      // 1:1 look: radians per pixel, so the world follows the cursor (drag right => the view turns
      // left). No momentum; the camera stops when the (smoothed) pointer does.
      const fovy = camera.frustum?.fovy ?? camera.frustum?.fov ?? 1;
      const radPerPx = fovy / Math.max(1, canvas.clientHeight);
      applyLook(camera, takeX * radPerPx, takeY * radPerPx);
      yawRate = 0;
      pitchRate = 0;
      return;
    }

    const radPerPx = orbitRadiansPerPixel(camera, canvas.clientHeight);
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
