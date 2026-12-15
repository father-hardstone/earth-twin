import * as Cesium from 'cesium';
import { MAG_X, MAG_Y, MAP_H, MAP_W, POLE, createAuroraData, findNearestAurora, viewpointFor } from './auroraData.js';

/**
 * Animated northern and southern lights.
 *
 * Drawn as light added over the sky: each pixel's line of sight is sampled where it crosses 30 shells between 100 and
 * 310 km up. How strong the aurora is at each place comes from the map in auroraData.js; the thin folded curtains and
 * their flickering rays are made here, aligned with magnetic east-west as real arcs are. Green at the bottom (oxygen,
 * about 100-150 km), dim red above, a violet hem. Only where the sky is dark.
 */
const WATCH_HEIGHT_M = 12_000; // above the clouds
const WATCH_PITCH_DEG = 9;

const GLOW = `
  uniform sampler2D colorTexture;
  uniform sampler2D u_map;    // strength, 1 degree grid
  uniform sampler2D u_noise;
  uniform vec3 u_sunDir;
  uniform vec3 u_camKm;       // earth-fixed, polar axis stretched to make the globe a sphere
  uniform vec3 u_pole;
  uniform vec3 u_magX;
  uniform vec3 u_magY;
  uniform float u_time;
  uniform float u_pixel;      // angle of one screen pixel
  in vec2 v_textureCoordinates;

  const float R = 6378.137;
  const int LAYERS = 30;

  float noise(vec2 q) {
    vec2 i = floor(q);
    vec2 f = q - i;
    return texture(u_noise, fract((i + f * f * (3.0 - 2.0 * f) + 0.5) / 256.0)).r;
  }

  // Light given off per km at point p (h km up). blur: how many km one pixel covers there.
  vec3 glow(vec3 p, float h, float blur) {
    vec3 n = normalize(p);
    float night = smoothstep(0.02, -0.13, dot(n, u_sunDir));
    if (night <= 0.0) return vec3(0.0);
    vec2 uv = vec2(atan(n.y, n.x) / 6.2831853 + 0.5, (asin(clamp(n.z, -1.0, 1.0)) / 3.14159265 * 180.0 + 0.5) / 181.0 + 90.0 / 181.0);
    float strength = texture(u_map, uv).r;
    if (strength < 0.012) return vec3(0.0);

    float z = dot(n, u_pole);
    vec2 around = vec2(dot(n, u_magX), dot(n, u_magY));
    around /= max(length(around), 1e-4);
    float mlat = degrees(asin(clamp(abs(z), 0.0, 1.0))) + sign(z) * 37.0;

    float t = u_time;
    float fold = (noise(around * 6.0 + vec2(t * 0.012, -t * 0.009)) - 0.5) * 4.5
               + (noise(around * 23.0 + vec2(-t * 0.04, t * 0.027)) - 0.5) * 0.9
               + (noise(around * 90.0 + vec2(t * 0.09, t * 0.06)) - 0.5) * 0.2;
    float lane = (mlat + fold) * 0.34; // room for a curtain every 330 km; only some are lit
    float ridge = 1.0 - abs(2.0 * fract(lane) - 1.0);
    float curtain = pow(ridge, mix(9.0, 2.5, clamp(blur / 25.0, 0.0, 1.0)));
    curtain *= smoothstep(0.36, 0.74, noise(around * 7.0 + vec2(floor(lane) * 17.0 + t * 0.02, -t * 0.013)));

    float detail = 1.0 - smoothstep(3.0, 14.0, blur);
    float fine = noise(around * 520.0 + vec2(t * 0.7, -t * 0.45)) * 0.6 + noise(around * 190.0 + vec2(-t * 0.25, t * 0.18)) * 0.4;
    float rays = mix(0.85, 0.2 + 2.0 * smoothstep(0.3, 0.78, fine), detail);
    float pulse = 0.75 + 0.5 * noise(around * 22.0 + vec2(t * 0.16, t * 0.11));

    float green = smoothstep(97.0, 108.0, h) * exp(-max(h - 112.0, 0.0) / (38.0 + 30.0 * fine));
    float red = smoothstep(150.0, 235.0, h) * exp(-max(h - 235.0, 0.0) / 45.0);
    float hem = smoothstep(96.0, 101.0, h) * (1.0 - smoothstep(103.0, 112.0, h));
    vec3 colour = vec3(0.10, 1.0, 0.42) * green + vec3(0.75, 0.08, 0.20) * red * 0.28 + vec3(0.55, 0.15, 0.85) * hem * 0.3;

    float amount = curtain * rays * pulse + 0.06 * noise(around * 9.0 + vec2(mlat * 0.6, -t * 0.01)); // and a faint haze
    return colour * amount * strength * night;
  }

  void main() {
    out_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    vec4 e = czm_windowToEyeCoordinates(vec4(v_textureCoordinates * czm_viewport.zw, 0.5, 1.0));
    vec3 d = normalize((czm_inverseView * vec4(normalize(e.xyz / e.w), 0.0)).xyz);
    d = normalize(vec3(d.xy, d.z * 1.00336));
    vec3 o = u_camKm;
    float b = dot(o, d);
    float oo = dot(o, o);

    // Nothing behind the planet.
    float limit = 1e9;
    float ground = b * b - (oo - R * R);
    if (ground > 0.0 && -b - sqrt(ground) > 0.0) limit = -b - sqrt(ground);
    float top = b * b - (oo - (R + 320.0) * (R + 320.0));
    if (top <= 0.0 || -b + sqrt(top) <= 0.0) return;

    float camAlt = sqrt(oo) - R;
    // Near the ground a bright sky hides it, however dark it is where the aurora burns.
    float seen = mix(smoothstep(0.04, -0.12, dot(o / sqrt(oo), u_sunDir)), 1.0, smoothstep(90.0, 500.0, camAlt));
    if (seen <= 0.0) return;

    float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453); // irregular: no ripples
    vec3 sum = vec3(0.0);
    float before = 97.0;
    for (int i = 0; i < LAYERS; i++) {
      float f = (float(i) + jitter) / float(LAYERS);
      float h = 97.0 + 213.0 * pow(f, 1.45);
      float thick = 213.0 * 1.45 * pow(max(f, 0.02), 0.45) / float(LAYERS);
      float r = R + h;
      float disc = b * b - (oo - r * r);
      if (disc <= 0.0) continue;
      float root = sqrt(disc);
      float path = thick / max(root / r, 0.14); // slanting lines of sight cross more of the layer
      float t0 = -b - root;
      float t1 = -b + root;
      if (t0 > 0.0 && t0 < limit) sum += glow(o + d * t0, h, t0 * u_pixel) * path;
      if (t1 > 0.0 && t1 < limit) sum += glow(o + d * t1, h, t1 * u_pixel) * path;
    }
    out_FragColor = vec4(1.0 - exp(-sum * 0.036 * seen), 1.0);
  }
`;

