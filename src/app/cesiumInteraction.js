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

  const onWheel = (event) => {
    event.preventDefault();
    applyWheelZoom(viewer, -event.deltaY);
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });

  let dragging = false;
  let lastPos = null;

  // Target pointer velocity (px/s).
  let targetVx = 0;
  let targetVy = 0;

  // Target angular velocity (rad/s), derived from pointer velocity and height scaling.
  let targetYawRate = 0;
  let targetPitchRate = 0;

  // Smoothed angular velocity (rad/s) we actually apply.
  let yawRate = 0;
  let pitchRate = 0;

  // Tuning (frame-rate independent)
  const baseSensitivity = 0.0026; // radians per (pixel/sec) at reference height
  const dampingPerSecond = 7.0; // higher = stops sooner
  const followPerSecond = 16.0; // higher = tighter follow while dragging
  const maxRate = 8.0; // rad/s safety cap against event spikes
  const settleMoveMs = 60; // if mouse stops moving while held, target goes to 0

  const lerp = (a, b, t) => a + (b - a) * t;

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
  const expSmoothing = (perSecond, dtSec) => 1 - Math.exp(-perSecond * dtSec);

  const getHeightMeters = (camera) => {
    const h = camera?.positionCartographic?.height;
    if (Number.isFinite(h)) return h;
    try {
      return Cesium.Cartographic.fromCartesian(camera.position).height;
    } catch (e) {
      return undefined;
    }
  };

  const heightScaledSensitivity = (camera) => {
    // Slow down as we zoom in (lower camera height), speed up slightly when far out.
    const h = getHeightMeters(camera);
    if (!Number.isFinite(h)) return baseSensitivity;

    const refH = 32_000_000; // meters: around where baseSensitivity feels right
    const t = Math.max(0, h / refH);
    const scale = clamp(Math.pow(t, 0.85), 0.0002, 1.15);
    return baseSensitivity * scale;
  };

  let lastMoveAt = 0;
  let lastMoveTime = 0;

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
    targetVx = 0;
    targetVy = 0;
    targetYawRate = 0;
    targetPitchRate = 0;
    lastMoveTime = performance.now();
    lastMoveAt = lastMoveTime;
  }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

  handler.setInputAction((movement) => {
    if (!dragging) return;
    const pos = movement?.endPosition;
    if (!pos) return;

    if (lastPos) {
      // Track mouse velocity (px/s) instead of absolute position or per-event delta.
      const now = performance.now();
      const dtMs = Math.max(1, now - lastMoveTime);
      const dx = pos.x - lastPos.x;
      const dy = pos.y - lastPos.y;

      pendingDx += dx;
      pendingDy += dy;
      targetVx = dx / (dtMs / 1000);
      targetVy = dy / (dtMs / 1000);
      lastMoveTime = now;
      lastMoveAt = now;
    }
    lastPos = Cesium.Cartesian2.clone(pos);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  handler.setInputAction(() => {
    dragging = false;
    lastPos = null;
    targetVx = 0;
    targetVy = 0;
    targetYawRate = 0;
    targetPitchRate = 0;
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

    // If the user is holding LMB but stopped moving, stop feeding non-zero targets.
    if (dragging && now - lastMoveAt > settleMoveMs) {
      targetVx = 0;
      targetVy = 0;
    }

    const inLookMode = updateLookMode(camera, getHeightMeters(camera));
    if (inLookMode) {
      // Direct 1:1 look: radians per pixel, so the world follows the cursor (drag right => the
      // view turns left). No momentum; the camera stops when the pointer does.
      const fovy = camera.frustum?.fovy ?? camera.frustum?.fov ?? 1;
      const radPerPx = fovy / Math.max(1, canvas.clientHeight);
      applyLook(camera, pendingDx * radPerPx, pendingDy * radPerPx);
      pendingDx = 0;
      pendingDy = 0;
      yawRate = 0;
      pitchRate = 0;
      return;
    } else {
      pendingDx = 0;
      pendingDy = 0;
      const sensitivity = heightScaledSensitivity(camera);
      targetYawRate = clamp(-targetVx * sensitivity, -maxRate, maxRate);
      targetPitchRate = clamp(-targetVy * sensitivity, -maxRate, maxRate);
    }

    const followT = expSmoothing(followPerSecond, dtSec);
    yawRate = lerp(yawRate, targetYawRate, followT);
    pitchRate = lerp(pitchRate, targetPitchRate, followT);

    // Exponential damping for consistent feel across frame rates.
    const damp = Math.exp(-dampingPerSecond * dtSec);
    yawRate *= damp;
    pitchRate *= damp;

    if (Math.abs(yawRate) < 1e-5) yawRate = 0;
    if (Math.abs(pitchRate) < 1e-5) pitchRate = 0;

    // Integrate angular velocity => angle per frame. Allow infinite stacking by never clamping angles.
    const yaw = yawRate * dtSec;
    const pitch = pitchRate * dtSec;
    applyRotation(camera, yaw, pitch);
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
