import * as Cesium from 'cesium';
import cityLightsUrl from '../assets/images/city_lights_4096.png';
import { CLOUD_GLSL } from './cloudShaders.js';
import CloudNoiseWorker from './cloudNoiseWorker.js?worker';
import { VOL_ATLAS, VOL_ATLAS_H, proceduralWeather, fetchWeatherGrid, NOISE_SIZE, WEATHER_W, WEATHER_H } from './cloudData.js';

/**
 * Our own atmosphere: single-scattering Rayleigh + Mie + ozone, ray-marched per pixel in a
 * post-process stage, so the sky, the limb glow, the haze over distant terrain, the sunrise/sunset
 * colours and the reddening of the Sun's light all come from the actual Sun direction and the
 * actual path through the air, from the ground to deep space.
 *
 * It replaces Cesium's sky atmosphere, ground atmosphere and fog (turned off while this is active).
 * Works in kilometres on a sphere: the WGS84 ellipsoid is squashed into a sphere by scaling Z, which
 * keeps heights right to within a fraction of a percent.
 */

const WGS84_A = 6378137.0;
const WGS84_B = 6356752.314245;
const Z_SCALE = WGS84_A / WGS84_B;

// Table of how much air lies between a point and the Sun: x runs over the Sun's angle (as distance to the top of the
// atmosphere, which keeps the horizon sharp), y over height.
const SUN_LUT = { width: 256, height: 64, R: 6378.137, RA: 6478.137 };
SUN_LUT.horizon = Math.sqrt(SUN_LUT.RA ** 2 - SUN_LUT.R ** 2);

const toHalf = (() => {
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  return (v) => {
    f[0] = v;
    const e = ((u[0] >>> 23) & 255) - 112;
    return e <= 0 ? 0 : e >= 31 ? 0x7bff : (e << 10) | ((u[0] >>> 13) & 1023); // positive values only
  };
})();

function sunDepthTable() {
  const { width, height, R, RA, horizon } = SUN_LUT;
  const STEPS = 8;
  const out = new Uint16Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rho = (horizon * y) / (height - 1);
    const r = Math.sqrt(rho * rho + R * R);
    const nearest = RA - r;
    for (let x = 0; x < width; x++) {
      const len = nearest + ((rho + horizon - nearest) * x) / (width - 1);
      const mu = len > 0 ? Math.max(-1, Math.min(1, (horizon * horizon - rho * rho - len * len) / (2 * r * len))) : 1;
      const ds = len / STEPS;
      let a = 0;
      let b = 0;
      let c = 0;
      for (let i = 0; i < STEPS; i++) {
        const t = ds * (i + 0.5);
        const h = Math.max(0, Math.sqrt(r * r + t * t + 2 * r * t * mu) - R);
        a += Math.exp(-h / 8.0) * ds; // Rayleigh
        b += Math.exp(-h / 1.2) * ds; // Mie
        c += Math.max(0, 1 - Math.abs(h - 25) / 15) * ds; // ozone
      }
      const o = (y * width + x) * 4;
      out[o] = toHalf(a);
      out[o + 1] = toHalf(b);
      out[o + 2] = toHalf(c);
    }
  }
  return out;
}

// Shared by the cloud stage and the atmosphere stage.
const COMMON = `
  uniform sampler2D depthTexture;
  uniform vec3 u_sunDir;    // world (ECEF), unit; zero when unknown
  uniform vec3 u_camKm;     // camera in the sphere-scaled frame, km
  in vec2 v_textureCoordinates;

  const float R = 6378.137;     // planet radius, km
  const float TOP = 100.0;      // atmosphere height, km
  const float RA = R + TOP;
  const float H_R = 8.0;        // Rayleigh scale height, km
  const float H_M = 1.2;        // Mie scale height, km
  const vec3 BETA_R = vec3(5.8e-3, 13.5e-3, 33.1e-3);  // per km
  const vec3 BETA_M = vec3(21e-3);                     // per km (scattering)
  const vec3 BETA_O = vec3(0.65e-3, 1.881e-3, 0.085e-3);
  const float G = 0.76;
  const float SUN_I = 22.0;
  const int N_VIEW = 40;
  const float PI = 3.14159265;

  const vec3 TO_SPHERE = vec3(1.0, 1.0, ${Z_SCALE.toFixed(9)});

  vec2 raySphere(vec3 o, vec3 d, float r) {
    float b = dot(o, d);
    float l = length(o - b * d);      // closest approach; keeps its precision from far away, unlike b*b - c
    float h = (r - l) * (r + l);
    if (h < 0.0) return vec2(1e9, -1e9);
    h = sqrt(h);
    return vec2(-b - h, -b + h);
  }

  // View ray of a pixel in the sphere frame (km), and how far it travels before hitting something. Returns
  // false where nothing was drawn (sky).
  bool viewRay(vec2 uv, out vec3 o, out vec3 d, out vec3 sun, out vec2 tg, out float tMax) {
    float depth = texture(depthTexture, uv).r;   // raw (log) depth: 1.0 = nothing was drawn
    bool hit = depth < 0.99999;
    vec4 e2 = czm_windowToEyeCoordinates(vec4(uv * czm_viewport.zw, 0.5, 1.0));
    vec3 dirEye = normalize(e2.xyz / e2.w);
    vec3 dirW = normalize((czm_inverseView * vec4(dirEye, 0.0)).xyz);
    d = normalize(dirW * TO_SPHERE);
    o = u_camKm;
    float camR = length(o);
    if (camR < R + 0.0005) o *= (R + 0.0005) / camR;
    sun = normalize(u_sunDir * TO_SPHERE);
    tg = raySphere(o, d, R);
    tMax = 1e9;
    if (hit) {
      #ifdef LOG_DEPTH
        // Straight from the logarithmic depth to metres. Cesium's own helpers go through the ordinary (non-linear)
        // depth, where everything beyond some 100 km rounds to a handful of values: stripes towards the horizon.
        float along = exp2(depth * czm_log2FarDepthFromNearPlusOne) - 1.0 + czm_currentFrustum.x;
        float distM = along / max(-dirEye.z, 1e-4);
      #else
        vec4 e = czm_windowToEyeCoordinates(vec4(uv * czm_viewport.zw, depth, 1.0));
        float distM = length(e.xyz / e.w);
      #endif
      tMax = length(dirW * TO_SPHERE) * distM * 0.001; // scaled-frame km
      // Rays passing just over the planet, seen from high up, can hit the invisible shell that hides the Moon behind
      // the glow (atmosphereRim.js). It is not a surface: the air continues through it, or the edge comes out jagged.
      if (tg.x < 0.0 && length(o) - R > 200.0 && length(o + d * tMax) - R < 14.0) {
        tMax = 1e9;
        return false;
      }
      // Far terrain: the depth buffer's distance is coarse (visible bands), but the ground is almost the
      // planet sphere out there, so use the analytic hit. Near geometry keeps the exact depth distance, and near the
      // ground so does anything standing well in front of the sphere (a distant mountain), or its haze would jump at
      // the horizon. From high up the depth distance is not used at all: it can be plain wrong in whole strips.
      if (tg.x > 0.0) {
        float off = abs(tg.x - tMax) / max(tMax, 1e-3);
        float low = smoothstep(15.0, 50.0, tMax) * (1.0 - smoothstep(0.03, 0.12, off));
        tMax = mix(tMax, tg.x, mix(low, 1.0, smoothstep(30.0, 80.0, length(o) - R)));
      }
    }
    return hit;
  }

  vec3 dens(float h) {
    h = max(h, 0.0);
    return vec3(exp(-h / H_R), exp(-h / H_M), max(0.0, 1.0 - abs(h - 25.0) / 15.0));
  }

  vec3 extinction(vec3 od) {
    return BETA_R * od.x + BETA_M * 1.11 * od.y + BETA_O * od.z;
  }

`;

