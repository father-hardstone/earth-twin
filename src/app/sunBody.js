import * as Cesium from 'cesium';
import { loadSolarActivity } from './solarData.js';

/**
 * The Sun as a body, at its real place and size. There is only ever one Sun on screen: from far away (from the Earth,
 * the Moon) it is the glare in sunPhysical.js; within BODY_WITHIN_M of it that glare fades out as this fades in.
 *
 *  - Photosphere: white-hot in the middle, warming to yellow and orange at the edge (limb darkening), with subtle
 *    granulation (convection cells about 1,000 km across, slowly boiling), a few sunspot groups in the two belts either
 *    side of the equator, and bright faculae near the limb.
 *  - Around it: a bright glow hugging the disc, and red-orange prominences standing on the edge.
 */
export const SUN_RADIUS_M = 696_340_000;
// One Sun at a time: from further than this the glare in sunPhysical.js is the Sun; within, this body, crossfaded.
// When the Sun picture in public/sun was taken (it is printed on the picture).
const SDO_TIME = '2026-12-15T12:08:54Z';
export const BODY_WITHIN_M = [8e10, 1.2e11];

const VERTEX = `
  in vec3 position;
  uniform float u_scale;
  out vec3 v_dir;
  out vec3 v_posEC;
  void main() {
    vec3 p = position * ${SUN_RADIUS_M}.0 * u_scale;
    v_dir = position;
    v_posEC = (czm_modelView * vec4(p, 1.0)).xyz;
    gl_Position = czm_modelViewProjection * vec4(p, 1.0);
  }
`;

const NOISE = `
  float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
  vec3 hash33(vec3 p) {
    p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
    return fract(sin(p) * 43758.5453);
  }
  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float fbm3(vec3 p) {
    float a = 0.5, v = 0.0;
    for (int i = 0; i < 4; i++) { v += a * noise3(p); p = p * 2.03 + 11.7; a *= 0.5; }
    return v / 0.9375;
  }
  // Distance to the nearest and second-nearest cell centre: granules are bright cells with dark lanes between.
  vec2 cells(vec3 p, float t) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    float d1 = 9.0, d2 = 9.0;
    for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec3 g = vec3(x, y, z);
      vec3 o = hash33(i + g);
      o = 0.5 + 0.45 * sin(t * 0.6 + 6.2831 * o);
      float d = length(g + o - f);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    return vec2(d1, d2);
  }
`;

