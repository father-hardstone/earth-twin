import * as Cesium from 'cesium';

/**
 * Anchoring the camera to a body: the Earth (the app's own controls), the Moon or the Sun.
 *
 * Anchored to the Moon or the Sun, the camera is kept in that body's own frame: it goes along as the body moves, and
 * dragging turns you around the body, the wheel brings you closer or further, right-drag (or any drag when low) looks
 * around, and W A S D / Q E fly over its surface (Shift: faster). On the Moon you can come down to standing height and
 * look up at the Earth.
 *
 * Flights between bodies keep their target in view and close the distance on a logarithmic scale, so a trip of a few
 * hundred thousand or 150 million kilometres reads the same way.
 */
// Kept on the page, not in this module: during development a reloaded module can exist twice, and every part of the
// app must agree on where the camera is.
const shared = (globalThis.__earthTwinAnchor ??= { away: false, api: null });
/** True while the camera belongs to the Moon or the Sun: the Earth's own controls stand aside. */
export const isAwayFromEarth = () => shared.away;
/** The anchors (for the map adapter: the panel, compass and buttons follow the body you are with). */
export const currentAnchors = () => shared.api;

const EARTH_RADIUS_M = 6378137;
const LEVEL_BELOW_M = 60_000; // under this height the horizon is kept level, and a drag looks around
const EYE_M = 1.8;

const v3 = () => new Cesium.Cartesian3();
const slerp = (a, b, t, out) => {
  const d = Math.min(1, Math.max(-1, Cesium.Cartesian3.dot(a, b)));
  const th = Math.acos(d);
  if (th < 1e-6) return Cesium.Cartesian3.clone(b, out);
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s;
  const wb = Math.sin(t * th) / s;
  out.x = a.x * wa + b.x * wb;
  out.y = a.y * wa + b.y * wb;
  out.z = a.z * wa + b.z * wb;
  return Cesium.Cartesian3.normalize(out, out);
};
const ease = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const smooth = (a, b, x) => ease(Math.min(1, Math.max(0, (x - a) / (b - a))));
const rotate = (v, axis, angle, out) => {
  const q = Cesium.Quaternion.fromAxisAngle(axis, angle, new Cesium.Quaternion());
  return Cesium.Matrix3.multiplyByVector(Cesium.Matrix3.fromQuaternion(q, new Cesium.Matrix3()), v, out);
};

/**
 * @param bodies { moon: { center, rotation, radius, groundHeight(dirLocal) }, sun: { center, rotation, radius } }
 *        center: Cartesian3 (world), rotation: Matrix3 (body frame -> world); read every frame.
 */
