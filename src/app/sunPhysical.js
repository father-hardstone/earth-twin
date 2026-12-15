import * as Cesium from 'cesium';
import { smoothstep } from './cesiumUtils.js';

/**
 * Physically-motivated Sun, as a human observer in space would see it (not a camera lens flare).
 *
 * - Lens artifacts (diffraction spikes, ghosts, rainbow ring, chromatic fringe) are kept as an
 *   optional layer (u_lens 0..1) so the view reads acceptably to both an eye and a camera.
 * - Blinding disc (0.53 deg) + broad glare with a power-law tail that washes out nearby sky.
 * - Atmospheric refraction near the limb: rays grazing the atmosphere bend ~1 deg, so the Sun
 *   stays visible after it is geometrically below the horizon, vertically squashed, dimmed and
 *   reddened on its lower side, smearing ("melting") into the horizon glow. The upper side stays
 *   white-yellow and brilliant. The limb itself flares where the Sun touches it.
 *
 * Numbers are an approximation tuned for looks, not a ray-traced atmosphere.
 */

const SUN_ANGULAR_RADIUS = 0.00465; // rad (0.2665 deg)
const REFRACTION_AT_LIMB = 0.0192; // rad (~1.1 deg, double-pass from orbit)
// Closer to the planet the limb phenomena fill more of the view, so exaggerate the melt with
// proximity: 1x from 20,000 km out, up to MELT_MAX_GAIN at or below 400 km altitude.
const MELT_FAR_ALT_M = 20_000_000;
const MELT_NEAR_ALT_M = 400_000;
const MELT_MAX_GAIN = 2.5;
function meltGain(altitudeM) {
  const a = Math.max(altitudeM, MELT_NEAR_ALT_M);
  const t = Math.min(1, Math.max(0, (Math.log(MELT_FAR_ALT_M) - Math.log(a)) /
    (Math.log(MELT_FAR_ALT_M) - Math.log(MELT_NEAR_ALT_M))));
  return 1 + (MELT_MAX_GAIN - 1) * t;
}
// How far off-screen (uv) the Sun may be and still light the sky around it. The glow is the air's, not the picture's:
// it must not switch off just because you tilt the view away from the Sun.
const MAX_VIEW_ANGLE_SLACK = 2.5;
const LENS_SLACK = 0.4; // the disc, rays and lens marks belong to the picture

const scratch = {
  sunDir: new Cesium.Cartesian3(),
  nadir: new Cesium.Cartesian3(),
  perp: new Cesium.Cartesian3(),
  probe: new Cesium.Cartesian3(),
  p0: new Cesium.Cartesian2(),
  p1: new Cesium.Cartesian2(),
  pc: new Cesium.Cartesian2(),
  pl: new Cesium.Cartesian2(),
  nUp: new Cesium.Cartesian3(),
  tangent: new Cesium.Cartesian3(),
  limbPt: new Cesium.Cartesian3()
};

function emptyState() {
  return {
    frame: -1,
    sunUv: new Cesium.Cartesian2(-1, -1),
    up: new Cesium.Cartesian2(0, 1),
    // x: apparent elevation above horizon (uv-height units), y: vertical squash,
    // z: overall visibility 0..1, w: uv per radian
    params: new Cesium.Cartesian4(0, 1, 0, 1),
    // x: redness 0..1, y: dimming 0..1, z: near-horizon factor 0..1, w: limb proximity 0..1
    look: new Cesium.Cartesian4(0, 1, 0, 0),
    // planet limb circle in uv space: x,y centre, z radius (height units), w: valid flag
    planet: new Cesium.Cartesian4(0, 0, 0, 0),
    onScreen: 0, // 0..1: disc and lens effects
    sunset: 0, // 0..1: how deep into the sunset palette the sky is (sun within ~10 deg of horizon)
    visible: false
  };
}

function hide(state) {
  state.sunUv.x = -1;
  state.sunUv.y = -1;
  state.params.z = 0;
  state.planet.w = 0;
  state.visible = false;
}