const FRAGMENT = `
  uniform float u_time;
  uniform float u_fade;
  uniform sampler2D u_sdo;
  uniform float u_sdoOn;
  uniform vec3 u_right;
  uniform vec3 u_upv;
  in vec3 v_dir;
  in vec3 v_posEC;
  ${NOISE}
  void main() {
    vec3 d = normalize(v_dir);
    vec3 nEC = normalize(czm_normal * d);
    float mu = clamp(dot(nEC, normalize(-v_posEC)), 0.0, 1.0);
    // Seen in ultraviolet, as in the space-probe pictures: an orange-gold surface mottled with bright networks and dark
    // filaments, glowing active regions with fine bright strands, and a bright thin rim. Never blown out to white.
    vec3 col;
    if (u_sdoOn > 0.5) {
      // A real picture of the Sun (NASA Solar Dynamics Observatory, 30.4 nm), wrapped on the sphere as seen from the
      // Earth, and coloured gold. It is shimmered with slowly drifting noise so the surface is never still.
      float t = u_time * 0.05;
      vec2 flow = vec2(noise3(d * 9.0 + t), noise3(d * 9.0 + 5.0 - t)) - 0.5;
      vec2 uv = vec2(0.498 + dot(d, u_right) * 0.392, 0.497 - dot(d, u_upv) * 0.392) + flow * 0.006;
      vec3 img = texture(u_sdo, uv).rgb;
      float v = clamp(img.r * 1.15 + img.g * 0.9, 0.0, 1.4);
      v *= 0.9 + 0.22 * noise3(d * 40.0 + t * 4.0) + 0.1 * sin(u_time * 0.6 + noise3(d * 6.0) * 12.0);
      col = mix(vec3(0.5, 0.1, 0.015), vec3(1.0, 0.48, 0.09), smoothstep(0.1, 0.5, v));
      col = mix(col, vec3(1.0, 0.8, 0.34), smoothstep(0.45, 0.9, v));
      col = mix(col, vec3(1.0, 0.95, 0.7), smoothstep(0.95, 1.4, v) * 0.7);
      col *= 1.12;
    } else {
    float t = u_time * 0.04;
    float px = length(fwidth(d));
    vec3 w = vec3(noise3(d * 5.0 + t), noise3(d * 5.0 + 7.1 - t), noise3(d * 5.0 + 3.3));
    float big = fbm3(d * 5.0 + w * 0.8);
    float fine = fbm3(d * 18.0 + w * 1.0 + t);
    float tone = clamp(big * 0.75 + fine * 0.5 - 0.1, 0.0, 1.0);
    vec3 deep = vec3(0.95, 0.45, 0.08);
    vec3 gold = vec3(1.0, 0.72, 0.22);
    vec3 pale = vec3(1.0, 0.9, 0.5);
    col = mix(deep, gold, smoothstep(0.25, 0.6, tone));
    col = mix(col, pale, smoothstep(0.62, 0.9, tone) * 0.7);
    // Dark filaments snaking over the surface.
    float ridge = 1.0 - abs(2.0 * fbm3(d * 9.0 + w * 1.0 + 20.0) - 1.0);
    float filament = smoothstep(0.88, 0.98, ridge) * smoothstep(0.45, 0.65, big);
    col = mix(col, vec3(0.5, 0.17, 0.03), filament * 0.5);
    // Active regions: bright cores with a web of fine bright strands.
    float lat = abs(asin(clamp(d.z, -1.0, 1.0)));
    float belt = smoothstep(0.05, 0.15, lat) * (1.0 - smoothstep(0.55, 0.7, lat));
    float region = smoothstep(0.68, 0.8, noise3(d * 3.5 + 5.0)) * belt;
    float strands = pow(1.0 - abs(2.0 * noise3(d * 55.0 + w * 5.0) - 1.0), 6.0);
    col += vec3(1.0, 0.78, 0.4) * region * (0.2 + 0.7 * strands);
    // Fine granulation when close enough to see it.
    vec2 g = cells(d * 700.0, t * 2.0);
    col *= mix(1.0, 0.92 + 0.12 * smoothstep(0.0, 0.35, g.y - g.x), 1.0 - smoothstep(0.0005, 0.003, px));
    }
    // Slight darkening across the face, a bright thin rim at the edge.
    col *= 0.88 + 0.16 * mu;
    col += vec3(0.55, 0.32, 0.06) * pow(1.0 - mu, 5.0);
    out_FragColor = vec4(min(col, vec3(1.0)), u_fade);
  }
`;

// The glow is worked out per pixel from the line of sight (a full-screen pass, like the Earth's atmosphere), not drawn on
// a sphere: nothing to sit inside of, so it scales with the Sun exactly at any distance.
const CORONA_VERTEX = `
  in vec2 position;
  out vec3 v_posEC;
  void main() {
    vec4 e = czm_inverseProjection * vec4(position, 1.0, 1.0);
    v_posEC = e.xyz / e.w;
    // A depth inside the current slice of the view, so the log-depth step cannot clip it away.
    float w = 0.5 * (czm_currentFrustum.x + czm_currentFrustum.y);
    gl_Position = vec4(position * w, 0.0, w);
  }
`;