export function createAnchors(viewer, bodies) {
  const scene = viewer.scene;
  const camera = viewer.camera;
  const canvas = scene.canvas;
  camera.frustum.far = 1e12; // the Sun is 1.5e11 m away
  let current = 'earth';
  let flight = null;
  const local = { pos: v3(), dir: v3(), up: v3() }; // camera in the body's frame
  const listeners = new Set();
  const notify = () => listeners.forEach((f) => f(current));

  const groundOf = (name, dirLocal) => (name === 'moon' ? bodies.moon.surfaceHeight(dirLocal) : 0);
  const MAX_SUN_RANGE_M = 9_999_999_000;
  const minAbove = (name) => (name === 'moon' ? EYE_M : bodies.sun.radius * 0.45);
  const rotationOf = (name) => (name === 'earth' ? Cesium.Matrix3.IDENTITY : bodies[name].rotation);
  const centerOf = (name) => (name === 'earth' ? Cesium.Cartesian3.ZERO : bodies[name].center);
  const radiusOf = (name) => (name === 'earth' ? EARTH_RADIUS_M : bodies[name].radius);

  const toWorld = (name, l, out) => {
    const r = rotationOf(name);
    Cesium.Matrix3.multiplyByVector(r, l.pos, out.pos);
    Cesium.Cartesian3.add(out.pos, centerOf(name), out.pos);
    Cesium.Matrix3.multiplyByVector(r, l.dir, out.dir);
    Cesium.Matrix3.multiplyByVector(r, l.up, out.up);
    return out;
  };
  const toLocal = (name, w, out) => {
    const rt = Cesium.Matrix3.transpose(rotationOf(name), new Cesium.Matrix3());
    Cesium.Matrix3.multiplyByVector(rt, Cesium.Cartesian3.subtract(w.pos, centerOf(name), v3()), out.pos);
    Cesium.Matrix3.multiplyByVector(rt, w.dir, out.dir);
    Cesium.Matrix3.multiplyByVector(rt, w.up, out.up);
    return out;
  };
  const cameraPose = () => ({
    pos: Cesium.Cartesian3.clone(camera.positionWC),
    dir: Cesium.Cartesian3.clone(camera.directionWC),
    up: Cesium.Cartesian3.clone(camera.upWC)
  });
  // Set directly: camera.setView turns direction and up into heading, pitch and roll measured on the Earth and back,
  // which loses "up" when looking along a line through the Earth (as at the Sun) and flipped the picture.
  const place = (w) => {
    if (!Cesium.Matrix4.equals(camera.transform, Cesium.Matrix4.IDENTITY)) camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    Cesium.Cartesian3.clone(w.pos, camera.position);
    Cesium.Cartesian3.normalize(w.dir, camera.direction);
    Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(w.dir, w.up, camera.right), camera.right);
    Cesium.Cartesian3.cross(camera.right, camera.direction, camera.up);
  };
  const aboveGround = () => {
    const r = Cesium.Cartesian3.magnitude(local.pos);
    const d = Cesium.Cartesian3.normalize(local.pos, v3());
    return r - radiusOf(current) - groundOf(current, d);
  };

  // Keep the horizon level near the surface; keep the frame orthonormal always.
  const tidy = () => {
    Cesium.Cartesian3.normalize(local.dir, local.dir);
    const n = Cesium.Cartesian3.normalize(local.pos, v3());
    // Level the horizon only when there is one in view: looking (nearly) straight down, "up" comes from the heading,
    // and levelling would spin the picture round.
    const low = aboveGround() < LEVEL_BELOW_M && Math.abs(Cesium.Cartesian3.dot(local.dir, n)) < 0.97;
    const wantUp = low ? n : local.up;
    const up = Cesium.Cartesian3.subtract(wantUp, Cesium.Cartesian3.multiplyByScalar(local.dir, Cesium.Cartesian3.dot(wantUp, local.dir), v3()), v3());
    if (Cesium.Cartesian3.magnitude(up) > 1e-6) Cesium.Cartesian3.normalize(up, local.up);
  };
  const clampHeight = () => {
    const d = Cesium.Cartesian3.normalize(local.pos, v3());
    const floor = radiusOf(current) + groundOf(current, d) + minAbove(current);
    if (Cesium.Cartesian3.magnitude(local.pos) < floor) Cesium.Cartesian3.multiplyByScalar(d, floor, local.pos);
  };

  // ---------------------------------------------------------------- input (only while anchored away)
  const pointer = { down: false, look: false, x: 0, y: 0 };
  const pending = { orbitX: 0, orbitY: 0, lookX: 0, lookY: 0, swingX: 0, swingY: 0, zoom: 0 };
  const keys = {};
  const pxAngle = () => (camera.frustum.fovy || 1) / Math.max(1, canvas.height / scene.pixelRatio);
  const onDown = (e) => {
    if (!shared.away || flight) return;
    pointer.down = true;
    pointer.look = e.button === 2 || e.button === 1 || e.ctrlKey;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  };
  const onMove = (e) => {
    if (!pointer.down || !shared.away) return;
    const dx = e.clientX - pointer.x;
    const dy = e.clientY - pointer.y;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    if (inLookMode()) {
      pending.lookX += dx; // low and looking ahead: turn your head, as on the Earth
      pending.lookY += dy;
    } else if (pointer.look) {
      pending.swingX += dx; // as on the Earth: swing around the spot in the middle, changing tilt and heading
      pending.swingY += dy;
    } else {
      pending.orbitX += dx;
      pending.orbitY += dy;
    }
  };
  // As on the Earth: below 20 km, looking ahead (above -25 degrees) a drag turns your head; looking down (below -45)
  // it moves you over the ground again.
  let lookMode = false;
  const inLookMode = () => {
    const n = Cesium.Cartesian3.normalize(local.pos, v3());
    const pitch = Math.asin(Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(local.dir, n))));
    if (aboveGround() > 20_000) lookMode = false;
    else if (lookMode && pitch < -0.785) lookMode = false;
    else if (!lookMode && pitch > -0.436) lookMode = true;
    return lookMode;
  };
  const onUp = () => {
    pointer.down = false;
  };
  const onWheel = (e) => {
    if (!shared.away || flight) return;
    e.preventDefault();
    pending.zoom += Math.sign(-e.deltaY) * Math.min(2.5, Math.max(0.35, Math.abs(e.deltaY) / 120));
  };
  const onKey = (e) => {
    if (e.target?.closest?.('input, textarea, [contenteditable]')) return;
    keys[e.key.toLowerCase()] = e.type === 'keydown';
    keys.shift = e.shiftKey;
  };
  canvas.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', (e) => shared.away && e.preventDefault());
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);

  const steer = (dt) => {
    const n = Cesium.Cartesian3.normalize(local.pos, v3());
    const above = aboveGround();
    const R = Cesium.Cartesian3.magnitude(local.pos);
    // Smoothly: a share of what is pending each frame.
    const take = 1 - Math.exp(-dt / 0.09);
    const ox = pending.orbitX * take;
    const oy = pending.orbitY * take;
    const lx = pending.lookX * take;
    const ly = pending.lookY * take;
    const sx = pending.swingX * take;
    const sy = pending.swingY * take;
    pending.swingX -= sx;
    pending.swingY -= sy;
    const zm = pending.zoom * (1 - Math.exp(-dt / 0.12));
    pending.orbitX -= ox;
    pending.orbitY -= oy;
    pending.lookX -= lx;
    pending.lookY -= ly;
    pending.zoom -= zm;

    // Orbit: turn the camera around the body's centre, so the ground under the cursor follows it.
    if (ox || oy) {
      // The angle one pixel covers at the ground, over the body's radius: the ground under the cursor follows it.
      const sinDown = Math.min(1, Math.max(0.35, -Cesium.Cartesian3.dot(local.dir, n)));
      const k = (pxAngle() * Math.max(2, above) / sinDown) / R;
      const right = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(local.dir, local.up, v3()), v3());
      for (const [axis, angle] of [[local.up, -ox * k], [right, -oy * k]]) {
        const a = Cesium.Cartesian3.clone(axis);
        rotate(local.pos, a, angle, local.pos);
        rotate(local.dir, a, angle, local.dir);
        rotate(local.up, a, angle, local.up);
      }
    }
    // Look around: turn about yourself (heading about the local vertical, then pitch).
    if (lx || ly) {
      const a = pxAngle();
      rotate(local.dir, n, -lx * a, local.dir);
      rotate(local.up, n, -lx * a, local.up);
      const right = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(local.dir, local.up, v3()), v3());
      const pitched = rotate(local.dir, right, -ly * a, v3());
      if (Math.abs(Cesium.Cartesian3.dot(pitched, n)) < 0.995) {
        Cesium.Cartesian3.clone(pitched, local.dir);
        rotate(local.up, right, -ly * a, local.up);
      }
    }
    // Swing: heading and tilt around the point in the middle of the screen, at the same distance.
    if (sx || sy) {
      const view = getView();
      view.heading += sx * 0.006;
      view.pitch = Math.min(-0.02, Math.max(-Math.PI / 2 + 0.01, view.pitch + sy * 0.004));
      putView(view);
    }
    // Zoom: towards the point in the middle of the screen, in proportion to its distance (as on the Earth).
    if (zm) {
      const view = getView();
      view.range = Math.max(minAbove(current) * 2, view.range * Math.exp(-0.16 * zm));
      putView(view);
    }
    // Keys: fly over the surface, speed in proportion to height.
    const fwd = (keys.w ? 1 : 0) - (keys.s ? 1 : 0);
    const side = (keys.d ? 1 : 0) - (keys.a ? 1 : 0);
    const lift = (keys.e ? 1 : 0) - (keys.q ? 1 : 0);
    if (fwd || side || lift) {
      const speed = Math.max(4, above * 0.6) * (keys.shift ? 5 : 1) * dt;
      const ahead = Cesium.Cartesian3.subtract(local.dir, Cesium.Cartesian3.multiplyByScalar(n, Cesium.Cartesian3.dot(local.dir, n), v3()), v3());
      if (Cesium.Cartesian3.magnitude(ahead) < 1e-6) Cesium.Cartesian3.clone(local.up, ahead);
      Cesium.Cartesian3.normalize(ahead, ahead);
      const right = Cesium.Cartesian3.cross(ahead, n, v3());
      const move = v3();
      Cesium.Cartesian3.multiplyByScalar(ahead, fwd * speed, move);
      Cesium.Cartesian3.add(move, Cesium.Cartesian3.multiplyByScalar(right, side * speed, v3()), move);
      Cesium.Cartesian3.add(move, Cesium.Cartesian3.multiplyByScalar(n, lift * speed, v3()), move);
      const before = Cesium.Cartesian3.normalize(local.pos, v3());
      Cesium.Cartesian3.add(local.pos, move, local.pos);
      // Moving over a sphere turns "down": turn the view with it, so the horizon stays where it was.
      const after = Cesium.Cartesian3.normalize(local.pos, v3());
      const axis = Cesium.Cartesian3.cross(before, after, v3());
      const s = Cesium.Cartesian3.magnitude(axis);
      if (s > 1e-12) {
        Cesium.Cartesian3.divideByScalar(axis, s, axis);
        const ang = Math.asin(Math.min(1, s));
        rotate(local.dir, axis, ang, local.dir);
        rotate(local.up, axis, ang, local.up);
      }
    }
    clampHeight();
    tidy();
  };

  // ---------------------------------------------------------------- the view, as the panel sees it
  // Same terms as on the Earth: the point in the middle of the screen (latitude and longitude on the body), how far
  // it is, and the heading and pitch you look at it with.
  const enuAt = (point) => {
    const up = Cesium.Cartesian3.normalize(point, v3());
    let east = Cesium.Cartesian3.cross(Cesium.Cartesian3.UNIT_Z, up, v3());
    if (Cesium.Cartesian3.magnitude(east) < 1e-9) east = Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_X);
    Cesium.Cartesian3.normalize(east, east);
    return { up, east, north: Cesium.Cartesian3.cross(up, east, v3()) };
  };
  const surfaceRadius = (d) => radiusOf(current) + groundOf(current, d);
  const getView = () => {
    const P = local.pos;
    const D = local.dir;
    const sub = Cesium.Cartesian3.normalize(P, v3());
    const Rs = surfaceRadius(sub);
    const b = Cesium.Cartesian3.dot(P, D);
    const disc = b * b - (Cesium.Cartesian3.dot(P, P) - Rs * Rs);
    let point;
    let range;
    if (disc > 0 && -b - Math.sqrt(disc) > 0) {
      range = -b - Math.sqrt(disc);
      point = Cesium.Cartesian3.add(P, Cesium.Cartesian3.multiplyByScalar(D, range, v3()), v3());
    } else {
      point = Cesium.Cartesian3.multiplyByScalar(sub, Rs, v3());
      range = Math.max(1, Cesium.Cartesian3.magnitude(P) - Rs);
    }
    const { up, east, north } = enuAt(point);
    return {
      point,
      range,
      lat: Cesium.Math.toDegrees(Math.asin(Math.max(-1, Math.min(1, up.z)))),
      lng: Cesium.Math.toDegrees(Math.atan2(up.y, up.x)),
      // Looking nearly straight down, the heading is where the top of the screen points.
      heading: Math.abs(Cesium.Cartesian3.dot(D, up)) > 0.995
        ? Math.atan2(Cesium.Cartesian3.dot(local.up, east), Cesium.Cartesian3.dot(local.up, north))
        : Math.atan2(Cesium.Cartesian3.dot(D, east), Cesium.Cartesian3.dot(D, north)),
      pitch: Math.asin(Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(D, up))))
    };
  };
  const putView = (view) => {
    if (current === 'sun') view.range = Math.min(view.range, MAX_SUN_RANGE_M); // no further than 9,999,999 km
    view.pitch = Math.min(-0.002, Math.max(-Math.PI / 2 + 0.01, view.pitch));
    const { up, east, north } = enuAt(view.point);
    const cp = Math.cos(view.pitch);
    const dir = v3();
    dir.x = cp * (Math.sin(view.heading) * east.x + Math.cos(view.heading) * north.x) + Math.sin(view.pitch) * up.x;
    dir.y = cp * (Math.sin(view.heading) * east.y + Math.cos(view.heading) * north.y) + Math.sin(view.pitch) * up.y;
    dir.z = cp * (Math.sin(view.heading) * east.z + Math.cos(view.heading) * north.z) + Math.sin(view.pitch) * up.z;
    Cesium.Cartesian3.normalize(dir, dir);
    Cesium.Cartesian3.subtract(view.point, Cesium.Cartesian3.multiplyByScalar(dir, view.range, v3()), local.pos);
    Cesium.Cartesian3.clone(dir, local.dir);
    // "Right" from the heading alone, so looking straight down never leaves the picture without a top.
    const right = v3();
    right.x = Math.cos(view.heading) * east.x - Math.sin(view.heading) * north.x;
    right.y = Math.cos(view.heading) * east.y - Math.sin(view.heading) * north.y;
    right.z = Math.cos(view.heading) * east.z - Math.sin(view.heading) * north.z;
    Cesium.Cartesian3.normalize(right, right);
    Cesium.Cartesian3.cross(right, dir, local.up);
    Cesium.Cartesian3.normalize(local.up, local.up);
    clampHeight();
    tidy();
  };
  // Zoom levels in the body's own size: zoom 2 shows the whole Moon as it shows the whole Earth.
  const zoomToRange = (z) => (20_000_000 / 2 ** z) * (radiusOf(current) / EARTH_RADIUS_M);
  const rangeToZoom = (m) => Math.log2((20_000_000 * (radiusOf(current) / EARTH_RADIUS_M)) / Math.max(1, m));
  /** {center: [lng, lat], zoom, bearing, pitch (0 down .. 90 level)}: what is left out stays. */
  const resolve = (opts) => {
    const now = getView();
    let point = now.point;
    if (Array.isArray(opts.center)) {
      const lng = Cesium.Math.toRadians(Number(opts.center[0]));
      const lat = Cesium.Math.toRadians(Number(opts.center[1]));
      const d = new Cesium.Cartesian3(Math.cos(lat) * Math.cos(lng), Math.cos(lat) * Math.sin(lng), Math.sin(lat));
      point = Cesium.Cartesian3.multiplyByScalar(d, surfaceRadius(d), v3());
    }
    return {
      point,
      range: Number.isFinite(opts.zoom) ? Math.max(minAbove(current) * 2, zoomToRange(opts.zoom)) : now.range,
      heading: Number.isFinite(opts.bearing) ? Cesium.Math.toRadians(opts.bearing) : now.heading,
      pitch: Number.isFinite(opts.pitch) ? Cesium.Math.toRadians(Math.min(89, Math.max(0, opts.pitch)) - 90) : now.pitch
    };
  };
  let turn = null; // a smooth turn to face a point, staying where you are
  let tween = null;
  const advanceTween = () => {
    const t = Math.min(1, (performance.now() - tween.t0) / tween.ms);
    const s = ease(t);
    const a = tween.from;
    const b = tween.to;
    const ra = Cesium.Cartesian3.magnitude(a.point);
    const rb = Cesium.Cartesian3.magnitude(b.point);
    const way = slerp(Cesium.Cartesian3.normalize(a.point, v3()), Cesium.Cartesian3.normalize(b.point, v3()), s, v3());
    let dh = b.heading - a.heading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    // Over a long way, rise and come back down, as a flight over the Earth does.
    const arc = Math.acos(Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(Cesium.Cartesian3.normalize(a.point, v3()), Cesium.Cartesian3.normalize(b.point, v3())))));
    const lift = Math.sin(Math.PI * s) * arc * radiusOf(current) * 0.6;
    putView({
      point: Cesium.Cartesian3.multiplyByScalar(way, ra + (rb - ra) * s, v3()),
      range: Math.exp(Math.log(a.range) + (Math.log(b.range) - Math.log(a.range)) * s) + lift,
      heading: a.heading + dh * s,
      pitch: a.pitch + (b.pitch - a.pitch) * s
    });
    if (t >= 1) tween = null;
  };

  // ---------------------------------------------------------------- flights
  const flyTo = (target, endLocal, seconds) => {
    const start = cameraPose();
    const endWorld = (out) => toWorld(target, endLocal, out);
    const c0 = Cesium.Cartesian3.clone(centerOf(target));
    const e0 = endWorld({ pos: v3(), dir: v3(), up: v3() });
    const d0 = Cesium.Cartesian3.distance(start.pos, c0);
    const d1 = Math.max(1, Cesium.Cartesian3.distance(e0.pos, c0));
    const duration = seconds ?? Cesium.Math.clamp(9 + 3 * Math.log10(Math.max(1, d0 / d1)), 9, 24);
    shared.away = true; // the Earth's controls stand aside for the whole trip
    // Leaving the Earth: first turn on the spot to face where you are going, then travel. Heading off with the target
    // still out of view, the sky would be seen smearing past sideways.
    const turnMs = current === 'earth' && target !== 'earth' ? 2200 : 0;
    const now0 = performance.now();
    flight = { target, start, endLocal, d0, d1, t0: now0 + turnMs, turnT0: now0, turnMs, duration, sameBody: current === target };
    notify();
  };
  const advanceFlight = () => {
    const f = flight;
    const nowMs = performance.now();
    if (f.turnMs) {
      const toT = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(centerOf(f.target), f.start.pos, v3()), v3());
      const faceUp = (dir, up0) => {
        const up = Cesium.Cartesian3.subtract(up0, Cesium.Cartesian3.multiplyByScalar(dir, Cesium.Cartesian3.dot(up0, dir), v3()), v3());
        if (Cesium.Cartesian3.magnitude(up) < 1e-6) Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_Z, up);
        return Cesium.Cartesian3.normalize(up, up);
      };
      if (nowMs < f.t0) {
        const dir = slerp(f.start.dir, toT, ease((nowMs - f.turnT0) / f.turnMs), v3());
        place({ pos: f.start.pos, dir, up: faceUp(dir, f.start.up) });
        return;
      }
      // Turned: the trip starts from here.
      f.start = { pos: f.start.pos, dir: toT, up: faceUp(toT, f.start.up) };
      f.turnMs = 0;
    }
    const t = Math.min(1, (performance.now() - f.t0) / (f.duration * 1000));
    const s = 0.65 * ease(t) + 0.35 * t; // gentler in the middle, so nothing rushes past
    const c = centerOf(f.target);
    const end = toWorld(f.target, f.endLocal, { pos: v3(), dir: v3(), up: v3() });
    const from = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(f.start.pos, c, v3()), v3());
    const to = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(end.pos, c, v3()), v3());
    const way = slerp(from, to, s, v3());
    const dist = Math.exp(Math.log(f.d0) + (Math.log(f.d1) - Math.log(f.d0)) * s);
    const pos = Cesium.Cartesian3.add(c, Cesium.Cartesian3.multiplyByScalar(way, dist, v3()), v3());
    if (f.sameBody) {
      // Round the same body: the whole camera orientation turns as one rotation (the shortest way), so it can never twist
      // or flip, wherever on the body it ends up.
      const quatOf = (pose) => {
        const r = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(pose.dir, pose.up, v3()), v3());
        const u = Cesium.Cartesian3.cross(r, pose.dir, v3());
        const m = Cesium.Matrix3.fromColumnMajorArray([r.x, r.y, r.z, u.x, u.y, u.z, -pose.dir.x, -pose.dir.y, -pose.dir.z], new Cesium.Matrix3());
        return Cesium.Quaternion.fromRotationMatrix(m, new Cesium.Quaternion());
      };
      // The orientation is carried along with the position over the surface (the smallest turn that takes the start's
      // radial direction to the current one, so no pole or roll trouble), and only the difference to the end view is blended.
      const turnBetween = (p, q) => {
        const dot = Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(p, q)));
        let axis = Cesium.Cartesian3.cross(p, q, v3());
        if (Cesium.Cartesian3.magnitude(axis) < 1e-9) axis = Cesium.Cartesian3.cross(p, Math.abs(p.z) < 0.9 ? Cesium.Cartesian3.UNIT_Z : Cesium.Cartesian3.UNIT_X, v3());
        Cesium.Cartesian3.normalize(axis, axis);
        return Cesium.Quaternion.fromAxisAngle(axis, Math.acos(dot), new Cesium.Quaternion());
      };
      if (!f.q0) {
        f.q0 = quatOf(f.start);
        const carriedEnd = turnBetween(from, to);
        f.qRel = Cesium.Quaternion.multiply(Cesium.Quaternion.conjugate(carriedEnd, new Cesium.Quaternion()), quatOf(end), new Cesium.Quaternion());
      }
      const carried = turnBetween(from, way);
      const q = Cesium.Quaternion.multiply(carried, Cesium.Quaternion.slerp(f.q0, f.qRel, s, new Cesium.Quaternion()), new Cesium.Quaternion());
      const m = Cesium.Matrix3.fromQuaternion(q, new Cesium.Matrix3());
      const d = Cesium.Matrix3.getColumn(m, 2, v3());
      place({ pos, dir: Cesium.Cartesian3.negate(d, d), up: Cesium.Matrix3.getColumn(m, 1, v3()) });
    } else {
    // Turn to face the target early, and into the final view late.
    const toTarget = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(c, pos, v3()), v3());
    let dir = slerp(f.start.dir, toTarget, smooth(0, 0.3, t), v3());
    dir = slerp(dir, end.dir, smooth(0.6, 1, t), v3());
    const upGuess = slerp(f.start.up, end.up, s, v3());
    const up = Cesium.Cartesian3.subtract(upGuess, Cesium.Cartesian3.multiplyByScalar(dir, Cesium.Cartesian3.dot(upGuess, dir), v3()), v3());
    Cesium.Cartesian3.normalize(up, up);
    place({ pos, dir, up });
    }
    if (t >= 1) {
      flight = null;
      current = f.target;
      shared.away = current !== 'earth';
      if (shared.away) toLocal(current, cameraPose(), local);
      notify();
    }
  };

  let last = performance.now();
  const removePre = scene.preRender.addEventListener(() => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (flight) {
      advanceFlight();
      return;
    }
    if (current === 'earth') return;
    // Something else started a flight (a button about the Earth): the Earth takes the camera back.
    if (camera._currentFlight) {
      current = 'earth';
      shared.away = false;
      notify();
      return;
    }
    if (tween && (pointer.down || pending.zoom || keys.w || keys.a || keys.s || keys.d)) tween = null; // you took over
    if (turn && pointer.down) turn = null;
    if (turn) {
      // Turn in heading and elevation about the local vertical (never straight through a vector blend, which flips the
      // picture when the two directions are far apart).
      const k = ease(Math.min(1, (performance.now() - turn.t0) / turn.ms));
      const n = Cesium.Cartesian3.normalize(local.pos, v3());
      const ref = Math.abs(n.z) > 0.95 ? Cesium.Cartesian3.UNIT_X : Cesium.Cartesian3.UNIT_Z;
      const e = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(ref, n, v3()), v3());
      const nn = Cesium.Cartesian3.cross(n, e, v3());
      const hOf = (d) => Math.atan2(Cesium.Cartesian3.dot(d, e), Cesium.Cartesian3.dot(d, nn));
      const eh = Math.asin(Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(turn.to, n))));
      const h1 = Math.abs(Cesium.Cartesian3.dot(turn.to, n)) > 0.999 ? turn.h0 : hOf(turn.to);
      let dh = h1 - turn.h0;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      const h = turn.h0 + dh * k;
      const el = turn.e0 + (eh - turn.e0) * k;
      const ce = Math.cos(el);
      local.dir.x = ce * (Math.sin(h) * e.x + Math.cos(h) * nn.x) + Math.sin(el) * n.x;
      local.dir.y = ce * (Math.sin(h) * e.y + Math.cos(h) * nn.y) + Math.sin(el) * n.y;
      local.dir.z = ce * (Math.sin(h) * e.z + Math.cos(h) * nn.z) + Math.sin(el) * n.z;
      Cesium.Cartesian3.normalize(local.dir, local.dir);
      // Up: the local vertical, held square to the view (steady, never flipped).
      const up = Cesium.Cartesian3.subtract(n, Cesium.Cartesian3.multiplyByScalar(local.dir, Cesium.Cartesian3.dot(n, local.dir), v3()), v3());
      if (Cesium.Cartesian3.magnitude(up) > 1e-3) Cesium.Cartesian3.normalize(up, local.up);
      else {
        const u2 = Cesium.Cartesian3.subtract(local.up, Cesium.Cartesian3.multiplyByScalar(local.dir, Cesium.Cartesian3.dot(local.up, local.dir), v3()), v3());
        Cesium.Cartesian3.normalize(u2, local.up);
      }
      if (k >= 1) turn = null;
    } else if (tween) advanceTween();
    else steer(dt);
    place(toWorld(current, local, { pos: v3(), dir: v3(), up: v3() }));
  });

  // Where to stop near each body: its lit side, at a distance where it fills a good part of the view.
  const viewOf = (name) => {
    const rt = Cesium.Matrix3.transpose(rotationOf(name), new Cesium.Matrix3());
    const c = centerOf(name);
    const R = radiusOf(name);
    const camDir = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(camera.positionWC, c, v3()), v3());
    let side;
    if (name === 'sun') {
      side = camDir; // from where you come
    } else {
      // Lit side, a little towards where you come from: a gibbous phase, with relief along the terminator.
      const sunDir = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(bodies.sun.center, c, v3()), v3());
      side = slerp(sunDir, camDir, 0.45, v3());
    }
    const dist = name === 'earth' ? 3.2 * R : name === 'sun' ? 4.5 * R : 3.6 * R;
    const pos = Cesium.Cartesian3.multiplyByScalar(side, dist, v3());
    const dir = Cesium.Cartesian3.negate(side, v3());
    // North of the body roughly up.
    const north = Cesium.Matrix3.getColumn(rotationOf(name), 2, v3());
    const up = Cesium.Cartesian3.subtract(north, Cesium.Cartesian3.multiplyByScalar(dir, Cesium.Cartesian3.dot(north, dir), v3()), v3());
    if (Cesium.Cartesian3.magnitude(up) < 1e-6) Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_Z, up);
    Cesium.Cartesian3.normalize(up, up);
    const world = { pos: Cesium.Cartesian3.add(c, pos, v3()), dir, up };
    return name === 'earth' ? world : toLocal(name, world, { pos: v3(), dir: v3(), up: v3() });
  };

  const api = {
    get current() {
      return current;
    },
    /** The body's name while anchored to it and settled (not flying), for the map adapter. */
    get body() {
      return shared.away && !flight ? current : null;
    },
    getCenter() {
      const v = getView();
      return { lng: v.lng, lat: v.lat };
    },
    getZoom: () => rangeToZoom(getView().range),
    getBearing: () => Cesium.Math.toDegrees(getView().heading),
    getPitch: () => Math.min(90, Math.max(0, Cesium.Math.toDegrees(getView().pitch) + 90)),
    getHeightAboveGround: () => aboveGround(),
    /** As the map's jumpTo / flyTo, on this body. */
    jumpTo(opts = {}) {
      tween = null;
      putView(resolve(opts));
    },
    flyTo(opts = {}) {
      const seconds = Number.isFinite(opts.duration) ? opts.duration : Array.isArray(opts.center) ? 3 : 0.8;
      tween = { from: getView(), to: resolve(opts), t0: performance.now(), ms: Math.max(1, seconds * 1000) };
    },
    get flying() {
      return !!flight;
    },
    /** Fly to the Moon, the Sun or back to the Earth, and anchor there. */
    go(name) {
      if (name !== 'earth' && !bodies[name]) return false;
      flyTo(name, viewOf(name));
      return true;
    },
    /** Turn to face a point in the world (for example the Earth from the Moon), staying where you are. */
    lookAt(world) {
      if (current === 'earth' || flight) return false;
      const rt = Cesium.Matrix3.transpose(rotationOf(current), new Cesium.Matrix3());
      const target = Cesium.Matrix3.multiplyByVector(rt, Cesium.Cartesian3.subtract(world, centerOf(current), v3()), v3());
      Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, local.pos, v3()), local.dir);
      tidy();
      return true;
    },
    /** The body the camera is at, or on its way to. */
    get target() {
      return flight ? flight.target : current;
    },
    /** Turn smoothly to face a point in the world, staying where you are. */
    turnTo(world, seconds = 1.2) {
      if (current === 'earth' || flight) return false;
      const rt = Cesium.Matrix3.transpose(rotationOf(current), new Cesium.Matrix3());
      const target = Cesium.Matrix3.multiplyByVector(rt, Cesium.Cartesian3.subtract(world, centerOf(current), v3()), v3());
      tween = null;
      const n = Cesium.Cartesian3.normalize(local.pos, v3());
      const ref = Math.abs(n.z) > 0.95 ? Cesium.Cartesian3.UNIT_X : Cesium.Cartesian3.UNIT_Z;
      const e = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(ref, n, v3()), v3());
      const nn = Cesium.Cartesian3.cross(n, e, v3());
      const flat = Math.abs(Cesium.Cartesian3.dot(local.dir, n)) > 0.999; // straight down: the heading is where "up" points
      const src = flat ? local.up : local.dir;
      turn = {
        to: Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, local.pos, v3()), v3()),
        h0: Math.atan2(Cesium.Cartesian3.dot(src, e), Cesium.Cartesian3.dot(src, nn)),
        e0: Math.asin(Math.max(-1, Math.min(1, Cesium.Cartesian3.dot(local.dir, n)))),
        t0: performance.now(), ms: seconds * 1000
      };
      return true;
    },
    /**
     * From the Moon, find the Earth. High up: swing round the Moon to where it and the Earth stand side by side in the
     * picture, so the Moon never leaves the view. Low down: turn on the spot to face the Earth over the horizon.
     */
    findEarth() {
      if (current !== 'moon' || flight) return false;
      const c = bodies.moon.center;
      const R = bodies.moon.radius;
      const D = Cesium.Cartesian3.magnitude(local.pos);
      if (D < 2.2 * R) return api.turnTo(Cesium.Cartesian3.ZERO, 1.6);
      const E = Cesium.Cartesian3.normalize(Cesium.Cartesian3.negate(c, v3()), v3()); // Moon -> Earth, world
      // Which side of the Earth line the camera is on now (kept, so the swing is short).
      const now = Cesium.Matrix3.multiplyByVector(rotationOf('moon'), local.pos, v3());
      let U = Cesium.Cartesian3.subtract(now, Cesium.Cartesian3.multiplyByScalar(E, Cesium.Cartesian3.dot(now, E), v3()), v3());
      if (Cesium.Cartesian3.magnitude(U) < 1e-3 * D) U = Cesium.Cartesian3.cross(E, Cesium.Cartesian3.UNIT_Z, v3());
      Cesium.Cartesian3.normalize(U, U);
      const a = Cesium.Math.toRadians(32);
      const off = Cesium.Cartesian3.add(Cesium.Cartesian3.multiplyByScalar(E, -Math.cos(a), v3()), Cesium.Cartesian3.multiplyByScalar(U, Math.sin(a), v3()), v3());
      const pos = Cesium.Cartesian3.add(c, Cesium.Cartesian3.multiplyByScalar(off, D, v3()), v3());
      // Aim between the Moon's centre and the Earth, so both are in the picture.
      const toMoon = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(c, pos, v3()), v3());
      const dir = slerp(toMoon, E, 0.5, v3());
      const north = Cesium.Matrix3.getColumn(rotationOf('moon'), 2, v3());
      const up = Cesium.Cartesian3.subtract(north, Cesium.Cartesian3.multiplyByScalar(dir, Cesium.Cartesian3.dot(north, dir), v3()), v3());
      Cesium.Cartesian3.normalize(up, up);
      flyTo('moon', toLocal('moon', { pos, dir, up }, { pos: v3(), dir: v3(), up: v3() }), 2.8);
      return true;
    },
    /** From the Moon: the Earth over the lunar horizon, seen from the lit side, low over the surface. */
    earthrise() {
      if (current !== 'moon' || flight) return false;
      const c = bodies.moon.center;
      const R = bodies.moon.radius;
      const E = Cesium.Cartesian3.normalize(Cesium.Cartesian3.negate(c, v3()), v3()); // from the Moon towards the Earth
      const U = Cesium.Cartesian3.cross(Cesium.Cartesian3.cross(E, Cesium.Cartesian3.UNIT_Z, v3()), E, v3());
      Cesium.Cartesian3.normalize(U, U);
      const a = Cesium.Math.toRadians(75); // away from the point under the Earth: the Earth stands 15 degrees up
      // Whichever side of the Earth's point is in sunlight.
      const sunDir = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(bodies.sun.center, c, v3()), v3());
      const lit = (u) => Cesium.Cartesian3.dot(Cesium.Cartesian3.add(Cesium.Cartesian3.multiplyByScalar(E, Math.cos(a), v3()), Cesium.Cartesian3.multiplyByScalar(u, Math.sin(a), v3()), v3()), sunDir);
      if (lit(Cesium.Cartesian3.negate(U, v3())) > lit(U)) Cesium.Cartesian3.negate(U, U);
      const radial = Cesium.Cartesian3.add(Cesium.Cartesian3.multiplyByScalar(E, Math.cos(a), v3()), Cesium.Cartesian3.multiplyByScalar(U, Math.sin(a), v3()), v3());
      const pos = Cesium.Cartesian3.add(c, Cesium.Cartesian3.multiplyByScalar(radial, 1.04 * R, v3()), v3());
      const toEarth = Cesium.Cartesian3.normalize(Cesium.Cartesian3.negate(pos, v3()), v3());
      const tilt = Cesium.Math.toRadians(14); // a little down, so the horizon is in the picture
      const dir = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(Cesium.Cartesian3.multiplyByScalar(toEarth, Math.cos(tilt), v3()), Cesium.Cartesian3.multiplyByScalar(radial, Math.sin(tilt), v3()), v3()), v3());
      const up = Cesium.Cartesian3.subtract(radial, Cesium.Cartesian3.multiplyByScalar(dir, Cesium.Cartesian3.dot(radial, dir), v3()), v3());
      Cesium.Cartesian3.normalize(up, up);
      flyTo('moon', toLocal('moon', { pos, dir, up }, { pos: v3(), dir: v3(), up: v3() }), 6);
      return true;
    },
    onChange(f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    destroy() {
      if (shared.api === api) shared.api = null;
      removePre();
      canvas.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    }
  };
  shared.api = api;
  return api;
}