// Clouds, at half resolution: premultiplied colour + coverage, already faded by the haze in front of them.
const CLOUD_FRAGMENT = `
  ${COMMON}
  uniform float u_frame;
  ${CLOUD_GLSL}

  void main() {
    out_FragColor = vec4(0.0);
    if (u_cloudAmt < 0.001 || length(u_sunDir) < 0.5) return;
    vec3 o, d, sun;
    vec2 tg;
    float tMax;
    bool hit = viewRay(v_textureCoordinates, o, d, sun, tg, tMax);
    float tLim = hit ? tMax : (tg.x > 0.0 ? tg.x : 1e9);
    float pixAng = 2.0 / (czm_projection[1][1] * czm_viewport.w);   // radians per (half-resolution) pixel
    // Interleaved-gradient noise: any 3x3 block of pixels covers the step evenly, so a small blur removes it.
    // It moves every frame, so blending frames (below) averages different samples.
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * u_frame, vec2(0.06711056, 0.00583715))));
    float t;
    vec4 cl = cloudMarch(o, d, sun, tLim, ign, pixAng, t);
    if (cl.a < 0.001) return;
    // Haze: the column of air (scale height 8 km) between the two altitudes, stretched by how obliquely the ray
    // crosses it. Empty space contributes nothing.
    float hcam = max(length(o) - R, 0.0);
    vec3 pF = o + d * t;
    float hcl = max(length(pF) - R, 0.0);
    float colAir = 8.0 * abs(exp(-hcam / 8.0) - exp(-hcl / 8.0)) / max(abs(dot(d, normalize(pF))), 0.04);
    // Near-horizontal rays: the vertical estimate misses the long way through low air, so also sum the air
    // density at four points along the path and take the larger (the sum is blind to short space paths).
    float colPath = 0.0;
    for (int i = 0; i < 4; i++) {
      float hh = length(o + d * (t * (float(i) + 0.5) * 0.25)) - R;
      colPath += exp(-max(hh, 0.0) / 8.0) * t * 0.25;
    }
    float ap = exp(-0.022 * max(colAir, colPath));
    // Soft shoulder: bright cloud near the Sun levels off below white instead of clipping to a flat patch.
    vec3 c = cl.rgb / cl.a;
    c /= pow(1.0 + pow(c, vec3(4.0)), vec3(0.25));
    out_FragColor = vec4(c * cl.a, cl.a) * ap * u_cloudAmt;
  }
`;

// Blends this frame's clouds with the previous frames', following the camera: each pixel looks up where its piece of
// cloud was on screen a frame ago. This is what removes the march's grain and the shimmer when the view turns.
const CLOUD_BLEND_FRAGMENT = `
  ${COMMON}
  uniform sampler2D u_now;
  uniform sampler2D u_history;
  uniform float u_historyOk;
  uniform vec3 u_camMove;        // camera movement since the last frame, metres
  uniform mat4 u_prevViewProj;   // last frame's projection * view rotation

  void main() {
    ivec2 px = ivec2(gl_FragCoord.xy);
    ivec2 hi = textureSize(u_now, 0) - 1;
    vec4 now = texelFetch(u_now, px, 0);
    out_FragColor = now;
    if (u_historyOk < 0.5) return;

    vec3 o, d, sun;
    vec2 tg;
    float tMax;
    viewRay(v_textureCoordinates, o, d, sun, tg, tMax);
    // Distance to the cloud, roughly: where the ray meets the low cloud deck. Only matters while the camera travels;
    // turning it is exact whatever the distance.
    vec2 tc = raySphere(o, d, R + 3.0);
    float t = tc.x > 0.0 ? tc.x : (tc.y > 0.0 && tg.x < 0.0 ? tc.y : 1e5);
    if (length(o) < R + 3.0 && tc.y > 0.0) t = tc.y;
    t = min(t, tMax);
    vec4 clip = u_prevViewProj * vec4(d / TO_SPHERE * (t * 1000.0) + u_camMove, 1.0);
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (clip.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return;

    // Keep the history inside the range of what is around this pixel now, so nothing leaves a ghost trail.
    vec4 m1 = vec4(0.0);
    vec4 m2 = vec4(0.0);
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec4 c = texelFetch(u_now, clamp(px + ivec2(x, y), ivec2(0), hi), 0);
        m1 += c;
        m2 += c * c;
      }
    }
    m1 /= 9.0;
    vec4 sd = sqrt(max(m2 / 9.0 - m1 * m1, 0.0)) * 1.5 + 0.01;
    vec4 old = clamp(texture(u_history, uv), m1 - sd, m1 + sd);
    // Travelling fast, that rough distance puts the old cloud slightly off and it smears: lean on this frame instead.
    float travel = length(u_camMove) / (t * 1000.0);
    out_FragColor = mix(old, now, mix(0.1, 0.5, smoothstep(0.002, 0.02, travel)));
  }
`;