const ADD = `
  uniform sampler2D colorTexture;
  uniform sampler2D depthTexture;
  uniform sampler2D u_glow;
  uniform float u_low;   // 1 when the camera is below the aurora: hills and buildings are in front of it
  in vec2 v_textureCoordinates;

  void main() {
    vec4 scene = texture(colorTexture, v_textureCoordinates);
    out_FragColor = scene;
    if (u_low > 0.5 && texture(depthTexture, v_textureCoordinates).r < 0.99999) return;
    // A small blur takes out the grain of the offset sampling.
    vec2 px = 1.0 / vec2(textureSize(u_glow, 0));
    vec3 glow = vec3(0.0);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0) / 16.0;
        glow += texture(u_glow, v_textureCoordinates + vec2(x, y) * px * 1.25).rgb * w;
      }
    }
    // Aurora is faint: wherever what lies behind it is lit (day or twilight sky, sunlit ground or clouds, the bright
    // limb) it cannot be seen. Judged from the surroundings, not the pixel, so stars and single city lights don't
    // punch holes in it.
    vec2 far = vec2(0.018 * czm_viewport.w / czm_viewport.z, 0.018);
    float lit = 0.0;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.785398;
      vec3 c = texture(colorTexture, v_textureCoordinates + vec2(cos(a), sin(a)) * far).rgb;
      lit += dot(c, vec3(0.2126, 0.7152, 0.0722)) / 8.0;
    }
    lit = max(lit, dot(scene.rgb, vec3(0.2126, 0.7152, 0.0722)) * 0.35);
    glow *= 1.0 - smoothstep(0.03, 0.16, lit);
    out_FragColor.rgb = scene.rgb + glow * (1.0 - scene.rgb * 0.7);
  }
`;