function compute(scene, state) {
  const frame = scene.frameState?.frameNumber ?? -1;
  if (frame === state.frame && frame !== -1) return state;
  state.frame = frame;

  const cam = scene.camera;
  const camPos = cam.positionWC;
  const sunWC = scene.context.uniformState.sunPositionWC;
  const R = scene.globe.ellipsoid.maximumRadius;
  const dist = Cesium.Cartesian3.magnitude(camPos);

  const toSun = Cesium.Cartesian3.subtract(sunWC, camPos, scratch.sunDir);
  const toSunLen = Cesium.Cartesian3.magnitude(toSun);
  if (!Number.isFinite(toSunLen) || toSunLen < 1e-2 || !(dist > 1)) return hide(state), state;
  Cesium.Cartesian3.divideByScalar(toSun, toSunLen, toSun);

  const facing = Cesium.Cartesian3.dot(cam.directionWC, toSun);
  if (facing <= 0.008) return hide(state), state;

  // Angle between nadir (toward planet centre) and the sun; horizon angle from nadir.
  const nadir = Cesium.Cartesian3.negate(camPos, scratch.nadir);
  Cesium.Cartesian3.divideByScalar(nadir, dist, nadir);
  const cosT = Math.min(1, Math.max(-1, Cesium.Cartesian3.dot(nadir, toSun)));
  const theta = Math.acos(cosT);
  const horizon = Math.asin(Math.min(1, R / dist));
  const hGeo = theta - horizon; // >0: geometrically above the solid horizon

  // Refraction: lifts the sun, squashes it vertically near the limb.
  // x = elevation above the point where the sun is fully extinguished (refraction limit).
  // Apparent elevation hApp(x) = x - L0*(1 - e^(-x/hs)); its slope is the vertical squash.
  const gain = meltGain(dist - R);
  const L0 = REFRACTION_AT_LIMB * gain; // scale = L0 keeps the apparent-elevation curve monotonic
  const x = hGeo + L0;
  if (x <= 0) return hide(state), state;
  const decay = Math.exp(-x / L0);
  const hApp = x - L0 * (1 - decay);
  const squash = Math.min(1, Math.max(0.1, 1 - decay));
  const lift = hApp - hGeo; // how far refraction raises the sun above its geometric position

  // Soft fade as the sun sets into the denser atmosphere.
  const setVis = smoothstep(0.0, 0.004 * gain, x);

  const fovy = cam.frustum.fovy ?? cam.frustum.fov;
  const uvPerRad = 1 / (2 * Math.tan(fovy / 2));

  const p0 = Cesium.SceneTransforms.worldToDrawingBufferCoordinates(scene, sunWC, scratch.p0);
  const w = scene.drawingBufferWidth;
  const h = scene.drawingBufferHeight;
  if (!Cesium.defined(p0) || w <= 0 || h <= 0) return hide(state), state;

  const nx = p0.x / w;
  const ny = 1.0 - p0.y / h; // same convention as the legacy lens stage
  const slack = MAX_VIEW_ANGLE_SLACK;
  if (nx < -slack || nx > 1 + slack || ny < -slack || ny > 1 + slack) return hide(state), state;

  // "Up" (away from the planet) at the sun's screen position: nudge the sun direction away
  // from nadir and see where it lands on screen.
  const nadirPerp = Cesium.Cartesian3.multiplyByScalar(toSun, cosT, scratch.perp);
  Cesium.Cartesian3.subtract(nadir, nadirPerp, nadirPerp);
  const perpLen = Cesium.Cartesian3.magnitude(nadirPerp);
  let upx = 0;
  let upy = 1;
  if (perpLen > 1e-6) {
    Cesium.Cartesian3.divideByScalar(nadirPerp, -perpLen, nadirPerp); // away from planet
    const eps = 0.01;
    const probe = Cesium.Cartesian3.multiplyByScalar(toSun, Math.cos(eps), scratch.probe);
    Cesium.Cartesian3.add(
      probe,
      Cesium.Cartesian3.multiplyByScalar(nadirPerp, Math.sin(eps), new Cesium.Cartesian3()),
      probe
    );
    Cesium.Cartesian3.multiplyByScalar(probe, 1e9, probe);
    Cesium.Cartesian3.add(camPos, probe, probe);
    const p1 = Cesium.SceneTransforms.worldToDrawingBufferCoordinates(scene, probe, scratch.p1);
    if (Cesium.defined(p1)) {
      // pixel-space direction (aspect-correct), y flipped to match the uv convention
      upx = p1.x - p0.x;
      upy = -(p1.y - p0.y);
      const l = Math.hypot(upx, upy);
      if (l > 1e-6) {
        upx /= l;
        upy /= l;
      } else {
        upx = 0;
        upy = 1;
      }
    }
  }

  // Looks: lower/limb-grazing sun is redder and dimmer.
  const nearHorizon = 1 - smoothstep(0.0, 0.03 * gain, hApp); // within ~1.7 deg (x gain) of horizon
  const redness = nearHorizon;
  const dimming = 0.35 + 0.65 * smoothstep(0.0, 0.02 * gain, hApp);

  // Planet limb as a screen-space circle (so the horizon is curved, not a straight line).
  // Centre = projected planet centre; radius = distance to the tangent point on the sun side.
  state.planet.w = 0;
  if (dist > R * 1.02) {
    const aspectRatio = w / h;
    const nUp = Cesium.Cartesian3.negate(nadir, scratch.nUp);
    const e = Cesium.Cartesian3.multiplyByScalar(nUp, Cesium.Cartesian3.dot(toSun, nUp), scratch.tangent);
    Cesium.Cartesian3.subtract(toSun, e, e);
    const eLen = Cesium.Cartesian3.magnitude(e);
    const pc = Cesium.SceneTransforms.worldToDrawingBufferCoordinates(scene, Cesium.Cartesian3.ZERO, scratch.pc);
    if (eLen > 1e-6 && Cesium.defined(pc)) {
      Cesium.Cartesian3.divideByScalar(e, eLen, e);
      const ratio = R / dist;
      const pt = Cesium.Cartesian3.multiplyByScalar(nUp, ratio, scratch.limbPt);
      Cesium.Cartesian3.add(pt, Cesium.Cartesian3.multiplyByScalar(e, Math.sqrt(1 - ratio * ratio), new Cesium.Cartesian3()), pt);
      Cesium.Cartesian3.multiplyByScalar(pt, R, pt);
      const pl = Cesium.SceneTransforms.worldToDrawingBufferCoordinates(scene, pt, scratch.pl);
      if (Cesium.defined(pl)) {
        const cx = pc.x / w;
        const cy = 1.0 - pc.y / h;
        const lx = pl.x / w;
        const ly = 1.0 - pl.y / h;
        state.planet.x = cx;
        state.planet.y = cy;
        state.planet.z = Math.hypot((lx - cx) * aspectRatio, ly - cy);
        state.planet.w = state.planet.z > 1e-4 ? 1 : 0;
      }
    }
  }
  // Limb effects only matter when the sun is within a few degrees of the limb.
  const limbProximity = 1 - smoothstep(0.0, 0.06 * gain, hApp);

  const edge = (v, k) => smoothstep(-k, -0.05, v) * smoothstep(1 + k, 1 + 0.05, v);
  const onScreen = edge(nx, LENS_SLACK) * edge(ny, LENS_SLACK);
  const inReach = edge(nx, slack) * edge(ny, slack);

  // Draw the sun at its APPARENT position: raised away from the planet by the refraction lift. The direction is turned
  // in 3D and then projected; adding the lift on screen is wrong away from the middle and left the Sun floating.
  state.sunUv.x = nx;
  state.sunUv.y = ny;
  if (perpLen > 1e-6 && lift > 1e-7) {
    const seen = Cesium.Cartesian3.multiplyByScalar(toSun, Math.cos(lift), scratch.probe);
    Cesium.Cartesian3.add(seen, Cesium.Cartesian3.multiplyByScalar(nadirPerp, Math.sin(lift), new Cesium.Cartesian3()), seen);
    Cesium.Cartesian3.multiplyByScalar(seen, 1e9, seen);
    Cesium.Cartesian3.add(camPos, seen, seen);
    const p2 = Cesium.SceneTransforms.worldToDrawingBufferCoordinates(scene, seen, scratch.p1);
    if (Cesium.defined(p2)) {
      state.sunUv.x = p2.x / w;
      state.sunUv.y = 1.0 - p2.y / h;
    }
  }
  state.up.x = upx;
  state.up.y = upy;
  state.params.x = hApp * uvPerRad;
  state.params.y = squash;
  // Near the Sun its own body (sunBody.js) is what you see: the glare, made for seeing it from 150 million km, fades.
  const nearSun = smoothstep(8e10, 1.2e11, toSunLen); // the same range sunBody.js fades in over
  state.params.z = setVis * inReach * Math.min(1, facing * 1.15) * (scene.sunCloudTransmit ?? 1) * nearSun;
  state.onScreen = onScreen;
  state.params.w = uvPerRad;
  state.look.x = redness;
  state.look.y = dimming;
  state.look.z = nearHorizon;
  state.look.w = limbProximity;
  state.sunset = 1 - smoothstep(0.0, 0.17, hApp);
  state.visible = state.params.z > 0.0001;
  return state;
}