// Both stages below need how much air lies towards the Sun.
const SUN_DEPTH_GLSL = `
  uniform sampler2D u_sunDepth;
  // Optical depths (per species) from p to the top of the atmosphere along the Sun. x = -1 if the
  // planet blocks the Sun. Depends only on height and Sun angle, so it comes from a small table (see sunDepthTable).
  vec3 sunOd(vec3 p, vec3 sun) {
    const float HOR = ${SUN_LUT.horizon.toFixed(6)};   // longest distance from the ground to the top of the air
    float len = length(p);
    float m = dot(p, sun) / len;
    float r = clamp(len, R, RA);
    if (m < 0.0 && r * sqrt(1.0 - m * m) < R) return vec3(-1.0);
    float rho = sqrt((r - R) * (r + R));
    float toTop = -r * m + sqrt(max(r * r * (m * m - 1.0) + RA * RA, 0.0));
    float nearest = RA - r;
    vec2 uv = vec2((toTop - nearest) / (rho + HOR - nearest), rho / HOR);
    const vec2 N = vec2(${SUN_LUT.width}.0, ${SUN_LUT.height}.0);
    return textureLod(u_sunDepth, (clamp(uv, 0.0, 1.0) * (N - 1.0) + 0.5) / N, 0.0).rgb;
  }

  // The part of a view ray that runs through air: from t0 to t1 (empty when t1 <= t0).
  vec2 airSpan(vec3 o, vec3 d, vec2 tg, float tMax) {
    vec2 ta = raySphere(o, d, RA);
    float t1 = min(ta.y, tMax);
    if (tg.x > 0.0) t1 = min(t1, tg.x);   // the ground stops the ray (when no depth hit)
    return vec2(max(ta.x, 0.0), t1);
  }

  // Sunlight scattered towards the eye between t0 and t1. jitter: 0..1, where in each step to sample.
  vec3 airGlow(vec3 o, vec3 d, vec3 sun, float t0, float t1, float jitter) {
    float seg = t1 - t0;
    float mu = dot(d, sun);
    float phR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
    float g2 = G * G;
    float phM = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * G * mu, 1.5));

    vec3 odV = vec3(0.0);
    vec3 sumR = vec3(0.0);
    vec3 sumM = vec3(0.0);
    vec3 sumAmb = vec3(0.0); // twilight ambient: light scattered more than once, approximated
    for (int i = 0; i < N_VIEW; i++) {
      // Cosine spacing: dense at both ends (near the camera and at the ground), coarse in between.
      float ua = float(i) / float(N_VIEW);
      float ub = float(i + 1) / float(N_VIEW);
      float fa = 0.5 - 0.5 * cos(PI * ua);
      float fb = 0.5 - 0.5 * cos(PI * ub);
      float um = (float(i) + jitter) / float(N_VIEW);
      float fm = 0.5 - 0.5 * cos(PI * um);
      float ds = (fb - fa) * seg;
      float tm = t0 + fm * seg;
      vec3 p = o + d * tm;
      vec3 dn = dens(length(p) - R);
      odV += dn * ds;
      // Multiple-scattering stand-in: a soft, blue sky glow that persists after the Sun has set
      // (down to about -17 degrees), fading with the Sun's elevation at the sample.
      float wAmb = smoothstep(-0.30, 0.15, dot(normalize(p), sun));
      sumAmb += exp(-extinction(odV)) * dn.x * ds * wAmb;
      vec3 lo = sunOd(p, sun);
      if (lo.x < 0.0) continue;
      vec3 att = exp(-(extinction(odV) + extinction(lo)));
      sumR += att * dn.x * ds;
      sumM += att * dn.y * ds;
    }
    vec3 inS = SUN_I * (sumR * BETA_R * phR + sumM * BETA_M * phM);
    inS += SUN_I * 0.30 * sumAmb * BETA_R * vec3(0.55, 0.80, 1.0) / (4.0 * PI);
    return inS;
  }
`;

// Light scattered towards the eye by the air, at half resolution: it is smooth, and by far the longest loop.
const AIR_FRAGMENT = `
  ${COMMON}
  ${SUN_DEPTH_GLSL}

  void main() {
    out_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    if (length(u_sunDir) < 0.5) return;
    vec3 o, d, sun;
    vec2 tg;
    float tMax;
    viewRay(v_textureCoordinates, o, d, sun, tg, tMax);
    vec2 span = airSpan(o, d, tg, tMax);
    float t0 = span.x;
    float t1 = span.y;
    if (t1 <= t0) return;

    // The jitter hides undersampling; the upscale averages it away.
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    out_FragColor = vec4(airGlow(o, d, sun, t0, t1, ign), 1.0);
  }
`;