function canvasOf(width, height, value) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    const v = value(i);
    image.data.set([v, v, v, 255], i * 4);
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function createAuroraLayer(viewer, { enabled = true } = {}) {
  const scene = viewer.scene;
  const data = createAuroraData();
  let on = enabled;
  let shownMap = null;
  // Made here rather than handed to the stage as pictures: Cesium only uploads those when they are not functions.
  const textureOf = (source) => new Cesium.Texture({ context: scene.context, source });
  let mapTexture = textureOf(canvasOf(MAP_W, MAP_H, () => 0));
  let seed = 12345;
  const noise = textureOf(canvasOf(256, 256, () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24));

  const sun = new Cesium.Cartesian3();
  const camKm = new Cesium.Cartesian3();
  const sunArray = () => {
    Cesium.Cartesian3.clone(scene.context.uniformState.sunPositionWC, sun);
    if (Cesium.Cartesian3.magnitude(sun) < 1) return null;
    Cesium.Cartesian3.normalize(sun, sun);
    return [sun.x, sun.y, sun.z];
  };
  const clockMs = () => Cesium.JulianDate.toDate(viewer.clock.currentTime).getTime();

  const glow = new Cesium.PostProcessStage({
    name: 'aurora-glow',
    fragmentShader: GLOW,
    textureScale: 0.5,
    sampleMode: Cesium.PostProcessStageSampleMode.LINEAR, // read smoothly when enlarged
    uniforms: {
      u_map: () => mapTexture,
      u_noise: () => noise,
      u_sunDir: () => sun,
      u_camKm: () => {
        const c = scene.camera.positionWC;
        return Cesium.Cartesian3.fromElements(c.x / 1000, c.y / 1000, (c.z / 1000) * 1.0033641, camKm);
      },
      u_pole: new Cesium.Cartesian3(...POLE),
      u_magX: new Cesium.Cartesian3(...MAG_X),
      u_magY: new Cesium.Cartesian3(...MAG_Y),
      u_time: () => (performance.now() / 1000) % 3600,
      u_pixel: () => (2 * Math.tan((scene.camera.frustum.fovy || 1) / 2)) / scene.drawingBufferHeight
    }
  });
  const add = new Cesium.PostProcessStage({
    name: 'aurora-add',
    fragmentShader: ADD,
    uniforms: {
      u_glow: glow.name,
      u_low: () => (scene.camera.positionCartographic.height < 90_000 ? 1 : 0)
    }
  });
  const stage = new Cesium.PostProcessStageComposite({ name: 'aurora', stages: [glow, add], inputPreviousStageTexture: false });
  scene.postProcessStages.add(stage);
  stage.enabled = false;

  const follow = () => {
    const s = on && sunArray();
    if (s) {
      const { map } = data.update(clockMs(), s);
      if (map !== shownMap) {
        shownMap = map;
        mapTexture.destroy();
        mapTexture = textureOf(canvasOf(MAP_W, MAP_H, (i) => map[i]));
      }
    }
    stage.enabled = !!s;
  };
  scene.preUpdate.addEventListener(follow);
  viewer.creditDisplay.addStaticCredit(new Cesium.Credit('Aurora forecast: NOAA SWPC'));

  return {
    setVisible(value) {
      on = !!value;
      if (!on) stage.enabled = false;
    },
    /** Fly to a spot that looks up at the nearest aurora in a dark sky. Returns a short message. */
    async flyToNearest() {
      const s = sunArray();
      if (!s) return 'Sun position not ready';
      data.update(clockMs(), s);
      await data.settled();
      const { map, live } = data.update(clockMs(), s);
      const camera = viewer.camera;
      const from = Cesium.Cartesian3.normalize(camera.positionWC, new Cesium.Cartesian3());
      const target = findNearestAurora(map, [from.x, from.y, from.z], s);
      if (!target) return 'No aurora in a dark sky anywhere right now';
      const view = viewpointFor(target);
      const destination = Cesium.Cartesian3.fromDegrees(view.lon, view.lat, WATCH_HEIGHT_M);
      const distance = Cesium.Cartesian3.distance(camera.positionWC, destination);
      camera.flyTo({
        destination,
        orientation: {
          heading: Cesium.Math.zeroToTwoPi(view.heading),
          pitch: Cesium.Math.toRadians(WATCH_PITCH_DEG),
          roll: 0
        },
        duration: Cesium.Math.clamp(2.5 + Math.log10(Math.max(distance, 100) / 100) * 1.15, 2.5, 8),
        easingFunction: Cesium.EasingFunction.SINUSOIDAL_IN_OUT
      });
      const name = target.lat > 0 ? 'northern' : 'southern';
      return `Flying to the ${name} lights (${live ? "NOAA's forecast for now" : 'typical pattern for this time'})...`;
    },
    destroy() {
      scene.preUpdate.removeEventListener(follow);
      scene.postProcessStages.remove(stage);
      mapTexture.destroy();
      noise.destroy();
    }
  };
}