const CORONA = `
  uniform float u_time;
  uniform float u_fade;
  uniform vec3 u_centerEC;
  uniform mat3 u_eyeToSun; // eye space -> the Sun's own axes, so the glow's streamers stay with the Sun as it turns
  in vec3 v_posEC;
  ${NOISE}
  void main() {
    vec3 ray = normalize(v_posEC);
    vec3 c = u_centerEC;
    vec3 closest = ray * dot(c, ray);
    float b = length(c - closest) / ${SUN_RADIUS_M}.0; // closest approach of the line of sight, in solar radii
    if (b < 1.0 || dot(c, ray) <= 0.0) discard;
    vec3 out_ = normalize(u_eyeToSun * normalize(closest - c));
    // A wash of red-orange around the Sun, brightest at the rim and fading outwards.
    float h = b - 1.0;
    float streamer = 0.65 + 0.7 * noise3(out_ * 3.0 + vec3(0.0, 0.0, u_time * 0.012));
    float wash = 0.75 * streamer * exp(-h * 1.6) * (1.0 - smoothstep(2.5, 5.8, b));
    float rim = 0.9 * exp(-h * 14.0);
    vec3 col = vec3(0.85, 0.2, 0.035) * wash + vec3(1.0, 0.62, 0.18) * rim;
    col *= u_fade;
    out_FragColor = vec4(col, 1.0);
  }
`;


// Coronal loops and prominences: arcs of glowing gas standing on the surface, in three dimensions. Each loop is a bundle of
// fine strands; each strand is a soft ribbon turned to face the camera, bright in the middle and fading to nothing at its
// sides, so a bundle reads as a glowing, hairy tube rather than a hard ribbon. Loops grow, sway and fade on their own
// clocks, and the ones over active regions brighten and rise with that region's flares.
const LOOP_VERTEX = `
  in vec3 position;
  in vec3 tang;
  in vec4 aux; // x: phase, y: period (s), z: along the arc 0..1, w: strand brightness
  in vec3 ex;  // x: side -1..1, y: half width (solar radii), z: which active region (for its brightness)
  uniform float u_time;
  uniform float u_boost[32];
  out vec4 v_aux;
  out float v_grow;
  out float v_side;
  out float v_boost;
  void main() {
    float boost = u_boost[int(ex.z + 0.5)];
    float life = fract(u_time / aux.y + aux.x);
    float grow = smoothstep(0.0, 0.3, life) * (1.0 - smoothstep(0.7, 1.0, life));
    float len = length(position);
    float sway = 1.0 + 0.08 * sin(u_time * 0.7 + aux.x * 40.0 + aux.z * 5.0);
    float r = 1.0 + (len - 1.0) * grow * sway * (1.0 + 0.3 * (boost - 1.0));
    vec3 p = normalize(position) * r * ${SUN_RADIUS_M}.0;
    vec4 pe = czm_modelView * vec4(p, 1.0);
    vec3 te = normalize(mat3(czm_modelView) * tang);
    vec3 side = normalize(cross(te, normalize(pe.xyz)));
    pe.xyz += side * ex.x * ex.y * ${SUN_RADIUS_M}.0;
    v_aux = aux;
    v_grow = grow;
    v_side = ex.x;
    v_boost = boost;
    gl_Position = czm_projection * pe;
  }
`;
const LOOP_FRAGMENT = `
  uniform float u_fade;
  uniform float u_time;
  in vec4 v_aux;
  in float v_grow;
  in float v_side;
  in float v_boost;
  void main() {
    float across = exp(-v_side * v_side * 3.5);
    float foot = 1.0 - sin(3.14159 * v_aux.z); // 1 at the feet, 0 at the top
    vec3 col = mix(vec3(1.0, 0.42, 0.1), vec3(1.0, 0.75, 0.4), foot * foot * 0.8 + 0.15 * (v_boost - 1.0));
    float flicker = 0.85 + 0.15 * sin(u_time * 2.3 + v_aux.x * 90.0 + v_aux.z * 20.0);
    col *= across * v_grow * v_aux.w * v_boost * flicker * u_fade * 0.5;
    out_FragColor = vec4(col, 1.0);
  }
`;

// The Sun's own frame (IAU): pole at right ascension 286.13, declination 63.87, prime meridian 84.176 degrees at J2000,
// turning 14.1844 degrees a day. z along its rotation axis, x through longitude 0: heliographic latitude and longitude.
function bodyToInertial(date, out) {
  const d = Cesium.JulianDate.totalDays(date) - 2451545.0;
  const a = Cesium.Math.toRadians(286.13 + 90);
  const b = Cesium.Math.toRadians(90 - 63.87);
  const w = Cesium.Math.toRadians((84.176 + 14.1844 * d) % 360);
  const m = Cesium.Matrix3.multiply(Cesium.Matrix3.fromRotationZ(a), Cesium.Matrix3.fromRotationX(b), new Cesium.Matrix3());
  return Cesium.Matrix3.multiply(m, Cesium.Matrix3.fromRotationZ(w), out);
}

