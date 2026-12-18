import * as Cesium from 'cesium';
import { currentAnchors } from './anchor.js';

/**
 * Instruments in the bottom-right corner, one set at a time, picked by where the camera is:
 *  - ground  (Earth, under ~50 m): the compass, plus the heading in words.
 *  - air     (Earth, up to 100 km): flight panel: artificial horizon, heading tape, height above the ground, ground
 *            elevation, climb rate and speed.
 *  - orbit   (Earth, above 100 km), body (settled at the Moon or the Sun) and space (flying between them): one round
 *            locator: a north ring, a marker where the Sun is (and where the Earth is, when away from it), height or
 *            distance with its unit.
 * They cross-fade, with a margin on each boundary so the set does not flicker when you hover at one.
 * The set can be pinned from the small menu, and the units (metric / feet and knots) switched there.
 */
const GROUND_UP_M = 60; // above this (height above the ground) the flight panel takes over from the compass
const GROUND_DOWN_M = 40; // and below this the compass takes it back
const ORBIT_UP_M = 110_000;
const ORBIT_DOWN_M = 90_000;
const TAPE_PX_PER_DEG = 3.2;
const STORE_KEY = 'earth-twin-instruments';
const AU_KM = 149_597_870.7;
const LIGHT_KM_S = 299_792.458;
const FT = 3.28084;

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compassWord = (deg) => POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
const pad3 = (n) => String(Math.round(n) % 360).padStart(3, '0');
const group = (n) => Math.round(n).toLocaleString('en-US');