const FRAGMENT = `
  uniform sampler2D colorTexture;
  ${COMMON}
  uniform float u_exposure;
  ${SUN_DEPTH_GLSL}
  uniform sampler2D u_airTex;   // half-resolution light scattered by the air
  uniform float u_stars;      // brightness of the star background
  uniform vec4 u_moonDisc;    // the Moon on screen: xy centre (uv), z radius (uv height), w 1 if there
  float inMoon(vec2 uv) {
    if (u_moonDisc.w < 0.5) return 0.0;
    vec2 d = (uv - u_moonDisc.xy) * vec2(czm_viewport.z / czm_viewport.w, 1.0);
    return 1.0 - smoothstep(u_moonDisc.z * 0.98, u_moonDisc.z * 1.04, length(d));
  }
  uniform sampler2D u_lights; // city lights, equirectangular (u: lon, v: north to south), 1 channel
  uniform sampler2D u_cloudTex; // half-resolution clouds, blended over frames
  ${CLOUD_GLSL}

  // Ring of fire: seen from orbit with the Sun behind the planet, sunlight refracted and scattered by the air rim glows
  // round the dark disc. Single scattering at true scale gives only a 1-2 px hairline, so add the glow explicitly as a
  // function of the ray's closest approach to the planet (impact parameter). It reaches past the top of the atmosphere.
  vec3 limbGlow(vec3 o, vec3 d, float mu, float camR) {
    // Planet's angular radius as seen from the camera, and this pixel ray's angle from the Sun.
    float alpha = asin(clamp(R / camR, 0.0, 1.0));
    float theta = acos(clamp(mu, -1.0, 1.0));
    // The Sun must sit behind (or just beside) the planet's disc: full glow when it is inside the disc,
    // fading out over about one more disc-radius beyond the limb. A Sun far from the planet makes no ring.
    float behind = 1.0 - smoothstep(0.6 * alpha, 2.0 * alpha, theta);
    // Size in view: a speck of a planet (far away) gets a faint hairline; once the planet fills the view
    // (close in) the real atmosphere rim takes over, so the added glow fades out.
    float sizeW = smoothstep(0.004, 0.08, alpha) * (1.0 - smoothstep(0.45, 0.9, alpha));
    float ringW = behind * sizeW;
    float b = length(o - d * dot(o, d));
    float h = b - R;
    // Layered by altitude like the real rim: the dense low air shows blue-white on the inner edge, the
    // thinner air above it glows orange-red further out.
    // The tail must reach nothing gradually: cut anywhere while still visible it prints a hard edge against black.
    float g = (h > 0.0 ? exp(-h / 55.0) : exp(h / 8.0)) * smoothstep(-8.0, 14.0, h) * (1.0 - smoothstep(60.0, 300.0, h));
    float gBlue = exp(-pow((h - 2.0) / 16.0, 2.0));
    vec3 fire = mix(vec3(1.0, 0.42, 0.10), vec3(1.0, 0.85, 0.55), 1.0 - smoothstep(0.0, alpha, theta));
    vec3 glow = fire * g * ringW * 0.9 + vec3(0.30, 0.52, 1.0) * gBlue * ringW * 0.9;
    // Noise under one colour step, so the faint outer fade does not show as bands.
    float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
    return max(glow + grain / 255.0 * step(0.002, glow.r), 0.0);
  }

  // City lights map, about 10 km per pixel. Stretched over more than a screen pixel each, plain filtering shows its
  // squares and diamonds, so read it then through a smooth (cubic B-spline) curve: four filtered taps.
  float cityLights(vec2 uv, float pixelKm) {
    vec2 size = vec2(textureSize(u_lights, 0));
    if (pixelKm > 2.0 * PI * R / size.x) return texture(u_lights, uv).r; // far away: the mipmaps do it
    vec2 at = uv * size - 0.5;
    vec2 i = floor(at);
    vec2 f = at - i;
    vec2 f2 = f * f;
    vec2 f3 = f2 * f;
    vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
    vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
    vec2 w3 = f3 / 6.0;
    vec2 w2 = 1.0 - w0 - w1 - w3;
    vec2 g0 = w0 + w1;
    vec2 g1 = w2 + w3;
    vec2 a = (i - 0.5 + w1 / g0) / size;
    vec2 b = (i + 1.5 + w3 / g1) / size;
    return g0.y * (g0.x * textureLod(u_lights, vec2(a.x, a.y), 0.0).r + g1.x * textureLod(u_lights, vec2(b.x, a.y), 0.0).r)
         + g1.y * (g0.x * textureLod(u_lights, vec2(a.x, b.y), 0.0).r + g1.x * textureLod(u_lights, vec2(b.x, b.y), 0.0).r);
  }

  float cityHash(vec3 cell) { // integer hash: no repeating pattern, even thousands of cells from the origin
    uvec3 q = uvec3(ivec3(cell) + 8192) * uvec3(1597334673u, 3812015801u, 2798796415u);
    return float((q.x ^ q.y ^ q.z) * 1597334673u) / 4294967295.0;
  }

  // Grain a few km across, fixed to the ground, so an enlarged patch of light reads as many lamps and not as one blur.
  float cityGrain(vec3 km) {
    vec3 i = floor(km);
    vec3 f = fract(km);
    f = f * f * (3.0 - 2.0 * f);
    float near = mix(mix(cityHash(i), cityHash(i + vec3(1, 0, 0)), f.x),
                     mix(cityHash(i + vec3(0, 1, 0)), cityHash(i + vec3(1, 1, 0)), f.x), f.y);
    float far = mix(mix(cityHash(i + vec3(0, 0, 1)), cityHash(i + vec3(1, 0, 1)), f.x),
                    mix(cityHash(i + vec3(0, 1, 1)), cityHash(i + vec3(1, 1, 1)), f.x), f.y);
    return mix(near, far, f.z);
  }

  // Optical depths along the view ray. Smooth, so a few steps do (dense at both ends, like the glow's).
  vec3 viewOd(vec3 o, vec3 d, float t0, float seg) {
    vec3 od = vec3(0.0);
    for (int i = 0; i < 12; i++) {
      float fa = 0.5 - 0.5 * cos(PI * float(i) / 12.0);
      float fb = 0.5 - 0.5 * cos(PI * float(i + 1) / 12.0);
      od += dens(length(o + d * (t0 + 0.5 * (fa + fb) * seg)) - R) * (fb - fa) * seg;
    }
    return od;
  }

  // Upscale the half-resolution clouds and air glow: a small soft blur (which also averages out grain) that ignores
  // neighbours lying at a different depth, so nothing bleeds over mountains or the horizon.
  void upscale(vec2 uv, out vec4 clouds, out vec3 air) {
    vec2 sz = vec2(textureSize(u_airTex, 0));
    vec2 pc = uv * sz - 0.5;
    ivec2 b = ivec2(floor(pc));
    ivec2 hi = ivec2(sz) - 1;
    float z0 = texture(depthTexture, uv).r;
    clouds = vec4(0.0);
    air = vec3(0.0);
    float wc = 0.0;
    float wa = 0.0;
    for (int y = -1; y <= 2; y++) {
      for (int x = -1; x <= 2; x++) {
        ivec2 q = clamp(b + ivec2(x, y), ivec2(0), hi);
        vec2 dl = vec2(b + ivec2(x, y)) - pc;
        float z = texture(depthTexture, (vec2(q) + 0.5) / sz).r;
        float same = exp(-abs(z - z0) * 150.0) + 1e-4;
        float w = exp(-dot(dl, dl) * 0.6) * same;
        clouds += texelFetch(u_cloudTex, q, 0) * w;
        wc += w;
        w = exp(-dot(dl, dl) * 0.8) * same;
        air += texelFetch(u_airTex, q, 0).rgb * w;
        wa += w;
      }
    }
    clouds /= wc;
    air /= wa;
  }

  void main() {
    vec2 uv = v_textureCoordinates;
    vec4 base = texture(colorTexture, uv);
    if (length(u_sunDir) < 0.5) { out_FragColor = base; return; }
    // Nearer to the Moon than to the Earth, the Moon's disc is in front: none of the Earth's air or glow over it.
    if (u_moonDisc.w > 1.5 && texture(depthTexture, uv).r < 0.99999 && inMoon(uv) > 0.5) { out_FragColor = base; return; }

    vec3 o, d, sun;
    vec2 tg;
    float tMax;
    bool hit = viewRay(uv, o, d, sun, tg, tMax);
    float camR = length(u_camKm);
    float pixAng = 2.0 / (czm_projection[1][1] * czm_viewport.w);   // radians per pixel

    vec2 span = airSpan(o, d, tg, tMax);
    float t0 = span.x;
    float t1 = span.y;
    if (t1 <= t0) {   // outside the air: sky (with the outer fade of the glow), or something beyond it
      vec3 sky = base.rgb * (hit ? 1.0 : mix(u_stars, 1.0, inMoon(uv)));
      if (!hit) sky += limbGlow(o, d, dot(d, sun), camR);
      out_FragColor = vec4(sky, base.a);
      return;
    }

    float mu = dot(d, sun);
    vec4 cl;
    vec3 inS;
    upscale(uv, cl, inS);
    // Seen from space the glowing rim is only a few pixels thick: too fine for the half-resolution copy. It covers
    // few pixels, so march it here in full.
    float rim = length(o - d * dot(o, d)) - R;
    float pixKm = pixAng * camR;
    if (camR > R + 80.0 && rim > -max(25.0, 6.0 * pixKm) && rim < TOP) inS = airGlow(o, d, sun, t0, t1, 0.5);
    vec3 T = exp(-extinction(viewOd(o, d, t0, t1 - t0)));

    vec3 col = base.rgb;
    if (hit) {
      // Surface lit through the air: the Sun's light is reddened and dimmed by its own path.
      vec3 hp = o + d * t1;
      hp *= max(1.0, (R + 0.02) / length(hp));
      vec3 lo = sunOd(hp, sun);
      // Only the COLOUR of the Sun's light changes here (Cesium's own N.L shading already handles
      // brightness), and it fades smoothly through the terminator so there is no seam.
      vec3 sunT = lo.x < 0.0 ? vec3(1.0) : exp(-extinction(lo));
      vec3 tint = pow(sunT / max(max(sunT.r, sunT.g), max(sunT.b, 1e-4)), vec3(0.6));
      float lit = smoothstep(0.0, 0.12, dot(normalize(hp), sun)); // zero exactly where the planet starts blocking the Sun
      col *= mix(vec3(1.0), tint, 0.7 * lit);

      // Seen from space the planet's colours are deeper and more muted than the satellite
      // mosaic's: darker navy oceans, olive/khaki land, tan (not pink) deserts.
      float spaceW = smoothstep(1500.0, 12000.0, camR - R);
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      float oceanW = smoothstep(0.02, 0.14, col.b - max(col.r, col.g * 0.92));
      col = mix(col, col * vec3(0.72, 0.82, 0.96), oceanW * spaceW);
      col = mix(vec3(lum), col, mix(1.0, 0.8, spaceW * (1.0 - oceanW)));
      // Night side from space: Cesium's lighting leaves a ~30% floor, which turned the dark half into a dim
      // visible planet. Seen from orbit the unlit side should be nearly black (a hole in the stars) with only
      // the thin lit rim of air around it.
      float dayK = smoothstep(-0.10, 0.06, dot(normalize(hp), sun));
      // One 'distance from the planet' weight for the night side: the black night and the city lights are fully
      // on far out and hand over together to ordinary lighting as you come in (the lights map has no detail
      // closer than a few hundred km, so they must be gone by the time the dark side comes back).
      float nightW = smoothstep(300.0, 3000.0, camR - R);
      col *= mix(1.0, mix(0.12, 1.0, dayK), nightW);
      // City lights (NASA Black Marble): only on the night side, fading in through twilight, and only seen
      // from a distance (up close they would be a blurry smear of a 10 km-per-pixel map).
      {
        vec3 g = vec3(hp.xy, hp.z / ${Z_SCALE.toFixed(9)});
        float lat = atan(g.z, length(g.xy) * 0.99330562);
        float lon = atan(g.y, g.x);
        float pixelKm = t1 * pixAng;
        float L = cityLights(vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI), pixelKm);
        float grainW = 1.0 - smoothstep(1.2, 3.5, pixelKm); // only where a pixel is smaller than the grain
        if (grainW > 0.0 && L > 0.004) {
          // Three sizes, each turned differently, so the noise's own grid never lines up into squares.
          const mat3 TURN = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);
          vec3 q = TURN * g;
          float grain = cityGrain(q / 3.0) * 0.45 + cityGrain(TURN * q / 5.3 + 19.0) * 0.35 + cityGrain(TURN * (TURN * q) / 11.0 + 7.0) * 0.2;
          L *= mix(1.0, smoothstep(0.25, 0.78, grain) * 1.9, grainW * 0.6);
        }
        float night = 1.0 - smoothstep(-0.14, 0.0, dot(normalize(hp), sun));
        // ...and gone again from very far: at geostationary distance (~36,000 km) they are still faintly
        // visible, and by 100,000 km (the farthest the camera goes; the Moon is 384,000 km) the night side is plain dark.
        float far = nightW * (1.0 - smoothstep(30000.0, 110000.0, camR - R));
        vec3 lightCol = mix(vec3(1.0, 0.60, 0.26), vec3(1.0, 0.88, 0.66), smoothstep(0.2, 0.9, L));
        col += lightCol * pow(L, 0.75) * night * far * 2.2;
      }
      float sunlit = u_cloudAmt > 0.001 ? mix(1.0, cloudShadow(hp, sun, t1 * pixAng), u_cloudAmt) : 1.0;
      col *= sunlit;
      // Full sunshine near the ground: what the Sun already lights gets brighter and slightly warmer, shade stays as
      // it is. The last line levels off highlights below white.
      float sunny = smoothstep(0.0, 0.35, dot(normalize(hp), sun)) * smoothstep(0.5, 1.0, sunlit)
                  * (1.0 - smoothstep(200.0, 2500.0, camR - R));
      col *= 1.0 + sunny * smoothstep(0.08, 0.5, dot(col, vec3(0.299, 0.587, 0.114))) * vec3(0.50, 0.44, 0.34);
      col = mix(col, col / pow(1.0 + pow(col, vec3(5.0)), vec3(0.2)), sunny);
      col *= T;
    }
    // Eye adaptation: dim light near sunset needs more gain than a high Sun. Based on the Sun's
    // elevation at the camera, fading out in space where the sky is not what you are looking at.
    float elev = dot(normalize(u_camKm), sun);
    float adapt = 1.0 + 1.5 * (1.0 - smoothstep(0.0, 0.35, elev)) * smoothstep(-0.15, 0.0, elev + 0.12);
    vec3 add = 1.0 - exp(-inS * u_exposure * adapt);
    // Stars drown in a bright sky.
    // ...and inside the air they only come out once the Sun is well down (about 1 to 9 degrees below), whichever way
    // you look.
    float starsOut = mix(1.0, smoothstep(-0.02, -0.15, elev), 1.0 - smoothstep(20.0, 80.0, camR - R));
    // (Not the Moon: it is far brighter than any star and stays in a daytime sky.)
    if (!hit) col *= mix(u_stars * starsOut * exp(-12.0 * dot(add, vec3(0.333))), 1.0, inMoon(uv));
    if (u_cloudAmt > 0.001) {
      col = col * (1.0 - cl.a) + cl.rgb;
      // The sky's in-scatter that lies behind the cloud is hidden by it (about half the air from inside it,
      // little of it from above).
      float behind = camR - R > 9.0 ? (1.0 - exp(-4.0 / 8.0)) * 0.6 : exp(-4.0 / 8.0);
      add *= 1.0 - cl.a * behind;
    }
    vec3 rgb = col + add * (1.0 - col * 0.5);
    rgb += limbGlow(o, d, mu, camR);
    out_FragColor = vec4(rgb, base.a);
  }
`;