const SEGMENTS = 36;
function makeLoops(regions) {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const P = [], T = [], A = [], E = [], I = [];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dirOf = (lat, lon) => [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];

  // One loop: a bundle of strands from foot to foot over centre c, along tangent direction t.
  const addLoop = (c, t, span, height, region, strands, brightness, period) => {
    const n = norm(cross(c, t));
    const phase = rnd();
    for (let k = 0; k < strands; k++) {
      const off = (rnd() - 0.5) * span * 0.35;
      const hs = 0.85 + rnd() * 0.3;
      const bright = brightness * (0.5 + rnd() * 0.7);
      const half = 0.0035 + rnd() * 0.005;
      const base = P.length / 3;
      const pts = [];
      for (let i = 0; i <= SEGMENTS; i++) {
        const u = i / SEGMENTS;
        const th = (u - 0.5) * 2 * span;
        const q = norm([0, 1, 2].map((m) => Math.cos(th) * c[m] + Math.sin(th) * t[m] + off * n[m]));
        const r = 1 + height * hs * Math.pow(Math.sin(Math.PI * u), 0.8) + 0.0005;
        pts.push(q.map((v) => v * r));
      }
      for (let i = 0; i <= SEGMENTS; i++) {
        const tg = norm(sub(pts[Math.min(SEGMENTS, i + 1)], pts[Math.max(0, i - 1)]));
        const u = i / SEGMENTS;
        const w = half * (0.4 + 0.6 * Math.sin(Math.PI * u)) + 0.0005;
        for (const side of [-1, 1]) {
          P.push(...pts[i]); T.push(...tg); A.push(phase, period, u, bright); E.push(side, w, region);
        }
      }
      for (let i = 0; i < SEGMENTS; i++) {
        const a = base + i * 2;
        I.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      }
    }
  };
  const tangentAt = (c) => {
    const az = rnd() * 2 * Math.PI;
    const ref = Math.abs(c[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const e = norm(cross(ref, c));
    const nn = cross(c, e);
    return norm([0, 1, 2].map((m) => Math.cos(az) * e[m] + Math.sin(az) * nn[m]));
  };

  // Active regions from the data: loops around the spot group, more of them and taller for a bigger region.
  regions.forEach((r, idx) => {
    const size = Math.min(1500, r.area);
    const radius = 0.02 + Math.sqrt(size) * 0.0014;
    const count = Math.round(Math.min(28, 4 + Math.sqrt(size) * 0.7));
    const axis = tangentAt(r.dir);
    for (let k = 0; k < count; k++) {
      const jitter = [0, 1, 2].map(() => (rnd() - 0.5) * 2 * radius * 0.6);
      const c = norm([0, 1, 2].map((m) => r.dir[m] + jitter[m]));
      // Mostly across the region (between its two magnetic poles), some slanted.
      const e = norm(cross([0, 0, 1], c));
      const tt = norm([0, 1, 2].map((m) => axis[m] * (0.8 + 0.4 * rnd()) + (rnd() - 0.5) * 0.7 * e[m]));
      const tproj = norm(sub(tt, c.map((v) => v * (tt[0] * c[0] + tt[1] * c[1] + tt[2] * c[2]))));
      const span = 0.02 + rnd() * radius * 1.6;
      addLoop(c, tproj, span, span * (0.9 + rnd() * 0.9), idx + 1, 8, 1, 30 + rnd() * 40);
    }
  });
  // The quiet Sun: smaller, dimmer loops anywhere.
  for (let k = 0; k < 45; k++) {
    const c = dirOf((rnd() - 0.5) * 2.6, rnd() * 2 * Math.PI);
    const span = 0.03 + rnd() * 0.09;
    addLoop(c, tangentAt(c), span, span * (0.7 + rnd() * 0.8), 0, 5, 0.6, 18 + rnd() * 30);
  }
  // A few tall prominences standing out from the edge.
  for (let k = 0; k < 8; k++) {
    const c = dirOf((rnd() - 0.5) * 2.2, rnd() * 2 * Math.PI);
    const span = 0.09 + rnd() * 0.1;
    addLoop(c, tangentAt(c), span, span * (1.1 + rnd() * 0.8), 0, 10, 0.8, 50 + rnd() * 50);
  }
  return { P: new Float32Array(P), T: new Float32Array(T), A: new Float32Array(A), E: new Float32Array(E), I: new Uint32Array(I) };
}

function sphere(nLon, nLat) {
  const v = [];
  for (let j = 0; j <= nLat; j++) {
    const lat = Math.PI / 2 - (j / nLat) * Math.PI;
    for (let i = 0; i <= nLon; i++) {
      const lon = (i / nLon) * 2 * Math.PI - Math.PI;
      v.push(Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat));
    }
  }
  const idx = [];
  for (let j = 0; j < nLat; j++) {
    for (let i = 0; i < nLon; i++) {
      const a = j * (nLon + 1) + i;
      const b = a + nLon + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return { v: new Float32Array(v), i: new Uint32Array(idx) };
}

export function createSunBody(viewer) {
  const scene = viewer.scene;
  const context = scene.context;
  const center = new Cesium.Cartesian3();
  const rotation = new Cesium.Matrix3(); // the Sun's frame (fixed to the stars) -> world
  const matrix = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
  const t0 = performance.now();

  const mesh = sphere(256, 128);
  const vb = Cesium.Buffer.createVertexBuffer({ context, typedArray: mesh.v, usage: Cesium.BufferUsage.STATIC_DRAW });
  const ib = Cesium.Buffer.createIndexBuffer({ context, typedArray: mesh.i, usage: Cesium.BufferUsage.STATIC_DRAW, indexDatatype: Cesium.IndexDatatype.UNSIGNED_INT });
  const va = new Cesium.VertexArray({
    context,
    attributes: [{ index: 0, vertexBuffer: vb, componentsPerAttribute: 3, componentDatatype: Cesium.ComponentDatatype.FLOAT }],
    indexBuffer: ib
  });
  // The real Sun picture, from the Earth's side; loaded once, the procedural surface shows until then.
  let sdoTex = null;
  const axisRight = new Cesium.Cartesian3();
  const axisUp = new Cesium.Cartesian3();
  const sdoImg = new Image();
  sdoImg.onload = () => {
    try {
      const tex = new Cesium.Texture({
        context, source: sdoImg,
        sampler: new Cesium.Sampler({ minificationFilter: Cesium.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR, magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR, wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE, wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE, maximumAnisotropy: 4 })
      });
      tex.generateMipmap();
      sdoTex = tex;
    } catch (e) {
      console.warn('Sun picture not used', e);
    }
  };
  sdoImg.src = '/sun/sdo-0304-2048.jpg';
  const time = () => (performance.now() - t0) / 1000;
  const centerEC = new Cesium.Cartesian3();
  const bodyCmd = new Cesium.DrawCommand({
    vertexArray: va,
    shaderProgram: Cesium.ShaderProgram.fromCache({ context, vertexShaderSource: VERTEX, fragmentShaderSource: FRAGMENT, attributeLocations: { position: 0 } }),
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    modelMatrix: matrix,
    boundingVolume: new Cesium.BoundingSphere(new Cesium.Cartesian3(), SUN_RADIUS_M),
    renderState: Cesium.RenderState.fromCache({ depthTest: { enabled: true }, depthMask: true, cull: { enabled: true, face: Cesium.CullFace.BACK } }),
    pass: Cesium.Pass.OPAQUE,
    uniformMap: { u_scale: () => 1, u_time: time, u_fade: () => fade, u_sdo: () => sdoTex ?? context.defaultTexture, u_sdoOn: () => (sdoTex ? 1 : 0), u_right: () => axisRight, u_upv: () => axisUp }
  });
  // Eye space -> world -> the Sun's own axes.
  const view3 = new Cesium.Matrix3();
  const eyeToSunM = new Cesium.Matrix3();
  const rotT = new Cesium.Matrix3();
  const eyeToSun = () => {
    Cesium.Matrix4.getMatrix3(scene.camera.viewMatrix, view3);
    Cesium.Matrix3.transpose(view3, view3);
    Cesium.Matrix3.transpose(rotation, rotT);
    return Cesium.Matrix3.multiply(rotT, view3, eyeToSunM);
  };
  const triVa = new Cesium.VertexArray({
    context,
    attributes: [{
      index: 0, componentsPerAttribute: 2, componentDatatype: Cesium.ComponentDatatype.FLOAT,
      vertexBuffer: Cesium.Buffer.createVertexBuffer({ context, typedArray: new Float32Array([-1, -1, 3, -1, -1, 3]), usage: Cesium.BufferUsage.STATIC_DRAW })
    }]
  });
  const coronaCmd = new Cesium.DrawCommand({
    vertexArray: triVa,
    shaderProgram: Cesium.ShaderProgram.fromCache({ context, vertexShaderSource: CORONA_VERTEX, fragmentShaderSource: CORONA, attributeLocations: { position: 0 } }),
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    count: 3,
    modelMatrix: Cesium.Matrix4.IDENTITY,
    boundingVolume: new Cesium.BoundingSphere(new Cesium.Cartesian3(), SUN_RADIUS_M * 6),
    cull: false,
    renderState: Cesium.RenderState.fromCache({
      depthTest: { enabled: false }, depthMask: false, cull: { enabled: false },
      blending: {
        enabled: true, equationRgb: Cesium.BlendEquation.ADD, equationAlpha: Cesium.BlendEquation.ADD,
        functionSourceRgb: Cesium.BlendFunction.ONE, functionDestinationRgb: Cesium.BlendFunction.ONE,
        functionSourceAlpha: Cesium.BlendFunction.ZERO, functionDestinationAlpha: Cesium.BlendFunction.ONE
      }
    }),
    pass: Cesium.Pass.TRANSLUCENT,
    uniformMap: { u_eyeToSun: () => eyeToSun(), u_time: time, u_centerEC: () => Cesium.Matrix4.multiplyByPoint(scene.camera.viewMatrix, center, centerEC), u_fade: () => fade }
  });

  const loopCmd = new Cesium.DrawCommand({
    vertexArray: undefined,
    shaderProgram: Cesium.ShaderProgram.fromCache({ context, vertexShaderSource: LOOP_VERTEX, fragmentShaderSource: LOOP_FRAGMENT, attributeLocations: { position: 0, tang: 1, aux: 2, ex: 3 } }),
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    modelMatrix: matrix,
    boundingVolume: new Cesium.BoundingSphere(new Cesium.Cartesian3(), SUN_RADIUS_M * 3),
    renderState: Cesium.RenderState.fromCache({
      depthTest: { enabled: true }, depthMask: false, cull: { enabled: false },
      blending: {
        enabled: true, equationRgb: Cesium.BlendEquation.ADD, equationAlpha: Cesium.BlendEquation.ADD,
        functionSourceRgb: Cesium.BlendFunction.ONE, functionDestinationRgb: Cesium.BlendFunction.ONE,
        functionSourceAlpha: Cesium.BlendFunction.ZERO, functionDestinationAlpha: Cesium.BlendFunction.ONE
      }
    }),
    pass: Cesium.Pass.TRANSLUCENT,
    uniformMap: { u_time: time, u_fade: () => fade, u_boost: () => boost }
  });
  const boost = new Array(32).fill(1);
  let loopVa = null;

  const icrfToFixed = new Cesium.Matrix3();
  const bodyRot = new Cesium.Matrix3();
  // Where the picture was taken from: the Earth's side of the Sun at that moment, in the Sun's own axes, so the picture
  // is fixed to the surface (and turns with it) instead of to the Earth.
  {
    const t0 = Cesium.JulianDate.fromIso8601(SDO_TIME);
    const toSun = Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(t0, new Cesium.Cartesian3());
    const fwd = Cesium.Cartesian3.normalize(toSun, new Cesium.Cartesian3());
    const right = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(fwd, Cesium.Cartesian3.UNIT_Z, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    const up = Cesium.Cartesian3.cross(right, fwd, new Cesium.Cartesian3());
    const inv = Cesium.Matrix3.transpose(bodyToInertial(t0, new Cesium.Matrix3()), new Cesium.Matrix3());
    Cesium.Matrix3.multiplyByVector(inv, right, axisRight);
    Cesium.Matrix3.multiplyByVector(inv, up, axisUp);
  }
  let visible = false;
  let fade = 0;
  const solid = bodyCmd.renderState;
  const fading = Cesium.RenderState.fromCache({
    depthTest: { enabled: true }, depthMask: false, cull: { enabled: true, face: Cesium.CullFace.BACK }, blending: Cesium.BlendingState.ALPHA_BLEND
  });

  const attr = (index, typedArray, n) => ({
    index, componentsPerAttribute: n, componentDatatype: Cesium.ComponentDatatype.FLOAT,
    vertexBuffer: Cesium.Buffer.createVertexBuffer({ context, typedArray, usage: Cesium.BufferUsage.STATIC_DRAW })
  });
  let regionsNow = [];
  let flaresNow = [];
  const buildLoops = () => {
    const m = makeLoops(regionsNow);
    const va2 = new Cesium.VertexArray({
      context,
      attributes: [attr(0, m.P, 3), attr(1, m.T, 3), attr(2, m.A, 4), attr(3, m.E, 3)],
      indexBuffer: Cesium.Buffer.createIndexBuffer({ context, typedArray: m.I, usage: Cesium.BufferUsage.STATIC_DRAW, indexDatatype: Cesium.IndexDatatype.UNSIGNED_INT })
    });
    loopCmd.vertexArray = va2;
    loopVa?.destroy();
    loopVa = va2;
  };
  buildLoops();

  // Real activity: where the numbered active regions are, and which flares are going on or just ended. Positions are
  // heliographic (from the middle of the disc as seen from the Earth), so they are turned into the Sun's own axes.
  const regionDir = (r) => {
    const date = Cesium.JulianDate.fromIso8601(`${r.observed}T00:00:00Z`);
    const toSun = Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(date, new Cesium.Cartesian3());
    const fwd = Cesium.Cartesian3.normalize(toSun, new Cesium.Cartesian3());
    const inv = Cesium.Matrix3.transpose(bodyToInertial(date, new Cesium.Matrix3()), new Cesium.Matrix3());
    const toEarth = Cesium.Matrix3.multiplyByVector(inv, Cesium.Cartesian3.negate(fwd, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    const westI = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(fwd, Cesium.Cartesian3.UNIT_Z, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    const west = Cesium.Matrix3.multiplyByVector(inv, westI, new Cesium.Cartesian3());
    const pole = new Cesium.Cartesian3(0, 0, 1);
    const c = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(toEarth, Cesium.Cartesian3.multiplyByScalar(pole, Cesium.Cartesian3.dot(toEarth, pole), new Cesium.Cartesian3()), new Cesium.Cartesian3()), new Cesium.Cartesian3());
    let w = Cesium.Cartesian3.cross(pole, c, new Cesium.Cartesian3());
    if (Cesium.Cartesian3.dot(w, west) < 0) w = Cesium.Cartesian3.negate(w, w);
    const lat = Cesium.Math.toRadians(r.lat);
    const lon = Cesium.Math.toRadians(r.lon);
    const d = new Cesium.Cartesian3();
    Cesium.Cartesian3.multiplyByScalar(c, Math.cos(lat) * Math.cos(lon), d);
    Cesium.Cartesian3.add(d, Cesium.Cartesian3.multiplyByScalar(w, Math.cos(lat) * Math.sin(lon), new Cesium.Cartesian3()), d);
    Cesium.Cartesian3.add(d, Cesium.Cartesian3.multiplyByScalar(pole, Math.sin(lat), new Cesium.Cartesian3()), d);
    return [d.x, d.y, d.z];
  };
  // A flare brightens its region while it lasts and fades over a few hours after. NOAA's list does not say which region
  // a flare came from, so it goes to the one most likely to flare (the most active one).
  const updateBoost = () => {
    const now = Date.now();
    let busiest = -1;
    let best = -1;
    regionsNow.forEach((r, i) => {
      const score = r.prob * 10 + r.area / 100;
      if (score > best) { best = score; busiest = i; }
    });
    regionsNow.forEach((r, i) => {
      let b = 0.75 + Math.min(0.5, r.area / 1500) + r.prob / 250;
      if (i === busiest) {
        for (const f of flaresNow) {
          const strength = Math.min(1.6, Math.max(0, (Math.log10(Math.max(f.flux, 1e-9)) + 7) / 1.6));
          if (now >= f.begin && now <= f.end) b += strength * (0.6 + 0.4 * Math.min(1, (now - f.begin) / Math.max(60_000, f.max - f.begin)));
          else if (now > f.end && now - f.end < 8 * 3600_000) b += strength * 0.5 * Math.exp(-(now - f.end) / (2 * 3600_000));
        }
      }
      boost[i + 1] = Math.min(3, b);
    });
    boost[0] = 1;
  };
  loadSolarActivity().then((data) => {
    if (!data) return;
    regionsNow = data.regions.slice(0, 31).map((r) => ({ ...r, dir: regionDir(r) }));
    flaresNow = data.flares;
    buildLoops();
    updateBoost();
  });
  const boostTimer = setInterval(updateBoost, 30_000);

  const removePre = scene.preRender.addEventListener((sc, t) => {
    if (!Cesium.Transforms.computeIcrfToFixedMatrix(t, icrfToFixed)) Cesium.Transforms.computeTemeToPseudoFixedMatrix(t, icrfToFixed);
    Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(t, center);
    Cesium.Matrix3.multiplyByVector(icrfToFixed, center, center);
    Cesium.Matrix3.multiply(icrfToFixed, bodyToInertial(t, bodyRot), rotation); // Sun's own axes -> Earth-fixed world
    Cesium.Matrix4.fromRotationTranslation(rotation, center, matrix);
    Cesium.BoundingSphere.transform(new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, SUN_RADIUS_M), matrix, bodyCmd.boundingVolume);
    Cesium.BoundingSphere.transform(new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, SUN_RADIUS_M * 6), matrix, coronaCmd.boundingVolume);
    Cesium.BoundingSphere.transform(new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, SUN_RADIUS_M * 3), matrix, loopCmd.boundingVolume);
    Cesium.Matrix4.multiplyByPoint(scene.camera.viewMatrix, center, centerEC);
    const d = Cesium.Cartesian3.distance(scene.camera.positionWC, center);
    const x = Math.min(1, Math.max(0, (d - BODY_WITHIN_M[0]) / (BODY_WITHIN_M[1] - BODY_WITHIN_M[0])));
    fade = 1 - x * x * (3 - 2 * x);
    visible = fade > 0.001;
    scene.sunBodyOn = visible;
    if (visible && scene.sun) scene.sun.show = false;
    // Close to the Sun nothing else is seen: its light drowns the stars.
    if (scene.skyBox) scene.skyBox.show = fade < 0.3;
    bodyCmd.renderState = fade < 0.999 ? fading : solid;
    bodyCmd.pass = fade < 0.999 ? Cesium.Pass.TRANSLUCENT : Cesium.Pass.OPAQUE;
  });
  const body = {
    update(frameState) {
      if (!visible || !frameState.passes.render) return;
      frameState.commandList.push(bodyCmd, coronaCmd, loopCmd);
    },
    isDestroyed: () => false,
    destroy() {}
  };
  scene.primitives.add(body);

  return {
    radius: SUN_RADIUS_M,
    get center() {
      return center;
    },
    get rotation() {
      return rotation;
    },
    destroy() {
      removePre();
      scene.primitives.remove(body);
      va.destroy();
      triVa.destroy();
      loopVa?.destroy();
      clearInterval(boostTimer);
      if (scene.skyBox) scene.skyBox.show = true;
    }
  };
}