const FRAGMENT = `
  uniform sampler2D colorTexture;
  uniform sampler2D depthTexture;
  uniform vec2 u_sunUv;
  uniform vec2 u_up;
  uniform vec4 u_params; // x: apparent elevation (uv), y: squash, z: visibility, w: uv/rad
  uniform vec4 u_look;   // x: redness, y: dimming, z: near-horizon, w: limb proximity
  uniform vec4 u_planet; // xy: limb circle centre (uv), z: radius (height units), w: valid
  uniform float u_aspect;
  uniform float u_discRadius; // uv-height units
  uniform float u_sunset;     // 0..1 sunset palette strength (sun near the horizon)
  uniform float u_paint;      // 1 = paint a fake sunset sky/warm tint; 0 = the real scattering atmosphere does it
  uniform float u_near;       // 1 = close enough that terrain fills the view (no colour fringe), 0 = far
  uniform float u_atmo;       // 0 = in space, 1 = at the surface (inside the air)
  uniform float u_lens;       // 0 = pure eye view, 1 = full camera lens artifacts
  uniform float u_time;
  uniform float u_heading;
  uniform float u_onScreen;   // the disc, rays and lens marks fade as the Sun leaves the picture
  in vec2 v_textureCoordinates;

  const float PI6 = 0.52359878; // 30 degrees between the main rays

  // Smooth outlines against the sky (planet edge, mountain ridges): a pixel is either ground or sky, which makes
  // stair-steps, so blend the pixels right at the border. Everything else is left untouched and sharp.
  vec4 smoothOutline(ivec2 p) {
    vec4 c = texelFetch(colorTexture, p, 0);
    ivec2 hi = textureSize(colorTexture, 0) - 1;
    bool sky = texelFetch(depthTexture, p, 0).r > 0.99999;
    bool edge = false;
    for (int i = 0; i < 4; i++) {
      ivec2 o = ivec2(i < 2 ? i * 2 - 1 : 0, i < 2 ? 0 : i * 2 - 5);
      edge = edge || ((texelFetch(depthTexture, clamp(p + o, ivec2(0), hi), 0).r > 0.99999) != sky);
    }
    if (!edge) return c;
    vec4 sum = vec4(0.0);
    float ws = 0.0;
    for (int y = -2; y <= 2; y++) {
      for (int x = -2; x <= 2; x++) {
        float w = exp(-float(x * x + y * y) * 0.55);
        sum += texelFetch(colorTexture, clamp(p + ivec2(x, y), ivec2(0), hi), 0) * w;
        ws += w;
      }
    }
    return sum / ws;
  }

  // Share of the Sun's disc with open sky behind it: hills, buildings, trees and the planet itself hide it, partly or
  // wholly, wherever they really are in the picture.
  float sunOpen(float rUv) {
    vec2 size = vec2(textureSize(depthTexture, 0));
    float rpx = max(rUv * size.y, 1.5);
    float open = 0.0;
    float n = 0.0;
    for (int i = 0; i < 16; i++) {
      float a = float(i) * 2.3999632;
      vec2 p = u_sunUv + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 16.0) * rpx / size;
      if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) continue;
      open += texture(depthTexture, p).r > 0.99999 ? 1.0 : 0.0;
      n += 1.0;
    }
    return n > 0.0 ? open / n : 1.0;
  }

  float hash(float n) { return fract(sin(n * 91.345) * 47453.5453); }
  float ringNoise(float t, float n) { // smooth noise around a circle, t in turns, n cells
    float x = fract(t) * n;
    float i = floor(x);
    float f = fract(x);
    return mix(hash(mod(i, n) + n), hash(mod(i + 1.0, n) + n), f * f * (3.0 - 2.0 * f));
  }

  // Star rays: like a real lens's diffraction spikes they are hair-thin lines of nearly constant width that taper off,
  // none quite as long or bright as the next, with red reaching a little further than blue, over a haze of very fine
  // uneven streaks.
  vec3 starRays(vec2 d, float th) {
    float dist = length(d);
    float px = 1.0 / float(textureSize(colorTexture, 0).y);
    float width = max(px * 0.9, 0.00045) + dist * 0.0016;
    vec3 sum = vec3(0.0);
    for (int set = 0; set < 2; set++) {
      float off = set == 0 ? 0.0 : PI6 * 0.5;
      float k = floor((th - off) / PI6 + 0.5);
      float id = mod(k, 12.0) + float(set) * 12.0;
      float across = dist * sin(th - off - k * PI6);
      float line = exp(-across * across / (width * width));
      float len = (set == 0 ? 0.085 : 0.04) * (0.65 + 0.8 * hash(id + 3.0));
      float power = (set == 0 ? 1.15 : 0.45) * (0.6 + 0.7 * hash(id + 7.0));
      vec3 fall = exp(-vec3(dist) / (len * vec3(1.12, 1.0, 0.86)));
      sum += line * power * fall;
    }
    float turn = th / (2.0 * 3.14159265);
    // Each streak must stay wider than a pixel, or it crawls as the view turns: near the Sun the finest ones are left out.
    float around = 6.28318531 * dist / px; // pixels round the circle at this distance
    float fine = pow(ringNoise(turn, 173.0), 5.0) * 0.8 * smoothstep(1.0, 2.5, around / 173.0)
               + pow(ringNoise(turn + 0.37, 61.0), 4.0) * 0.5;
    sum += vec3(fine * exp(-dist / 0.045) * 0.55);
    return sum * smoothstep(0.004, 0.02, dist);
  }

  void main() {
    vec2 uv = v_textureCoordinates;
    vec4 base = smoothOutline(ivec2(gl_FragCoord.xy));
    float vis = u_params.z;
    if (u_sunUv.x < -0.5 || vis < 1e-4) {
      out_FragColor = base;
      return;
    }

    vec2 d = (uv - u_sunUv) * vec2(u_aspect, 1.0);
    vec2 up = normalize(vec2(u_up.x, u_up.y));
    vec2 perp = vec2(-up.y, up.x);
    float along = dot(d, up);     // + = away from planet
    float across = dot(d, perp);
    float dist = length(d);

    float hApp = u_params.x;
    float squash = u_params.y;
    float sunT = u_sunset * u_atmo;                 // sunset palette, only from inside the atmosphere
    float red = max(u_look.x, sunT * 0.95);
    float dim = u_look.y;
    float near = max(u_look.z, 0.55 * sunT);   // the sunset palette also gets the melt treatment
    float prox = u_look.w;
    float r = max(u_discRadius, 0.0008);

    // Horizon: the planet's true curved limb when its screen circle is known, otherwise a local
    // flat line. sd > 0: sky, sd < 0: planet. 'arc' = distance along the limb from the sun.
    float sd;
    float arc;
    if (u_planet.w > 0.5) {
      vec2 pv = (uv - u_planet.xy) * vec2(u_aspect, 1.0);
      vec2 sv = (u_sunUv - u_planet.xy) * vec2(u_aspect, 1.0);
      float pl = max(length(pv), 1e-5);
      float sl = max(length(sv), 1e-5);
      sd = pl - u_planet.z;
      arc = u_planet.z * acos(clamp(dot(pv / pl, sv / sl), -1.0, 1.0));
    } else {
      sd = along + hApp;
      arc = across;
    }
    float skyMask = smoothstep(-r * 0.25, r * 0.25, sd);
    float open = sunOpen(r);
    float pixelSky = texture(depthTexture, uv).r > 0.99999 ? 1.0 : 0.0;

    // Colour: white-yellow on top, shifting to orange-red towards the horizon.
    // Inside the atmosphere the Sun reads warm (the blue is scattered out of its light); in space it
    // stays neutral white. Adding white light onto a blue sky would only look cyan-white.
    vec3 white = mix(vec3(1.0, 0.97, 0.90), vec3(1.0, 0.84, 0.56), 0.9 * u_atmo);
    vec3 orange = vec3(1.0, 0.50, 0.18);
    vec3 deepRed = vec3(0.95, 0.22, 0.06);
    float lowSide = smoothstep(r * 0.6, -r * 1.6, along);          // 1 below the disc
    float tintAmt = clamp(red * (0.55 + 0.45 * lowSide), 0.0, 1.0);
    vec3 col = mix(white, mix(orange, deepRed, red * lowSide), tintAmt);
    // Low in the sky, seen through hundreds of km of air: the whole disc is orange and dim enough to look at.
    float lowSun = u_look.z * u_atmo;
    col = mix(col, vec3(1.0, 0.52, 0.2), lowSun * 0.75);

    // Disc: ellipse squashed along 'up' by refraction.
    float e = length(vec2(across, along / squash));
    float disc = smoothstep(r * 1.25, r * 0.2, e);
    float discMask = disc * skyMask * pixelSky * u_onScreen;

    // Melt: orange streak running from the squashed disc down into the horizon.
    float below = max(0.0, -along);
    float streakW = r * (1.4 + 2.5 * near);
    float streakLen = r * (2.0 + 14.0 * near);
    float streak = exp(-(across * across) / (2.0 * streakW * streakW))
                 * exp(-below / streakLen)
                 * (1.0 - smoothstep(-r * 0.8, r * (1.8 + 2.0 * near), along))   // fades out upwards: a hard cut draws a line
                 * skyMask * near * 0.55;

    // Limb flare: the atmosphere lights up where the sun touches it.
    float limbBand = exp(-(arc * arc) / (2.0 * r * r * 90.0))
                   * exp(-max(sd, 0.0) / (r * 0.9))
                   * smoothstep(-r * 2.0, 0.0, sd)
                   * prox * (0.25 + 0.75 * near);
    float limbFlare = limbBand * 0.55;

    // Glare in screen space (the original star look): hot core, warm inner glow, soft halo.
    // The physical disc stays tiny; the glare is what the eye/camera actually sees.
    // Near the limb, refraction flattens the glare vertically and the lower half sinks into the horizon.
    float glareDist = length(vec2(across, along / (mix(1.0, max(squash, 0.4), near) * (1.0 - 0.5 * sunT))));
    float glareMask = mix(1.0, 0.4 + 0.6 * skyMask, near);
    float core = exp(-glareDist / 0.012) * glareMask;
    float innerGlow = exp(-glareDist / 0.035) * glareMask;
    float halo = exp(-glareDist / 0.09) * mix(1.0, 0.6 + 0.4 * skyMask, near);

    // Sunset sky: the horizon around the Sun floods with colour. Deep red at the horizon, orange,
    // then amber higher up, widest around the Sun and fading with distance along the horizon.
    float skyAbove = smoothstep(0.0, 0.012, sd);
    float bandW = 0.62;
    float bandH = 0.22 + 0.12 * sunT;
    float skyBand = exp(-(arc * arc) / (2.0 * bandW * bandW)) * exp(-max(sd, 0.0) / bandH) * skyAbove * sunT;
    float bandRise = smoothstep(0.0, 0.2, sd);
    vec3 bandCol = mix(vec3(0.88, 0.13, 0.04), vec3(1.0, 0.45, 0.14), bandRise);
    bandCol = mix(bandCol, vec3(0.95, 0.60, 0.46), smoothstep(0.16, 0.5, sd)); // peach, not yellow: yellow over blue sky goes green

    // Melt: the Sun at the horizon is dimmer, orange-red and flattened into an oval that sinks into
    // the line, not a blown-out white star. The star look fades as the Sun touches the horizon.
    float meltAmt = u_look.z * u_atmo;
    float ovalD = length(vec2(across / 0.05, along / 0.02));
    float oval = smoothstep(1.0, 0.45, ovalD) * smoothstep(-0.003, 0.004, sd);
    vec3 ovalCol = mix(vec3(1.0, 0.50, 0.15), vec3(0.95, 0.25, 0.06), 0.5);

    vec3 add = vec3(0.0);
    // Hidden parts give no disc and no hot core; the wide glow is light scattered in the air in front, so some stays.
    float seenCore = open;
    float seenGlow = mix(0.3, 1.0, open);
    add += ovalCol * oval * meltAmt * 1.5 * seenCore * pixelSky;
    add += col * discMask * 9.0 * dim * mix(1.0, 0.16, meltAmt);                 // blinding disc (HDR)
    add += col * streak * 2.2 * dim * seenCore * pixelSky;
    add += mix(vec3(1.0, 0.85, 0.6), orange, near) * limbFlare * 1.6 * seenGlow;
    add += mix(vec3(1.0), col, clamp(0.35 + 0.5 * sunT + 0.3 * meltAmt, 0.0, 1.0)) * core * 3.0 * (0.6 + 0.4 * dim) * mix(1.0, 0.3, meltAmt) * seenCore;
    add += mix(vec3(1.0, 1.0, 0.98), col, clamp(0.5 + 0.4 * u_atmo + 0.3 * sunT, 0.0, 1.0)) * innerGlow * 1.2 * mix(0.15, 1.0, open);
    add += mix(vec3(1.0, 0.92, 0.8), col, 0.5 + 0.45 * u_atmo) * halo * 0.3 * seenGlow;
    add *= vis;

    // Rising from behind the planet, seen from space: even a sliver is dazzling, and its light spills along the limb.
    float rising = u_look.z * (1.0 - u_atmo);
    float sliver = sqrt(clamp(vis, 0.0, 1.0));
    float hug = exp(-abs(sd) / 0.006);
    add += rising * sliver * (vec3(1.0, 0.62, 0.30) * exp(-(arc * arc) / (2.0 * 0.035 * 0.035)) * hug * 1.5
                            + vec3(1.0, 0.45, 0.16) * exp(-(arc * arc) / (2.0 * 0.11 * 0.11)) * hug * 0.55);
    add += rising * (sliver - vis) * (vec3(1.0, 0.86, 0.66) * (core * 2.0 + innerGlow * 0.8) + vec3(1.0, 0.7, 0.45) * halo * 0.2);

    // ---- Camera lens layer (spikes, ghosts, ring, chromatic fringe) ----
    vec3 rgbIn = base.rgb;
    // Warm the sky around the Sun: sunlight arrives with its blue scattered away, so the glare region
    // should not stay sky-blue. Multiplying down blue (not just adding light) keeps it from going cyan.
    float warmGlow = exp(-glareDist / 0.2) * vis * u_atmo;
    rgbIn *= mix(vec3(1.0), vec3(1.0, 0.80, 0.48), clamp(warmGlow * 1.4, 0.0, 0.95) * u_paint);
    // Replace the sky colour with sunset colour (not just add to it, which would wash out to grey).
    rgbIn = mix(rgbIn, bandCol * 0.85, clamp(skyBand * 1.15, 0.0, 0.96) * u_paint);
    // Deepen the upper sky toward blue at sunset (it tends to go grey-green once the blue is thinned).
    rgbIn = mix(rgbIn, rgbIn * vec3(0.62, 0.70, 1.30), sunT * smoothstep(0.06, 0.45, sd) * 0.95 * u_paint);
    if (u_lens > 0.001) {
      float above = smoothstep(-r, r * 3.0, hApp);          // artifacts fade as the sun sets
      float lv = vis * u_onScreen * u_lens * (0.35 + 0.65 * above) * sqrt(open) * mix(1.0, 0.45, lowSun); // a sliver still makes rays
      float headingSpin = u_heading * 0.9;
      float microSpin = (u_sunUv.x * 12.0 + u_sunUv.y * 8.0) * 0.08;
      float th = atan(d.y, d.x) + headingSpin + microSpin;
      vec3 rayColor = mix(vec3(1.0, 0.95, 0.8), vec3(0.8, 0.9, 1.0), sin(th * 3.0) * 0.5 + 0.5);
      rayColor = mix(rayColor, col, red * 0.6);
      add += rayColor * starRays(d, th) * lv * dim;

      vec2 flareVec = vec2(0.5) - u_sunUv;
      for (int i = 1; i <= 6; i++) {
        float fi = float(i);
        vec2 p = u_sunUv + flareVec * (fi * 0.35 - 0.2);
        float gd = length((uv - p) * vec2(u_aspect, 1.0));
        float size = 0.01 + fi * 0.015;
        float ghost = smoothstep(size, size * 0.3, gd);
        vec3 gCol = vec3(0.1, 0.15, 0.2);
        if (i == 2) gCol = vec3(0.2, 0.1, 0.05);
        if (i == 4) gCol = vec3(0.1, 0.2, 0.15);
        if (i == 5) gCol = vec3(0.15, 0.1, 0.2);
        add += gCol * ghost * lv * (0.3 / fi);
      }

      float dRing = length((uv - (u_sunUv + flareVec * 0.85)) * vec2(u_aspect, 1.0));
      float ring = exp(-pow((dRing - 0.145) / 0.006, 2.0));
      add += vec3(0.08, 0.16, 0.09) * ring * lv * 0.3;

      // The colour fringe splits R/B of whatever is on screen. Over a sharp terrain texture that
      // reads as rainbow noise, so it fades out inside the atmosphere (kept for the space view).
      float caMag = lv * (1.0 - u_near) * smoothstep(0.01, 0.6, dist) * 0.0018 / max(u_aspect, 0.5);
      vec2 radDir = dist > 1e-5 ? d / dist : vec2(1.0, 0.0);
      vec2 caO = radDir * caMag * vec2(1.0 / max(u_aspect, 0.001), 1.0);
      vec3 caRgb = vec3(texture(colorTexture, uv + caO).r, base.g, texture(colorTexture, uv - caO).b);
      rgbIn = mix(rgbIn, caRgb, lv * smoothstep(0.0, 0.4, dist) * 0.75);
    }

    // Deliberately over-exposed: add and clip. The core saturates into a wide flat-white blob, so
    // no disc edge is visible, just light. That blown-out plateau is what reads as 'the sun'.
    // A little noise under one colour step keeps the wide soft glows from showing bands.
    float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
    vec3 rgb = clamp(rgbIn + add + grain / 255.0, 0.0, 1.0);
    out_FragColor = vec4(rgb, base.a);
  }
`;

