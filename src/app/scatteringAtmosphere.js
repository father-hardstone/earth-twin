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
  const int N_LIGHT = 8;
  const float PI = 3.14159265;

  const vec3 TO_SPHERE = vec3(1.0, 1.0, ${Z_SCALE.toFixed(9)});

  vec2 raySphere(vec3 o, vec3 d, float r) {
    float b = dot(o, d);
    float c = dot(o, o) - r * r;
    float h = b * b - c;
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
      vec4 e = czm_windowToEyeCoordinates(vec4(uv * czm_viewport.zw, czm_readDepth(depthTexture, uv), 1.0));
      tMax = length(dirW * TO_SPHERE) * length(e.xyz / e.w) * 0.001; // scaled-frame km
      // Far terrain: the depth buffer's distance is coarse (visible bands), but the ground is almost the
      // planet sphere out there, so use the analytic hit. Near geometry keeps the exact depth distance.
      if (tg.x > 0.0) tMax = mix(tMax, tg.x, smoothstep(15.0, 50.0, tMax));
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

  // Optical depths (per species) from p to the top of the atmosphere along the Sun. x = -1 if the
  // planet blocks the Sun.
  vec3 sunOd(vec3 p, vec3 sun) {
    vec2 tp = raySphere(p, sun, R);
    if (tp.y > 0.0 && tp.x > 0.0) return vec3(-1.0);
    float len = raySphere(p, sun, RA).y;
    float ds = len / float(N_LIGHT);
    vec3 od = vec3(0.0);
    for (int i = 0; i < N_LIGHT; i++) {
      vec3 q = p + sun * (ds * (float(i) + 0.5));
      od += dens(length(q) - R) * ds;
    }
    return od;
  }

`;

// Clouds, at half resolution: premultiplied colour + coverage, already faded by the haze in front of them.
const CLOUD_FRAGMENT = `
  ${COMMON}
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
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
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

const FRAGMENT = `
  uniform sampler2D colorTexture;
  ${COMMON}
  uniform float u_exposure;
  uniform float u_stars;      // brightness of the star background
  uniform sampler2D u_lights; // city lights, equirectangular (u: lon, v: north to south), 1 channel
  uniform sampler2D u_cloudTex; // output of the half-resolution cloud stage
  ${CLOUD_GLSL}

  // Upscale the half-resolution clouds: a small soft blur (which also averages out the march's grain) that ignores
  // neighbours lying at a different depth, so clouds do not bleed over mountains or the horizon.
  vec4 cloudsAt(vec2 uv) {
    vec2 sz = vec2(textureSize(u_cloudTex, 0));
    vec2 pc = uv * sz - 0.5;
    ivec2 b = ivec2(floor(pc));
    ivec2 hi = ivec2(sz) - 1;
    float z0 = texture(depthTexture, uv).r;
    vec4 sum = vec4(0.0);
    float ws = 0.0;
    for (int y = -1; y <= 2; y++) {
      for (int x = -1; x <= 2; x++) {
        ivec2 q = clamp(b + ivec2(x, y), ivec2(0), hi);
        vec2 dl = vec2(b + ivec2(x, y)) - pc;
        float z = texture(depthTexture, (vec2(q) + 0.5) / sz).r;
        float w = exp(-dot(dl, dl) * 0.35) * (exp(-abs(z - z0) * 150.0) + 1e-4);
        sum += texelFetch(u_cloudTex, q, 0) * w;
        ws += w;
      }
    }
    return sum / ws;
  }

  void main() {
    vec2 uv = v_textureCoordinates;
    vec4 base = texture(colorTexture, uv);
    if (length(u_sunDir) < 0.5) { out_FragColor = base; return; }

    vec3 o, d, sun;
    vec2 tg;
    float tMax;
    bool hit = viewRay(uv, o, d, sun, tg, tMax);
    float camR = length(u_camKm);
    float pixAng = 2.0 / (czm_projection[1][1] * czm_viewport.w);   // radians per pixel

    vec2 ta = raySphere(o, d, RA);
    float t0 = max(ta.x, 0.0);
    float t1 = ta.y;
    if (t1 <= t0) { out_FragColor = vec4(base.rgb * (hit ? 1.0 : u_stars), base.a); return; }
    if (tg.x > 0.0) t1 = min(t1, tg.x);   // the ground stops the ray (when no depth hit)
    t1 = min(t1, tMax);
    if (t1 <= t0) { out_FragColor = base; return; }

    float seg = t1 - t0;
    float mu = dot(d, sun);
    float phR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
    float g2 = G * G;
    float phM = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * G * mu, 1.5));

    vec3 odV = vec3(0.0);
    vec3 sumR = vec3(0.0);
    vec3 sumM = vec3(0.0);
    vec3 sumAmb = vec3(0.0); // twilight ambient: light scattered more than once, approximated
    // Interleaved-gradient noise: jitters sample positions per pixel so unavoidable undersampling
    // shows as fine noise instead of bands.
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    for (int i = 0; i < N_VIEW; i++) {
      // Cosine spacing: dense at both ends (near the camera and at the ground), coarse in between.
      float ua = float(i) / float(N_VIEW);
      float ub = float(i + 1) / float(N_VIEW);
      float fa = 0.5 - 0.5 * cos(PI * ua);
      float fb = 0.5 - 0.5 * cos(PI * ub);
      float um = (float(i) + ign) / float(N_VIEW);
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
    vec3 T = exp(-extinction(odV));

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
        float L = texture(u_lights, vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI)).r;
        float night = 1.0 - smoothstep(-0.14, 0.0, dot(normalize(hp), sun));
        // ...and gone again from very far: at geostationary distance (~36,000 km) they are still faintly
        // visible, and by 100,000 km (the farthest the camera goes; the Moon is 384,000 km) the night side is plain dark.
        float far = nightW * (1.0 - smoothstep(30000.0, 110000.0, camR - R));
        vec3 lightCol = mix(vec3(1.0, 0.60, 0.26), vec3(1.0, 0.88, 0.66), smoothstep(0.2, 0.9, L));
        col += lightCol * pow(L, 0.75) * night * far * 2.2;
      }
      if (u_cloudAmt > 0.001) col *= mix(1.0, cloudShadow(hp, sun, t1 * pixAng), u_cloudAmt);
      col *= T;
    }
    // Eye adaptation: dim light near sunset needs more gain than a high Sun. Based on the Sun's
    // elevation at the camera, fading out in space where the sky is not what you are looking at.
    float elev = dot(normalize(u_camKm), sun);
    float adapt = 1.0 + 1.5 * (1.0 - smoothstep(0.0, 0.35, elev)) * smoothstep(-0.15, 0.0, elev + 0.12);
    vec3 add = 1.0 - exp(-inS * u_exposure * adapt);
    // Stars drown in a bright sky.
    if (!hit) col *= u_stars * exp(-12.0 * dot(add, vec3(0.333)));
    if (u_cloudAmt > 0.001) {
      vec4 cl = cloudsAt(uv);
      col = col * (1.0 - cl.a) + cl.rgb;
      // The sky's in-scatter that lies behind the cloud is hidden by it (about half the air from inside it,
      // little of it from above).
      float behind = camR - R > 9.0 ? (1.0 - exp(-4.0 / 8.0)) * 0.6 : exp(-4.0 / 8.0);
      add *= 1.0 - cl.a * behind;
    }
    vec3 rgb = col + add * (1.0 - col * 0.5);
    // Ring of fire: seen from orbit with the Sun behind the planet, sunlight refracted and scattered by the
    // air rim glows round the dark disc. Single scattering at true scale gives only a 1-2 px hairline, so add
    // the glow explicitly as a function of the ray's closest approach to the planet (impact parameter).
    {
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
      float g = (h > 0.0 ? exp(-h / 55.0) : exp(h / 8.0)) * smoothstep(-8.0, 14.0, h);
      float gBlue = exp(-pow((h - 2.0) / 16.0, 2.0));
      vec3 fire = mix(vec3(1.0, 0.42, 0.10), vec3(1.0, 0.85, 0.55), 1.0 - smoothstep(0.0, alpha, theta));
      rgb += fire * g * ringW * 0.9 + vec3(0.30, 0.52, 1.0) * gBlue * ringW * 0.9;
    }
    out_FragColor = vec4(rgb, base.a);
  }
`;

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
  const cloudStage = new Cesium.PostProcessStage({
    name: 'scattering-clouds',
    uniforms: shared,
    fragmentShader: CLOUD_FRAGMENT,
    textureScale: 0.5,
    pixelDatatype:
      context.halfFloatingPointTexture && context.colorBufferHalfFloat
        ? Cesium.PixelDatatype.HALF_FLOAT
        : Cesium.PixelDatatype.UNSIGNED_BYTE
  });
  const airStage = new Cesium.PostProcessStage({
    name: 'scattering-atmosphere',
    uniforms: {
      ...shared,
      u_exposure: () => exposure,
      u_stars: () => stars,
      u_lights: () => lightsTexture || blackTexture(),
      u_cloudTex: cloudStage.name
    },
    fragmentShader: FRAGMENT
  });
  // Both read the scene itself; the atmosphere also reads the clouds by name.
  const stage = new Cesium.PostProcessStageComposite({
    name: 'scattering',
    stages: [cloudStage, airStage],
    inputPreviousStageTexture: false
  });

  // Cesium's own atmosphere/fog are replaced while ours runs.
  const prev = {
    sky: scene.skyAtmosphere?.show,
    ground: scene.globe?.showGroundAtmosphere,
    fog: scene.fog?.enabled
  };
  const apply = (on) => {
    stage.enabled = on;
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
      try {
        scene.postProcessStages.remove(stage);
      } catch (e) {}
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