function load() {
  try {
    return { pin: 'auto', units: 'metric', ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') };
  } catch (e) {
    return { pin: 'auto', units: 'metric' };
  }
}

export function createInstruments(ctx, viewer) {
  const $ = (id) => document.getElementById(id);
  const root = $('instruments');
  if (!root) return null;
  const compass = $('compass-3d');
  const scene = viewer.scene;
  const camera = viewer.camera;
  const prefs = load();
  const save = () => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(prefs));
    } catch (e) {}
  };

  // ---- elements
  const el = {
    chip: $('inst-heading'),
    strip: $('inst-strip'),
    tape: $('inst-tape'),
    tapeBox: $('inst-tape-box'),
    ball: $('inst-ball-canvas'),
    alt: $('inst-alt'),
    elev: $('inst-elev'),
    vs: $('inst-vs'),
    vsArrow: $('inst-vs-arrow'),
    speed: $('inst-speed'),
    orbTitle: $('inst-orb-title'),
    orbValue: $('inst-orb-value'),
    orbSub: $('inst-orb-sub'),
    ring: $('inst-ring'),
    sun: $('inst-sun'),
    earth: $('inst-earth'),
    menuBtn: $('inst-menu-btn'),
    menu: $('inst-menu')
  };

  // ---- the heading tape: labels and ticks from -360 to +720 degrees, so it wraps without a seam
  const tapeCells = [];
  for (let d = -360; d <= 720; d += 5) {
    const major = d % 30 === 0;
    const cell = document.createElement('i');
    cell.style.left = `${(d + 360) * TAPE_PX_PER_DEG}px`;
    cell.className = major ? 'is-major' : d % 10 === 0 ? 'is-mid' : '';
    if (major) {
      const norm = ((d % 360) + 360) % 360;
      const word = norm % 90 === 0 ? POINTS[norm / 22.5] : norm % 45 === 0 ? POINTS[norm / 22.5] : String(norm / 10 | 0);
      cell.textContent = word;
      if (norm === 0) cell.classList.add('is-north');
    }
    tapeCells.push(cell);
  }
  el.tape.replaceChildren(...tapeCells);

  // ---- the horizon ball: a sphere, drawn pixel by pixel (see drawBall)
  const BALL = el.ball.width;
  const ballCtx = el.ball.getContext('2d');
  const ballImage = ballCtx.createImageData(BALL, BALL);
  const ballPx = new Uint8ClampedArray(ballImage.data.buffer);
  // For each pixel of the disc: its direction on the unit sphere in the camera's frame (right, up, ahead).
  const ballDir = new Float32Array(BALL * BALL * 3);
  for (let j = 0; j < BALL; j++) {
    for (let i = 0; i < BALL; i++) {
      const x = ((i + 0.5) / BALL) * 2 - 1;
      const y = 1 - ((j + 0.5) / BALL) * 2;
      const r2 = x * x + y * y;
      const k = (j * BALL + i) * 3;
      if (r2 > 1) {
        ballDir[k + 2] = -2; // outside the ball
        continue;
      }
      ballDir[k] = x;
      ballDir[k + 1] = y;
      ballDir[k + 2] = Math.sqrt(1 - r2);
    }
  }
  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  /**
   * 'up' is where the sky is (straight up from the ground here) and 'east', 'north' the local compass directions, all
   * three as seen in the camera's frame. Each pixel looks in some direction; its angle above the horizon colours it
   * sky or ground (lighter towards the horizon), and lines are drawn at the horizon, every 10 degrees of elevation,
   * and every 30 degrees of bearing, so they curve round the ball and turn with the heading.
   */
  const drawBall = (u, e, n) => {
    for (let q = 0, k = 0; q < ballPx.length; q += 4, k += 3) {
      const c = ballDir[k + 2];
      if (c < -1) {
        ballPx[q + 3] = 0;
        continue;
      }
      const a = ballDir[k];
      const b = ballDir[k + 1];
      const sinLat = a * u[0] + b * u[1] + c * u[2];
      const lat = Math.asin(sinLat > 1 ? 1 : sinLat < -1 ? -1 : sinLat) * 57.29578;
      const az = Math.atan2(a * e[0] + b * e[1] + c * e[2], a * n[0] + b * n[1] + c * n[2]) * 57.29578;
      let r;
      let g;
      let bl;
      if (lat >= 0) {
        const t = Math.pow(Math.min(1, lat / 90), 0.65);
        r = 132 - 110 * t;
        g = 190 - 120 * t;
        bl = 255 - 105 * t;
      } else {
        const t = Math.pow(Math.min(1, -lat / 90), 0.65);
        r = 158 - 104 * t;
        g = 122 - 84 * t;
        bl = 76 - 50 * t;
      }
      const al = Math.abs(lat);
      if (al < 84) {
        // parallels, every 10 degrees
        const dp = Math.abs(((al + 5) % 10) - 5);
        const lp = (1 - smooth(0.25, 0.85, dp)) * 0.5;
        // meridians, every 30 degrees of bearing (closer together towards the poles, so measured along the ground)
        const dm = Math.abs(((az + 375) % 30) - 15);
        const dmAcross = (15 - dm) * Math.cos(lat * 0.0174533);
        const lm = (1 - smooth(0.3, 0.95, dmAcross)) * 0.34 * (1 - smooth(60, 84, al));
        const lines = Math.max(lp, lm);
        r += (255 - r) * lines;
        g += (255 - g) * lines;
        bl += (255 - bl) * lines;
      }
      // the horizon itself, bright and a little thicker
      const h = 1 - smooth(0.4, 1.25, al);
      r += (255 - r) * h;
      g += (255 - g) * h;
      bl += (255 - bl) * h;
      ballPx[q] = r;
      ballPx[q + 1] = g;
      ballPx[q + 2] = bl;
      ballPx[q + 3] = 255;
    }
    ballCtx.putImageData(ballImage, 0, 0);
  };
  const skyV = [0, 0, 0];
  const eastV = [0, 0, 0];
  const northV = [0, 0, 0];
  const eastWC = new Cesium.Cartesian3();
  const northWC = new Cesium.Cartesian3();
  const zAxis = new Cesium.Cartesian3(0, 0, 1);

  // ---- state
  let set = 'ground';
  let shownSet = null;
  let lastAgl = 0;
  let lastAglAt = -1e9;
  let lastHeight = null;
  let lastTime = performance.now();
  let lastPos = null;
  let vs = 0; // m/s, smoothed
  let speed = 0; // m/s over the ground, smoothed
  let lastWrite = 0;
  const written = new Map();
  const write = (node, text) => {
    if (!node || written.get(node) === text) return;
    written.set(node, text);
    node.textContent = text;
  };

  const imperial = () => prefs.units === 'imperial';
  const fmtLength = (m) => {
    if (!Number.isFinite(m)) return '–';
    if (imperial()) {
      const ft = m * FT;
      if (ft < 20_000) return `${group(ft)} ft`;
      const mi = m / 1609.344;
      return mi < 1000 ? `${mi.toFixed(mi < 100 ? 1 : 0)} mi` : `${group(mi)} mi`;
    }
    if (m < 1000) return `${group(m)} m`;
    const km = m / 1000;
    return km < 100 ? `${km.toFixed(km < 10 ? 2 : 1)} km` : `${group(km)} km`;
  };
  const fmtVs = (v) => {
    const a = Math.abs(v);
    if (a < 0.4) return imperial() ? '0 ft/min' : '0 m/s';
    return imperial() ? `${group(a * FT * 60)} ft/min` : `${a < 10 ? a.toFixed(1) : group(a)} m/s`;
  };
  const fmtSpeed = (v) => {
    if (v < 0.6) return '–';
    return imperial() ? `${group(v * 1.943844)} kt` : `${group(v * 3.6)} km/h`;
  };
  const fmtDistanceKm = (km) => {
    // Far away: how long light takes is the natural unit.
    const length = imperial() ? `${group(km * 0.621371)} mi` : `${group(km)} km`;
    if (km < 1_000_000) return { value: length, sub: km > 50_000 ? `${(km / LIGHT_KM_S).toFixed(2)} light-seconds` : '' };
    const au = km / AU_KM;
    const minutes = km / LIGHT_KM_S / 60;
    return { value: `${au.toFixed(au < 10 ? 2 : 1)} AU`, sub: `${minutes.toFixed(minutes < 100 ? 1 : 0)} light-minutes` };
  };

  // ---- which set
  const pick = (agl, height, away) => {
    if (away?.flying) return 'space';
    if (away?.current && away.current !== 'earth') return 'body';
    const pinned = prefs.pin;
    if (pinned === 'ground' || pinned === 'air' || pinned === 'orbit') return pinned;
    if (set === 'ground') return agl > GROUND_UP_M ? (height > ORBIT_UP_M ? 'orbit' : 'air') : 'ground';
    if (set === 'air') return height > ORBIT_UP_M ? 'orbit' : agl < GROUND_DOWN_M ? 'ground' : 'air';
    if (set === 'orbit') return height < ORBIT_DOWN_M ? (agl < GROUND_DOWN_M ? 'ground' : 'air') : 'orbit';
    // arriving from the Moon, the Sun or a flight: from scratch
    return height > ORBIT_UP_M ? 'orbit' : agl > GROUND_UP_M ? 'air' : 'ground';
  };

  // Where something in the sky sits on the round locator: its direction in the camera's frame, nearer the middle the
  // closer to straight ahead; at the rim (and dim) when it is behind. 'R' is the locator's radius in px.
  const rightWC = new Cesium.Cartesian3();
  const upWC = new Cesium.Cartesian3();
  const dirWC = new Cesium.Cartesian3();
  const place = (node, v, R, dimWhenBehind = true) => {
    if (!node) return;
    const x = Cesium.Cartesian3.dot(v, rightWC);
    const y = Cesium.Cartesian3.dot(v, upWC);
    const z = Cesium.Cartesian3.dot(v, dirWC);
    const theta = Math.acos(Math.min(1, Math.max(-1, z))); // angle from straight ahead
    const r = Math.min(1, theta / (Math.PI / 2)) * R;
    const phi = Math.atan2(x, y);
    node.style.transform = `translate(${(Math.sin(phi) * r).toFixed(1)}px, ${(-Math.cos(phi) * r).toFixed(1)}px)`;
    node.classList.toggle('is-behind', dimWhenBehind && z < 0);
  };

  const setSet = (next) => {
    if (next === shownSet) return;
    shownSet = next;
    set = next;
    root.dataset.set = next;
    compass?.classList.toggle('is-away', next !== 'ground');
  };

  const earthDir = new Cesium.Cartesian3();
  const upHere = new Cesium.Cartesian3();
  const update = () => {
    const now = performance.now();
    if (now - lastWrite < 33) return; // ~30 updates a second is plenty for dials
    const dt = Math.max(0.001, (now - lastTime) / 1000);
    lastTime = now;
    lastWrite = now;

    const away = currentAnchors();
    const awayBody = away && (away.flying || away.current !== 'earth');
    const heightE = camera.positionCartographic?.height;
    let agl = lastAgl;
    if (!awayBody && now - lastAglAt > 250) {
      lastAglAt = now;
      try {
        const a = ctx.map?.getHeightAboveGround?.();
        if (Number.isFinite(a)) lastAgl = agl = a;
      } catch (e) {}
    }
    const next = pick(agl, Number.isFinite(heightE) ? heightE : 0, awayBody ? away : null);
    setSet(next);

    // The camera's own frame (used by the heading, the horizon and the locator).
    Cesium.Cartesian3.clone(camera.rightWC, rightWC);
    Cesium.Cartesian3.clone(camera.upWC, upWC);
    Cesium.Cartesian3.clone(camera.directionWC, dirWC);

    const headingDeg = awayBody && away.current !== 'earth' && !away.flying ? away.getBearing() : Cesium.Math.toDegrees(camera.heading);
    const hd = ((headingDeg % 360) + 360) % 360;

    // ---- climb rate and ground speed from how the camera moves (only while on the Earth)
    // After a pause (frames are drawn on demand, so nothing is measured while the view rests) a jump is not speed.
    if (dt > 0.25) {
      lastHeight = null;
      lastPos = null;
      vs = 0;
      speed = 0;
    }
    if (!awayBody && Number.isFinite(heightE)) {
      if (lastHeight !== null) {
        const raw = (heightE - lastHeight) / dt;
        if (Math.abs(raw) < 3000) vs += (raw - vs) * 0.15;
      }
      lastHeight = heightE;
      const p = camera.positionWC;
      if (lastPos) {
        const moved = Cesium.Cartesian3.distance(p, lastPos) / dt;
        const horizontal = Math.sqrt(Math.max(0, moved * moved - vs * vs));
        if (moved < 100_000) speed += (horizontal - speed) * 0.15;
      }
      lastPos = Cesium.Cartesian3.clone(p, lastPos ?? new Cesium.Cartesian3());
    } else {
      lastHeight = null;
      lastPos = null;
      vs = 0;
      speed = 0;
    }

    // ---- the strip (the only instrument on a phone) and the heading chip
    const word = compassWord(hd);
    let stripAlt = '';
    if (next === 'body') stripAlt = fmtLength(away.getHeightAboveGround());
    else if (next === 'space') stripAlt = '';
    else stripAlt = fmtLength(next === 'orbit' ? heightE : agl);
    write(el.strip, `${word} ${pad3(hd)}°${stripAlt ? ` · ${stripAlt}` : ''}`);

    if (next === 'ground') {
      write(el.chip, `${word} ${pad3(hd)}°`);
    } else if (next === 'air') {
      // heading tape
      el.tape.style.transform = `translateX(${(-(hd + 360) * TAPE_PX_PER_DEG).toFixed(1)}px)`;
      write(el.tapeBox, pad3(hd));
      // The ball: where the sky, east and north are in the camera's own frame (from the geometry, not the camera's
      // pitch and roll, so it is right in every view mode: Free rolls the camera).
      Cesium.Cartesian3.normalize(camera.positionWC, upHere);
      Cesium.Cartesian3.cross(zAxis, upHere, eastWC);
      if (Cesium.Cartesian3.magnitudeSquared(eastWC) < 1e-12) Cesium.Cartesian3.fromElements(1, 0, 0, eastWC); // at a pole
      Cesium.Cartesian3.normalize(eastWC, eastWC);
      Cesium.Cartesian3.cross(upHere, eastWC, northWC);
      const toCamera = (v, out) => {
        out[0] = Cesium.Cartesian3.dot(v, rightWC);
        out[1] = Cesium.Cartesian3.dot(v, upWC);
        out[2] = Cesium.Cartesian3.dot(v, dirWC);
      };
      toCamera(upHere, skyV);
      toCamera(eastWC, eastV);
      toCamera(northWC, northV);
      drawBall(skyV, eastV, northV);
      write(el.alt, fmtLength(agl));
      write(el.elev, `Ground ${fmtLength(Math.max(0, (heightE ?? 0) - agl))}`);
      write(el.vs, fmtVs(vs));
      el.vsArrow.dataset.dir = vs > 0.4 ? 'up' : vs < -0.4 ? 'down' : 'level';
      write(el.speed, fmtSpeed(speed));
    } else {
      // the round locator
      const R = 38;
      scene.context.uniformState.sunDirectionWC && place(el.sun, scene.context.uniformState.sunDirectionWC, R);
      el.ring.style.transform = `rotate(${(-hd).toFixed(1)}deg)`;
      if (next === 'orbit') {
        write(el.orbTitle, 'Orbit');
        write(el.orbValue, fmtLength(heightE));
        write(el.orbSub, `Facing ${word} ${pad3(hd)}°`);
        el.earth.hidden = true;
      } else if (next === 'body') {
        const name = away.current === 'moon' ? 'Moon' : away.current === 'sun' ? 'Sun' : away.current;
        write(el.orbTitle, name);
        write(el.orbValue, fmtLength(away.getHeightAboveGround()));
        write(el.orbSub, `Facing ${word} ${pad3(hd)}°`);
        // where the Earth is
        Cesium.Cartesian3.negate(camera.positionWC, earthDir);
        Cesium.Cartesian3.normalize(earthDir, earthDir);
        el.earth.hidden = false;
        place(el.earth, earthDir, R);
      } else {
        // flying between bodies
        Cesium.Cartesian3.negate(camera.positionWC, earthDir);
        const km = Cesium.Cartesian3.magnitude(earthDir) / 1000 - 6371;
        Cesium.Cartesian3.normalize(earthDir, earthDir);
        const d = fmtDistanceKm(Math.max(0, km));
        write(el.orbTitle, 'Earth');
        write(el.orbValue, d.value);
        write(el.orbSub, d.sub || 'in flight');
        el.earth.hidden = false;
        place(el.earth, earthDir, R);
      }
    }
  };

  // ---- the menu
  const refreshMenu = () => {
    for (const b of el.menu.querySelectorAll('[data-pin]')) b.classList.toggle('is-on', b.dataset.pin === prefs.pin);
    for (const b of el.menu.querySelectorAll('[data-units]')) b.classList.toggle('is-on', b.dataset.units === prefs.units);
  };
  refreshMenu();
  el.menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    el.menu.hidden = !el.menu.hidden;
    el.menuBtn.setAttribute('aria-expanded', String(!el.menu.hidden));
  });
  el.menu.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.pin) prefs.pin = b.dataset.pin;
    if (b.dataset.units) prefs.units = b.dataset.units;
    save();
    refreshMenu();
    written.clear();
    lastWrite = 0;
    update();
  });
  const closeMenu = (e) => {
    if (!el.menu.hidden && !root.contains(e.target)) {
      el.menu.hidden = true;
      el.menuBtn.setAttribute('aria-expanded', 'false');
    }
  };
  document.addEventListener('pointerdown', closeMenu);

  // Clicking the locator or the strip faces north, like the compass.
  const faceNorth = () => ctx.map?.flyTo?.({ bearing: 0, duration: 0.8 });
  $('inst-orbit')?.addEventListener('click', faceNorth);
  el.strip.addEventListener('click', faceNorth);

  setSet('ground');
  update();

  return {
    update,
    /** For checking: the set now shown, and the pin. */
    state: () => ({ set, pin: prefs.pin, units: prefs.units }),
    destroy() {
      document.removeEventListener('pointerdown', closeMenu);
    }
  };
}