export function addPhysicalSun(viewer, onVisibilityChange, opts = {}) {
  const scene = viewer.scene;
  const state = emptyState();
  const lensStrength = Number.isFinite(opts.lensStrength) ? Math.min(1, Math.max(0, opts.lensStrength)) : 1.0;
  const t0 = performance.now() / 1000;
  const paintedSky = opts.paintedSky === false ? 0.0 : 1.0;

  // We draw our own sun; hide Cesium's built-in billboard.
  if (scene.sun) scene.sun.show = false;

  let lastVisible = null;
  const stage = new Cesium.PostProcessStage({
    name: 'sun-physical',
    uniforms: {
      u_sunUv: () => compute(scene, state).sunUv,
      u_up: () => compute(scene, state).up,
      u_params: () => compute(scene, state).params,
      u_look: () => {
        const s = compute(scene, state);
        if (typeof onVisibilityChange === 'function' && s.visible !== lastVisible) {
          lastVisible = s.visible;
          try {
            onVisibilityChange(s.visible);
          } catch (e) {}
        }
        return s.look;
      },
      u_planet: () => compute(scene, state).planet,
      u_aspect: () => scene.drawingBufferWidth / (scene.drawingBufferHeight || 1),
      u_discRadius: () => SUN_ANGULAR_RADIUS * compute(scene, state).params.w,
      u_sunset: () => compute(scene, state).sunset,
      u_paint: () => paintedSky,
      u_near: () => {
        const h = scene.camera.positionCartographic?.height;
        if (!Number.isFinite(h)) return 0;
        const t = Math.min(1, Math.max(0, (h - 300_000) / (4_000_000 - 300_000)));
        return 1 - t * t * (3 - 2 * t); // full effect only well away from the planet
      },
      u_atmo: () => {
        const h = scene.camera.positionCartographic?.height;
        return Number.isFinite(h) ? Math.exp(-Math.max(h, 0) / 8500) : 0;
      },
      u_lens: () => lensStrength,
      u_time: () => performance.now() / 1000 - t0,
      u_heading: () => scene.camera.heading || 0.0,
      u_onScreen: () => compute(scene, state).onScreen
    },
    fragmentShader: FRAGMENT
  });

  scene.postProcessStages.add(stage);
  return stage;
}