/**
 * Keeps last frame's blended clouds (and the camera that saw them) for the next frame. Cesium's post-process stages
 * cannot read their own previous output, so it is copied into a texture of our own after every frame.
 */
function createCloudHistory(scene, pixelDatatype) {
  const context = scene.context;
  const gl = context._gl;
  const prevCam = new Cesium.Cartesian3();
  const move = new Cesium.Cartesian3();
  let readFb = null;
  let drawFb = null;
  let remove = null;

  const self = {
    frame: 0,
    texture: null,
    viewProj: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
    camMove: () => Cesium.Cartesian3.subtract(scene.camera.positionWC, prevCam, move),
    follow(stage) {
      remove = scene.postRender.addEventListener(() => {
        self.frame++;
        const src = stage.enabled && stage.ready ? stage.outputTexture : null;
        if (!src || !gl.blitFramebuffer) return drop();
        if (!self.texture || self.texture.width !== src.width || self.texture.height !== src.height) {
          drop();
          self.texture = new Cesium.Texture({
            context,
            width: src.width,
            height: src.height,
            pixelFormat: Cesium.PixelFormat.RGBA,
            pixelDatatype,
            sampler: new Cesium.Sampler({
              wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE,
              wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
              minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
              magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
            })
          });
        }
        readFb ??= gl.createFramebuffer();
        drawFb ??= gl.createFramebuffer();
        const scissor = gl.isEnabled(gl.SCISSOR_TEST);
        if (scissor) gl.disable(gl.SCISSOR_TEST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFb);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src._texture, 0);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFb);
        gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, self.texture._texture, 0);
        gl.blitFramebuffer(0, 0, src.width, src.height, 0, 0, src.width, src.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        context._currentFramebuffer = undefined;
        if (scissor) gl.enable(gl.SCISSOR_TEST);

        Cesium.Cartesian3.clone(scene.camera.positionWC, prevCam);
        const rot = Cesium.Matrix4.getMatrix3(scene.camera.viewMatrix, new Cesium.Matrix3());
        Cesium.Matrix4.multiply(
          scene.camera.frustum.projectionMatrix,
          Cesium.Matrix4.fromRotationTranslation(rot, Cesium.Cartesian3.ZERO, new Cesium.Matrix4()),
          self.viewProj
        );
      });
    },
    destroy() {
      remove?.();
      drop();
      if (readFb) gl.deleteFramebuffer(readFb);
      if (drawFb) gl.deleteFramebuffer(drawFb);
    }
  };
  function drop() {
    self.texture?.destroy();
    self.texture = null;
  }
  return self;
}

