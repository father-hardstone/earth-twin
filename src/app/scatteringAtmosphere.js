import * as Cesium from 'cesium';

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

const FRAGMENT = `
  uniform sampler2D colorTexture;
  uniform sampler2D depthTexture;
  uniform vec3 u_sunDir;    // world (ECEF), unit; zero when unknown
  uniform vec3 u_camKm;     // camera in the sphere-scaled frame, km
  uniform float u_exposure;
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

  vec2 raySphere(vec3 o, vec3 d, float r) {
    float b = dot(o, d);
    float c = dot(o, o) - r * r;
    float h = b * b - c;
    if (h < 0.0) return vec2(1e9, -1e9);
    h = sqrt(h);
    return vec2(-b - h, -b + h);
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

  void main() {
    vec2 uv = v_textureCoordinates;
    vec4 base = texture(colorTexture, uv);
    if (length(u_sunDir) < 0.5) { out_FragColor = base; return; }

    float depth = texture(depthTexture, uv).r;   // raw (log) depth: 1.0 = nothing was drawn
    bool hit = depth < 0.99999;

    // View ray (direction is independent of depth).
    vec4 e2 = czm_windowToEyeCoordinates(vec4(uv * czm_viewport.zw, 0.5, 1.0));
    vec3 dirEye = normalize(e2.xyz / e2.w);
    vec3 dirW = normalize((czm_inverseView * vec4(dirEye, 0.0)).xyz);
    vec3 S = vec3(1.0, 1.0, ${Z_SCALE.toFixed(9)});
    vec3 d = normalize(dirW * S);
    vec3 o = u_camKm;
    float camR = length(o);
    if (camR < R + 0.0005) o *= (R + 0.0005) / camR;
    vec3 sun = normalize(u_sunDir * S);

    float tMax = 1e9;
    if (hit) {
      vec4 e = czm_windowToEyeCoordinates(vec4(uv * czm_viewport.zw, czm_readDepth(depthTexture, uv), 1.0));
      float distM = length(e.xyz / e.w);
      tMax = length(dirW * S) * distM * 0.001; // scaled-frame km
    }

    vec2 ta = raySphere(o, d, RA);
    vec2 tg = raySphere(o, d, R);
    float t0 = max(ta.x, 0.0);
    float t1 = ta.y;
    if (t1 <= t0) { out_FragColor = base; return; }
    if (tg.x > 0.0) t1 = min(t1, tg.x);   // the ground stops the ray (when no depth hit)
    // Far terrain: the depth buffer's distance is coarse (visible bands), but the ground is almost the
    // planet sphere out there, so use the analytic hit. Near geometry keeps the exact depth distance.
    if (hit && tg.x > 0.0) tMax = mix(tMax, tg.x, smoothstep(15.0, 50.0, tMax));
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
      col *= T;
    }
    // Eye adaptation: dim light near sunset needs more gain than a high Sun. Based on the Sun's
    // elevation at the camera, fading out in space where the sky is not what you are looking at.
    float elev = dot(normalize(u_camKm), sun);
    float adapt = 1.0 + 1.5 * (1.0 - smoothstep(0.0, 0.35, elev)) * smoothstep(-0.15, 0.0, elev + 0.12);
    vec3 add = 1.0 - exp(-inS * u_exposure * adapt);
    vec3 rgb = col + add * (1.0 - col * 0.5);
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

  const stage = new Cesium.PostProcessStage({
    name: 'scattering-atmosphere',
    uniforms: {
      u_sunDir: () => {
        const p = scene.context.uniformState.sunPositionWC;
        if (Cesium.Cartesian3.magnitude(p) < 1) return Cesium.Cartesian3.clone(Cesium.Cartesian3.ZERO, sunDir);
        return Cesium.Cartesian3.normalize(p, sunDir);
      },
      u_camKm: () => {
        const c = scene.camera.positionWC;
        return Cesium.Cartesian3.fromElements(c.x / 1000, c.y / 1000, (c.z / 1000) * Z_SCALE, camKm);
      },
      u_exposure: () => exposure
    },
    fragmentShader: FRAGMENT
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
    destroy() {
      try {
        scene.postProcessStages.remove(stage);
      } catch (e) {}
      if (scene.skyAtmosphere) scene.skyAtmosphere.show = prev.sky ?? true;
      if (scene.globe) scene.globe.showGroundAtmosphere = prev.ground ?? true;
      if (scene.fog) scene.fog.enabled = prev.fog ?? true;
    }
  };
}