/**
 * @param {Cesium.Viewer} viewer
 * @param {{exposure?: number}} [opts]
 */
export function addScatteringAtmosphere(viewer, opts = {}) {
  const scene = viewer.scene;
  const sunDir = new Cesium.Cartesian3();
  const camKm = new Cesium.Cartesian3();
  let exposure = Number.isFinite(opts.exposure) ? opts.exposure : 1.0;
  let enabled = true;
  let stars = 1.0;

  const sunDepth = new Cesium.Texture({
    context: scene.context,
    width: SUN_LUT.width,
    height: SUN_LUT.height,
    pixelFormat: Cesium.PixelFormat.RGBA,
    pixelDatatype: Cesium.PixelDatatype.HALF_FLOAT,
    source: { width: SUN_LUT.width, height: SUN_LUT.height, arrayBufferView: sunDepthTable() },
    flipY: false,
    sampler: new Cesium.Sampler({
      wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE,
      wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
      minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
      magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
    })
  });

  // City-lights map: decoded once into a 1-channel texture with mipmaps (8 MB), shared by every frame.
  let lightsTexture = null;
  let black = null;
  const blackTexture = () => {
    if (!black) {
      black = new Cesium.Texture({
        context: scene.context,
        width: 1,
        height: 1,
        pixelFormat: Cesium.PixelFormat.LUMINANCE,
        pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
        source: { width: 1, height: 1, arrayBufferView: new Uint8Array([0]) }
      });
    }
    return black;
  };
  (async () => {
    try {
      const img = await createImageBitmap(await (await fetch(cityLightsUrl)).blob());
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const rgba = g.getImageData(0, 0, img.width, img.height).data;
      const lum = new Uint8Array(img.width * img.height);
      for (let i = 0; i < lum.length; i++) lum[i] = rgba[i * 4];
      const tex = new Cesium.Texture({
        context: scene.context,
        width: img.width,
        height: img.height,
        pixelFormat: Cesium.PixelFormat.LUMINANCE,
        pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
        source: { width: img.width, height: img.height, arrayBufferView: lum },
        flipY: false, // row 0 = north, matching v = 0.5 - lat/PI in the shader
        sampler: new Cesium.Sampler({
          wrapS: Cesium.TextureWrap.REPEAT,
          wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
          minificationFilter: Cesium.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
          magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
        })
      });
      tex.generateMipmap();
      lightsTexture = tex;
    } catch (e) {
      console.warn('City lights unavailable:', e);
    }
  })();

  // Cloud textures: noise (generated once, ~1 MB) and the weather map (90 x 45 cells).
  let cloudNoiseTex = null;
  let volTex = null;
  let weatherTex = null;
  let weatherCpu = null;

  // How much of the Sun's light the cloud decks let through toward the camera (0..1), from the weather map:
  // follow the Sun ray to the middle of each layer and read the cover there. Used by the Sun glare stages.
  const LAYER_MID_KM = [0.8 + 2.3, 5.4 + 1.1, 8.6 + 1.2];
  const LAYER_BLOCK = [0.95, 0.7, 0.25];
  let sunT = 1;
  scene.sunCloudTransmit = 1;
  scene.preRender.addEventListener(() => {
    let goal = 1;
    if (cloudsOn && cloudAmt > 0.01 && weatherCpu) {
      const cam = scene.camera.positionWC;
      const sp = scene.context.uniformState.sunPositionWC;
      const cx = cam.x / 1000, cy = cam.y / 1000, cz = cam.z / 1000;
      let sx = sp.x - cam.x, sy = sp.y - cam.y, sz = sp.z - cam.z;
      const sl = Math.hypot(sx, sy, sz) || 1;
      sx /= sl; sy /= sl; sz /= sl;
      const c2 = cx * cx + cy * cy + cz * cz;
      const b = cx * sx + cy * sy + cz * sz;
      for (let L = 0; L < 3; L++) {
        const rr = 6371 + LAYER_MID_KM[L];
        const disc = b * b - (c2 - rr * rr);
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        let t = -b + sq;
        if (c2 > rr * rr) {
          t = -b - sq;           // camera above the layer: only a downward ray crosses it
          if (t <= 0) continue;
        }
        if (t <= 0) continue;
        const qx = cx + sx * t, qy = cy + sy * t, qz = cz + sz * t;
        const ql = Math.hypot(qx, qy, qz);
        const lon = Math.atan2(qy, qx);
        const lat = Math.asin(Math.max(-1, Math.min(1, qz / ql)));
        const ix = Math.min(WEATHER_W - 1, Math.max(0, Math.round((lon / (2 * Math.PI) + 0.5) * WEATHER_W - 0.5)));
        const iy = Math.min(WEATHER_H - 1, Math.max(0, Math.round((0.5 - lat / Math.PI) * WEATHER_H - 0.5)));
        const cov = weatherCpu[(iy * WEATHER_W + ix) * 4 + L] / 255;
        const k = Math.min(1, Math.max(0, (cov - 0.3) / 0.55));
        goal *= 1 - LAYER_BLOCK[L] * k * k * (3 - 2 * k);
      }
      goal = 1 - (1 - goal) * Math.min(1, cloudAmt);
    }
    sunT += (goal - sunT) * 0.08;
    scene.sunCloudTransmit = sunT;
  });
  let blank = null;
  let cloudsOn = opts.clouds !== false;
  let cloudAmt = 0;
  let cloudAmtT = performance.now();
  const blankRGBA = () => {
    if (!blank) {
      blank = new Cesium.Texture({
        context: scene.context,
        width: 1,
        height: 1,
        pixelFormat: Cesium.PixelFormat.RGBA,
        pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
        source: { width: 1, height: 1, arrayBufferView: new Uint8Array([0, 0, 0, 0]) }
      });
    }
    return blank;
  };
  const makeWeatherTexture = (data) =>
    new Cesium.Texture({
      context: scene.context,
      width: WEATHER_W,
      height: WEATHER_H,
      pixelFormat: Cesium.PixelFormat.RGBA,
      pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
      source: { width: WEATHER_W, height: WEATHER_H, arrayBufferView: data },
      flipY: false,
      sampler: new Cesium.Sampler({
        wrapS: Cesium.TextureWrap.REPEAT,
        wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
        minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
        magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
      })
    });
  const noiseWorker = new CloudNoiseWorker();
  noiseWorker.onerror = (e) => console.warn('Clouds unavailable:', e.message);
  noiseWorker.onmessage = ({ data: { noise, volume } }) => {
    noiseWorker.terminate();
    if (viewer.isDestroyed()) return;
    try {
      cloudNoiseTex = new Cesium.Texture({
        context: scene.context,
        width: NOISE_SIZE,
        height: NOISE_SIZE,
        pixelFormat: Cesium.PixelFormat.RGBA,
        pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
        source: { width: NOISE_SIZE, height: NOISE_SIZE, arrayBufferView: noise },
        flipY: false,
        sampler: new Cesium.Sampler({
          wrapS: Cesium.TextureWrap.REPEAT,
          wrapT: Cesium.TextureWrap.REPEAT,
          minificationFilter: Cesium.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
          magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
        })
      });
      cloudNoiseTex.generateMipmap();
      volTex = new Cesium.Texture({
        context: scene.context,
        width: VOL_ATLAS,
        height: VOL_ATLAS_H,
        pixelFormat: Cesium.PixelFormat.RGBA,
        pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
        source: { width: VOL_ATLAS, height: VOL_ATLAS_H, arrayBufferView: volume },
        flipY: false,
        sampler: new Cesium.Sampler({
          wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE,
          wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
          minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
          magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
        })
      });
      // Weather: procedural at once, real data swapped in when it arrives.
      weatherCpu = proceduralWeather();
      weatherTex = makeWeatherTexture(weatherCpu);
      fetchWeatherGrid()
        .then((grid) => {
          if (!grid) return;
          const old = weatherTex;
          weatherCpu = grid;
          weatherTex = makeWeatherTexture(grid);
          old?.destroy();
        })
        .catch(() => {});
    } catch (e) {
      console.warn('Clouds unavailable:', e);
    }
  };

  const noMoon = new Cesium.Cartesian4(0, 0, 0, 0);
  const shared = {
    u_sunDir: () => {
      const p = scene.context.uniformState.sunPositionWC;
      if (Cesium.Cartesian3.magnitude(p) < 1) return Cesium.Cartesian3.clone(Cesium.Cartesian3.ZERO, sunDir);
      return Cesium.Cartesian3.normalize(p, sunDir);
    },
    u_camKm: () => {
      const c = scene.camera.positionWC;
      return Cesium.Cartesian3.fromElements(c.x / 1000, c.y / 1000, (c.z / 1000) * Z_SCALE, camKm);
    },
    u_clouds: () => cloudNoiseTex || blankRGBA(),
    u_vol: () => volTex || blankRGBA(),
    u_weather: () => weatherTex || blankRGBA(),
    u_cloudTime: () => performance.now() / 1000,
    u_cloudAmt: () => {
      // Ease toward the target so the toggle fades instead of popping.
      const now = performance.now();
      const dt = Math.min(0.1, (now - cloudAmtT) / 1000);
      cloudAmtT = now;
      const goal = cloudsOn && cloudNoiseTex && volTex && weatherTex ? 1 : 0;
      cloudAmt += (goal - cloudAmt) * (1 - Math.exp(-dt * 3.0));
      if (Math.abs(goal - cloudAmt) < 0.003) cloudAmt = goal;
      return cloudAmt;
    }
  };
  const context = scene.context;
  const cloudFormat = {
    textureScale: 0.5,
    pixelDatatype:
      context.halfFloatingPointTexture && context.colorBufferHalfFloat
        ? Cesium.PixelDatatype.HALF_FLOAT
        : Cesium.PixelDatatype.UNSIGNED_BYTE
  };
  const history = createCloudHistory(scene, cloudFormat.pixelDatatype);
  const cloudStage = new Cesium.PostProcessStage({
    name: 'scattering-clouds',
    uniforms: { ...shared, u_frame: () => history.frame % 64 },
    fragmentShader: CLOUD_FRAGMENT,
    ...cloudFormat
  });
  const blendStage = new Cesium.PostProcessStage({
    name: 'scattering-clouds-blend',
    uniforms: {
      u_sunDir: shared.u_sunDir,
      u_camKm: shared.u_camKm,
      u_now: cloudStage.name,
      u_history: () => history.texture || blankRGBA(),
      u_historyOk: () => (history.texture ? 1 : 0),
      u_camMove: () => history.camMove(),
      u_prevViewProj: () => history.viewProj
    },
    fragmentShader: CLOUD_BLEND_FRAGMENT,
    ...cloudFormat
  });
  history.follow(blendStage);
  const glowStage = new Cesium.PostProcessStage({
    name: 'scattering-air',
    uniforms: { u_sunDir: shared.u_sunDir, u_camKm: shared.u_camKm, u_sunDepth: () => sunDepth },
    fragmentShader: AIR_FRAGMENT,
    ...cloudFormat
  });
  const airStage = new Cesium.PostProcessStage({
    name: 'scattering-atmosphere',
    uniforms: {
      ...shared,
      u_exposure: () => exposure,
      u_stars: () => stars,
      u_moonDisc: () => scene.moonDisc ?? noMoon,
      u_sunDepth: () => sunDepth,
      u_lights: () => lightsTexture || blackTexture(),
      u_cloudTex: blendStage.name,
      u_airTex: glowStage.name
    },
    fragmentShader: FRAGMENT
  });
  // All read the scene itself, and each other's output by name.
  const stage = new Cesium.PostProcessStageComposite({
    name: 'scattering',
    stages: [cloudStage, blendStage, glowStage, airStage],
    inputPreviousStageTexture: false
  });

  // Cesium's own atmosphere/fog are replaced while ours runs.
  const prev = {
    sky: scene.skyAtmosphere?.show,
    ground: scene.globe?.showGroundAtmosphere,
    fog: scene.fog?.enabled
  };
  // Far from the Earth (on the way to the Sun) the air is a speck, and its sums would run out of precision: off.
  const nearEarth = () => Cesium.Cartesian3.magnitude(scene.camera.positionWC) < 3e9;
  scene.preUpdate.addEventListener(() => {
    stage.enabled = enabled && nearEarth();
  });
  const apply = (on) => {
    stage.enabled = on && nearEarth();
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = !on;
    if (scene.globe) scene.globe.showGroundAtmosphere = !on;
    if (scene.fog) scene.fog.enabled = !on;
  };
  scene.postProcessStages.add(stage);
  apply(true);

  return {
    stage,
    setEnabled(on) {
      enabled = !!on;
      apply(enabled);
    },
    isEnabled: () => enabled,
    setExposure(v) {
      exposure = v;
    },
    setStarBrightness(v) {
      stars = v;
    },
    setClouds(on) {
      cloudsOn = !!on;
    },
    cloudsEnabled: () => cloudsOn,
    destroy() {
      noiseWorker.terminate();
      history.destroy();
      try {
        scene.postProcessStages.remove(stage);
      } catch (e) {}
      sunDepth.destroy();
      lightsTexture?.destroy();
      cloudNoiseTex?.destroy();
      volTex?.destroy();
      weatherTex?.destroy();
      blank?.destroy();
      black?.destroy();
      lightsTexture = black = null;
      if (scene.skyAtmosphere) scene.skyAtmosphere.show = prev.sky ?? true;
      if (scene.globe) scene.globe.showGroundAtmosphere = prev.ground ?? true;
      if (scene.fog) scene.fog.enabled = prev.fog ?? true;
    }
  };
}
