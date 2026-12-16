import * as Cesium from 'cesium';

/**
 * The Moon at its real place and real size, from NASA's Lunar Reconnaissance Orbiter maps: the LROC colour mosaic and
 * the LOLA height map (public/moon, converted from the CGI Moon Kit).
 *
 *  - Lit by the real Sun with the Moon's own way of reflecting light (Lommel-Seeliger: no darkening towards the edge,
 *    which is why the full Moon looks like a flat disc), crater relief shaded from the height map, and a faint bluish
 *    earthshine on the night side, strongest when the Earth seen from there is "full".
 *  - Seen from around the Earth it is shown somewhat larger than it is (a display boost only, BOOST), which fades to
 *    nothing as you travel towards it; near it and on it, everything is true to scale.
 *  - Close to the ground a detailed patch of terrain follows you, so you can land and look around, with the Earth
 *    hanging in the sky.
 *  - From inside the Earth's air it is drawn as light added to the sky (dimmed and reddened by the air in between);
 *    everywhere else it is a solid body that hides what is behind it, the Sun included.
 */
export const MOON_RADIUS_M = 1737400;
const BOOST = 1.55; // how much larger it is shown from around the Earth (as it looked before, at its true distance)
const BOOST_FULL_BEYOND_M = 300_000_000;
const BOOST_NONE_WITHIN_M = 60_000_000;
const PATCH_BELOW_M = 400_000; // camera height above the surface under which the detailed patch is used
const PATCH_N = 161; // vertices along a side of the patch
const HEIGHT_W = 2880;
const HEIGHT_H = 1440;
const MOON_TERRAIN_ASSET = 2684829; // Cesium Moon Terrain
// Only used when low over the surface (about 1,300 km up); the NASA-map sphere is drawn from anywhere further, where
// the terrain's separate tiles would show as a patchwork.
const TERRAIN_WITHIN_M = 3_000_000;
const EARTHSHINE = 0.09; // the night side shows its features faintly, as in long-exposure photographs
const ATMOSPHERE_SCALE_HEIGHT_M = 8500;
const EXTINCTION_PER_AIRMASS = [0.07, 0.12, 0.22];
const EARTH_MEAN_RADIUS_M = 6371000;

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const VERTEX = `
  in vec3 position;   // sphere: unit direction; patch: position relative to the patch's centre, metres
  in vec3 direction;  // unit direction from the Moon's centre, Moon-fixed
  uniform sampler2D u_height;
  uniform float u_hasHeight;
  uniform float u_scale;
  uniform float u_patch;
  out vec3 v_dir;
  out vec3 v_posEC;

  float heightAt(vec3 d) {
    vec2 ll = vec2(atan(d.y, d.x), asin(clamp(d.z, -1.0, 1.0)));
    vec2 uv = vec2(ll.x / 6.2831853 + 0.5, 0.5 - ll.y / 3.14159265);
    vec2 size = vec2(${HEIGHT_W}.0, ${HEIGHT_H}.0);
    vec2 at = uv * size - 0.5;
    vec2 i = floor(at);
    vec2 f = at - i;
    ivec2 a = ivec2(mod(i.x, size.x), clamp(i.y, 0.0, size.y - 1.0));
    ivec2 b = ivec2(mod(i.x + 1.0, size.x), clamp(i.y + 1.0, 0.0, size.y - 1.0));
    float h00 = texelFetch(u_height, ivec2(a.x, a.y), 0).r;
    float h10 = texelFetch(u_height, ivec2(b.x, a.y), 0).r;
    float h01 = texelFetch(u_height, ivec2(a.x, b.y), 0).r;
    float h11 = texelFetch(u_height, ivec2(b.x, b.y), 0).r;
    return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
  }

  void main() {
    vec3 p;
    if (u_patch > 0.5) {
      p = position;
    } else {
      float h = u_hasHeight > 0.5 ? heightAt(direction) : 0.0;
      p = direction * (${MOON_RADIUS_M}.0 + h) * u_scale;
    }
    v_dir = direction;
    v_posEC = (czm_modelView * vec4(p, 1.0)).xyz;
    gl_Position = czm_modelViewProjection * vec4(p, 1.0);
  }
`;

const FRAGMENT = `
  uniform sampler2D u_color;
  uniform sampler2D u_height;
  uniform float u_hasHeight;
  uniform vec3 u_sunMoon;    // towards the Sun, Moon-fixed
  uniform vec3 u_earthMoon;  // towards the Earth, Moon-fixed
  uniform float u_earthLit;  // how much of the Earth seen from the Moon is in daylight (0 new .. 1 full)
  uniform vec3 u_transmit;   // the Earth's air between the camera and the Moon
  uniform float u_additive;
  uniform vec4 u_cut;        // the detailed patch covers this cap: xyz direction, w cosine of its angle
  uniform float u_patch;
  in vec3 v_dir;
  in vec3 v_posEC;

  float heightAt(vec2 uv) {
    vec2 size = vec2(${HEIGHT_W}.0, ${HEIGHT_H}.0);
    vec2 at = uv * size - 0.5;
    vec2 i = floor(at);
    vec2 f = at - i;
    ivec2 a = ivec2(mod(i.x, size.x), clamp(i.y, 0.0, size.y - 1.0));
    ivec2 b = ivec2(mod(i.x + 1.0, size.x), clamp(i.y + 1.0, 0.0, size.y - 1.0));
    float h00 = texelFetch(u_height, ivec2(a.x, a.y), 0).r;
    float h10 = texelFetch(u_height, ivec2(b.x, a.y), 0).r;
    float h01 = texelFetch(u_height, ivec2(a.x, b.y), 0).r;
    float h11 = texelFetch(u_height, ivec2(b.x, b.y), 0).r;
    return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
  }
  void main() {
    vec3 d = normalize(v_dir);
    if (u_patch < 0.5 && u_cut.w > -1.5 && dot(d, u_cut.xyz) > u_cut.w) discard; // the patch is drawn there

    float lon = atan(d.y, d.x);
    float lat = asin(clamp(d.z, -1.0, 1.0));
    vec2 uv = vec2(lon / 6.2831853 + 0.5, 0.5 + lat / 3.14159265);
    vec3 albedo = texture(u_color, uv).rgb;

    // Relief: the slope of the height map at this point tilts the surface normal.
    vec3 east = normalize(vec3(-d.y, d.x, 0.0) + vec3(1e-6, 0.0, 0.0));
    vec3 north = cross(d, east);
    vec3 n = d;
    if (u_hasHeight > 0.5) {
      vec2 huv = vec2(uv.x, 1.0 - uv.y);
      float step = 1.0 / ${HEIGHT_W}.0;
      float he = heightAt(huv + vec2(step, 0.0)) - heightAt(huv - vec2(step, 0.0));
      float hn = heightAt(huv - vec2(0.0, step)) - heightAt(huv + vec2(0.0, step));
      float metres = 2.0 * 3.14159265 * ${MOON_RADIUS_M}.0 / ${HEIGHT_W}.0;
      vec2 slope = vec2(he / (2.0 * metres * max(cos(lat), 0.05)), hn / (2.0 * metres));
      n = normalize(d - east * slope.x - north * slope.y);
    }

    // Lommel-Seeliger: brightness follows cos(i) / (cos(i) + cos(e)), so the disc is evenly bright to its edge.
    vec3 nEC = normalize(czm_normal * n);
    vec3 sunEC = normalize(czm_normal * u_sunMoon);
    vec3 viewEC = normalize(-v_posEC);
    float mu0 = max(dot(nEC, sunEC), 0.0);
    float mu = max(dot(nEC, viewEC), 0.02);
    float lit = 2.0 * mu0 / (mu0 + mu) * 0.85 + 0.15 * mu0;
    lit *= smoothstep(-0.02, 0.06, dot(d, u_sunMoon)); // the terminator as the body's own shadow, not the bumps'
    vec3 colour = albedo * lit * 1.15;
    // Earthshine: the night side lit faintly by the Earth.
    colour += albedo * vec3(0.55, 0.72, 1.0) * ${EARTHSHINE} * u_earthLit * max(dot(n, u_earthMoon), 0.0);
    colour *= u_transmit;
    out_FragColor = vec4(colour, u_additive > 0.5 ? clamp(max(colour.r, max(colour.g, colour.b)) * 3.0, 0.0, 1.0) : 1.0);
  }
`;

/** UV sphere: directions and indices. */
function sphere(nLon, nLat) {
  const v = [];
  for (let j = 0; j <= nLat; j++) {
    const lat = Math.PI / 2 - (j / nLat) * Math.PI;
    for (let i = 0; i <= nLon; i++) {
      const lon = (i / nLon) * 2 * Math.PI - Math.PI;
      const d = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
      v.push(...d, ...d);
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

export function createMoonBody(viewer) {
  const scene = viewer.scene;
  const context = scene.context;
  const icrfToFixed = new Cesium.Matrix3();
  const axes = new Cesium.IauOrientationAxes();
  const rotation = new Cesium.Matrix3(); // Moon-fixed -> world
  const center = new Cesium.Cartesian3();
  const matrix = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY); // Moon-fixed -> world, no boost
  const primitive = { modelMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY), show: true }; // for older callers

  // ---- textures
  let colour = new Cesium.Texture({ context, width: 1, height: 1, source: { width: 1, height: 1, arrayBufferView: new Uint8Array([90, 90, 90, 255]) } });
  let colourLevel = 0;
  let heightTex = new Cesium.Texture({
    context, width: 1, height: 1, pixelFormat: Cesium.PixelFormat.RED, pixelDatatype: Cesium.PixelDatatype.FLOAT,
    source: { width: 1, height: 1, arrayBufferView: new Float32Array([0]) },
    sampler: new Cesium.Sampler({ minificationFilter: Cesium.TextureMinificationFilter.NEAREST, magnificationFilter: Cesium.TextureMagnificationFilter.NEAREST })
  });
  let heights = null; // Float32Array, metres above the reference radius
  let hasHeight = 0;
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const loadColour = async (url, level) => {
    const blob = await fetch(url).then((r) => r.blob());
    const sampler = new Cesium.Sampler({
      wrapS: Cesium.TextureWrap.REPEAT,
      minificationFilter: Cesium.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
      magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
    });
    let tex;
    if (level < 2) {
      tex = new Cesium.Texture({ context, source: await createImageBitmap(blob, { imageOrientation: 'flipY' }), flipY: false, sampler });
    } else {
      // The big picture goes up to the graphics card in thin strips, one a frame: in one piece (134 MB) it froze a frame.
      const full = await createImageBitmap(blob);
      const W = full.width;
      const H = full.height;
      const STRIP = 256;
      // Plain filtering while it fills in; the mipmapped sampler once every level is there (below).
      const filling = new Cesium.Sampler({
        wrapS: Cesium.TextureWrap.REPEAT,
        minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
        magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
      });
      tex = new Cesium.Texture({ context, width: W, height: H, pixelFormat: Cesium.PixelFormat.RGBA, flipY: false, sampler: filling });
      for (let y = 0; y < H; y += STRIP) {
        const h = Math.min(STRIP, H - y);
        const strip = await createImageBitmap(full, 0, y, W, h, { imageOrientation: 'flipY' });
        tex.copyFrom({ source: strip, xOffset: 0, yOffset: H - y - h });
        strip.close?.();
        await nextFrame();
      }
      // The smaller versions (mipmaps), each scaled by the browser (off the main thread) and uploaded a frame apart:
      // generateMipmap on the 8k picture did it all in one call and froze a frame for about a second.
      const gl = context._gl;
      let w = W;
      let h = H;
      let level = 0;
      while (w > 1 || h > 1) {
        w = Math.max(1, w >> 1);
        h = Math.max(1, h >> 1);
        level++;
        const smaller = await createImageBitmap(full, { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium', imageOrientation: 'flipY' });
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex._texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, smaller); // as level 0 (RGBA8)
        gl.bindTexture(gl.TEXTURE_2D, null);
        smaller.close?.();
        await nextFrame();
      }
      full.close?.();
      tex._hasMipmap = true; // (Cesium's own flag: it counts the memory)
      tex.sampler = sampler;
    }
    if (level < 2) tex.generateMipmap(Cesium.MipmapHint.NICEST);
    colour.destroy();
    colour = tex;
    colourLevel = level;
  };
  let loading = false;
  loadColour('/moon/moon-color-2k.webp', 1).catch(() => {});
  // The detail is brought in a few seconds after start, while the Earth is still, not in the middle of the first flight.
  const warmTimer = setTimeout(() => { if (!loading) loadDetail(); }, 8000);
  const loadDetail = async () => {
    loading = true;
    try {
      await loadColour('/moon/moon-color-8k.webp', 2);
      const h = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./moonHeightWorker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
          worker.terminate();
          if (data.heights) resolve(data.heights);
          else reject(new Error(data.error));
        };
        worker.postMessage({ url: new URL('/moon/moon-height-8ppd.png', location.href).href, width: HEIGHT_W, height: HEIGHT_H });
      });
      heights = h;
      const tex = new Cesium.Texture({
        context, width: HEIGHT_W, height: HEIGHT_H, pixelFormat: Cesium.PixelFormat.RED, pixelDatatype: Cesium.PixelDatatype.FLOAT, flipY: false,
        sampler: new Cesium.Sampler({ minificationFilter: Cesium.TextureMinificationFilter.NEAREST, magnificationFilter: Cesium.TextureMagnificationFilter.NEAREST })
      });
      for (let y = 0; y < HEIGHT_H; y += 120) {
        const rows = Math.min(120, HEIGHT_H - y);
        tex.copyFrom({ source: { width: HEIGHT_W, height: rows, arrayBufferView: h.subarray(y * HEIGHT_W, (y + rows) * HEIGHT_W) }, xOffset: 0, yOffset: y });
        await nextFrame();
      }
      heightTex.destroy();
      heightTex = tex;
      hasHeight = 1;
    } catch (e) {
      console.warn('Moon detail unavailable:', e);
    }
  };

  /** Height of the ground (metres above the reference radius) in a Moon-fixed direction, from the height map. */
  const groundHeight = (d) => {
    if (!heights) return 0;
    const lon = Math.atan2(d.y, d.x);
    const lat = Math.asin(Math.max(-1, Math.min(1, d.z)));
    const x = (lon / (2 * Math.PI) + 0.5) * HEIGHT_W - 0.5;
    const y = (0.5 - lat / Math.PI) * HEIGHT_H - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.max(0, Math.min(HEIGHT_H - 2, Math.floor(y)));
    const fx = x - x0;
    const fy = Math.max(0, Math.min(1, y - y0));
    const at = (i, j) => heights[j * HEIGHT_W + (((i % HEIGHT_W) + HEIGHT_W) % HEIGHT_W)];
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };

  // ---- meshes
  const attributeLocations = { position: 0, direction: 1 };
  const program = Cesium.ShaderProgram.fromCache({ context, vertexShaderSource: VERTEX, fragmentShaderSource: FRAGMENT, attributeLocations });
  const vertexArrayOf = (v, i) => {
    const vb = Cesium.Buffer.createVertexBuffer({ context, typedArray: v, usage: Cesium.BufferUsage.STATIC_DRAW });
    const ib = Cesium.Buffer.createIndexBuffer({ context, typedArray: i, usage: Cesium.BufferUsage.STATIC_DRAW, indexDatatype: Cesium.IndexDatatype.UNSIGNED_INT });
    const f = Cesium.ComponentDatatype.FLOAT;
    return new Cesium.VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer: vb, componentsPerAttribute: 3, componentDatatype: f, offsetInBytes: 0, strideInBytes: 24 },
        { index: 1, vertexBuffer: vb, componentsPerAttribute: 3, componentDatatype: f, offsetInBytes: 12, strideInBytes: 24 }
      ],
      indexBuffer: ib
    });
  };
  const globe = sphere(512, 256);
  const globeVA = vertexArrayOf(globe.v, globe.i);
  const opaque = Cesium.RenderState.fromCache({ depthTest: { enabled: true }, depthMask: true, cull: { enabled: true, face: Cesium.CullFace.BACK } });
  const additive = Cesium.RenderState.fromCache({
    depthTest: { enabled: true }, depthMask: false, cull: { enabled: true, face: Cesium.CullFace.BACK },
    blending: {
      enabled: true, equationRgb: Cesium.BlendEquation.ADD, equationAlpha: Cesium.BlendEquation.ADD,
      functionSourceRgb: Cesium.BlendFunction.ONE, functionDestinationRgb: Cesium.BlendFunction.ONE,
      functionSourceAlpha: Cesium.BlendFunction.ZERO, functionDestinationAlpha: Cesium.BlendFunction.ONE
    }
  });

  const u = {
    scale: 1, additive: 0, transmit: new Cesium.Cartesian3(1, 1, 1), sun: new Cesium.Cartesian3(1, 0, 0), earth: new Cesium.Cartesian3(-1, 0, 0),
    earthLit: 1, cut: new Cesium.Cartesian4(0, 0, 1, -2)
  };
  const uniformsFor = (isPatch) => ({
    u_color: () => colour,
    u_height: () => heightTex,
    u_hasHeight: () => hasHeight,
    u_scale: () => u.scale,
    u_patch: () => (isPatch ? 1 : 0),
    u_sunMoon: () => u.sun,
    u_earthMoon: () => u.earth,
    u_earthLit: () => u.earthLit,
    u_transmit: () => u.transmit,
    u_additive: () => u.additive,
    u_cut: () => u.cut
  });
  const globeCommand = new Cesium.DrawCommand({
    vertexArray: globeVA, shaderProgram: program, primitiveType: Cesium.PrimitiveType.TRIANGLES, modelMatrix: matrix,
    boundingVolume: new Cesium.BoundingSphere(new Cesium.Cartesian3(), MOON_RADIUS_M * BOOST + 12000), renderState: opaque,
    pass: Cesium.Pass.OPAQUE, uniformMap: uniformsFor(false)
  });

  // The detailed patch under the camera.
  let patch = null; // { command, va, dir: Cartesian3, size }
  const buildPatch = (dir, size) => {
    const east = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(Cesium.Cartesian3.UNIT_Z, dir, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    if (!Number.isFinite(east.x)) Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_X, east);
    const north = Cesium.Cartesian3.cross(dir, east, new Cesium.Cartesian3());
    const c = Cesium.Cartesian3.multiplyByScalar(dir, MOON_RADIUS_M + groundHeight(dir), new Cesium.Cartesian3());
    const v = new Float32Array(PATCH_N * PATCH_N * 6);
    const d = new Cesium.Cartesian3();
    for (let j = 0; j < PATCH_N; j++) {
      for (let i = 0; i < PATCH_N; i++) {
        // Denser towards the middle, where you are.
        const sx = (i / (PATCH_N - 1)) * 2 - 1;
        const sy = (j / (PATCH_N - 1)) * 2 - 1;
        const x = Math.sign(sx) * sx * sx * size * 0.5;
        const y = Math.sign(sy) * sy * sy * size * 0.5;
        d.x = dir.x * MOON_RADIUS_M + east.x * x + north.x * y;
        d.y = dir.y * MOON_RADIUS_M + east.y * x + north.y * y;
        d.z = dir.z * MOON_RADIUS_M + east.z * x + north.z * y;
        Cesium.Cartesian3.normalize(d, d);
        const r = MOON_RADIUS_M + groundHeight(d);
        const k = (j * PATCH_N + i) * 6;
        v[k] = d.x * r - c.x;
        v[k + 1] = d.y * r - c.y;
        v[k + 2] = d.z * r - c.z;
        v[k + 3] = d.x;
        v[k + 4] = d.y;
        v[k + 5] = d.z;
      }
    }
    const idx = new Uint32Array((PATCH_N - 1) * (PATCH_N - 1) * 6);
    let n = 0;
    for (let j = 0; j < PATCH_N - 1; j++) {
      for (let i = 0; i < PATCH_N - 1; i++) {
        const a = j * PATCH_N + i;
        const b = a + PATCH_N;
        // Wound to face outwards like the sphere.
        idx[n++] = a; idx[n++] = a + 1; idx[n++] = b;
        idx[n++] = a + 1; idx[n++] = b + 1; idx[n++] = b;
      }
    }
    const va = vertexArrayOf(v, idx);
    const local = Cesium.Matrix4.fromTranslation(c);
    const model = Cesium.Matrix4.multiply(matrix, local, new Cesium.Matrix4());
    patch?.va.destroy();
    patch = {
      va, dir: Cesium.Cartesian3.clone(dir), size, local,
      command: new Cesium.DrawCommand({
        vertexArray: va, shaderProgram: program, primitiveType: Cesium.PrimitiveType.TRIANGLES, modelMatrix: model,
        boundingVolume: new Cesium.BoundingSphere(new Cesium.Cartesian3(), size + 20000), renderState: Cesium.RenderState.fromCache({ depthTest: { enabled: true }, depthMask: true, cull: { enabled: false } }),
        pass: Cesium.Pass.OPAQUE, uniformMap: uniformsFor(true)
      })
    };
    // The sphere leaves out a cap a little smaller than the patch, so the two overlap without a seam.
    const half = (size * 0.5 * 0.9) / MOON_RADIUS_M;
    u.cut = new Cesium.Cartesian4(dir.x, dir.y, dir.z, Math.cos(half));
  };

  // ---- each frame
  const camMoon = new Cesium.Cartesian3();
  const sunWC = new Cesium.Cartesian3();
  const toMoonFrame = new Cesium.Matrix3();
  const scratch = new Cesium.Cartesian3();
  const scratch2 = new Cesium.Cartesian3();
  const update = (time) => {
    if (!Cesium.Transforms.computeIcrfToFixedMatrix(time, icrfToFixed)) Cesium.Transforms.computeTemeToPseudoFixedMatrix(time, icrfToFixed);
    const r = axes.evaluate(time, rotation);
    if (!r) return false;
    Cesium.Matrix3.transpose(rotation, rotation);
    Cesium.Matrix3.multiply(icrfToFixed, rotation, rotation);
    Cesium.Simon1994PlanetaryPositions.computeMoonPositionInEarthInertialFrame(time, center);
    Cesium.Matrix3.multiplyByVector(icrfToFixed, center, center);
    if (![center.x, center.y, center.z].every(Number.isFinite)) return false;
    Cesium.Matrix4.fromRotationTranslation(rotation, center, matrix);
    Cesium.Matrix4.clone(matrix, primitive.modelMatrix);
    if (patch) {
      Cesium.Matrix4.multiply(matrix, patch.local, patch.command.modelMatrix);
      // Draw commands are culled against a bounding sphere in world space.
      Cesium.BoundingSphere.transform(new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, patch.size + 20000), patch.command.modelMatrix, patch.command.boundingVolume);
    }
    Cesium.BoundingSphere.transform(new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, MOON_RADIUS_M * BOOST + 12000), matrix, globeCommand.boundingVolume);
    return true;
  };

  let enabled = true;
  const removePre = scene.preRender.addEventListener((sc, time) => {
    if (!update(time)) return;
    const cam = scene.camera.positionWC;
    const dist = Cesium.Cartesian3.distance(cam, center);
    u.scale = 1 + (BOOST - 1) * smooth(BOOST_NONE_WITHIN_M, BOOST_FULL_BEYOND_M, dist);

    Cesium.Matrix3.transpose(rotation, toMoonFrame);
    // The Sun's place, computed here: Cesium's own is only filled in later in the frame.
    Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(time, sunWC);
    Cesium.Matrix3.multiplyByVector(icrfToFixed, sunWC, sunWC);
    Cesium.Matrix3.multiplyByVector(toMoonFrame, Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(sunWC, center, scratch), scratch), u.sun);
    Cesium.Matrix3.multiplyByVector(toMoonFrame, Cesium.Cartesian3.normalize(Cesium.Cartesian3.negate(center, scratch), scratch), u.earth);
    // Earth's phase seen from the Moon: lit fraction of the Earth facing it.
    u.earthLit = 0.5 - 0.5 * Cesium.Cartesian3.dot(Cesium.Cartesian3.normalize(sunWC, scratch2), Cesium.Cartesian3.normalize(center, scratch));

    // Camera in the Moon's frame: how high above its ground.
    Cesium.Matrix3.multiplyByVector(toMoonFrame, Cesium.Cartesian3.subtract(cam, center, scratch), camMoon);
    const camR = Cesium.Cartesian3.magnitude(camMoon);
    const dir = Cesium.Cartesian3.normalize(camMoon, scratch2);
    const above = camR - MOON_RADIUS_M - groundHeight(dir);

    if (!loading && dist < 200_000_000) loadDetail();
    if (above < PATCH_BELOW_M && heights) {
      // Sizes in steps of four, and rebuilt only when well off the middle or a step away: each rebuild swaps the ground
      // under you, which flickered while zooming.
      const want = Math.min(600_000, Math.max(12_000, above * 10));
      const size = 12_000 * 4 ** Math.round(Math.log(want / 12_000) / Math.log(4));
      const moved = patch ? Math.acos(Math.min(1, Cesium.Cartesian3.dot(patch.dir, dir))) * MOON_RADIUS_M : Infinity;
      if (!patch || moved > patch.size / 5 || size !== patch.size) buildPatch(dir, size);
    } else if (patch) {
      patch.va.destroy();
      patch = null;
      u.cut = new Cesium.Cartesian4(0, 0, 1, -2);
    }

    // Seen through the Earth's air: added to the sky, dimmed and reddened along the way.
    const earthR = Cesium.Cartesian3.magnitude(cam);
    const camHeight = Math.max(0, earthR - EARTH_MEAN_RADIUS_M);
    const inAir = camHeight < 150_000;
    u.additive = inAir ? 1 : 0;
    if (terrain) {
      const near = enabled && !inAir && dist < TERRAIN_WITHIN_M;
      terrain.show = near;
      if (near) {
        Cesium.Matrix4.clone(matrix, terrain.modelMatrix);
        const cs = terrain.customShader;
        const view3 = Cesium.Matrix4.getMatrix3(scene.camera.viewMatrix, new Cesium.Matrix3());
        const toEC = (dirMoon) => {
          const w = Cesium.Matrix3.multiplyByVector(rotation, dirMoon, new Cesium.Cartesian3());
          return Cesium.Cartesian3.normalize(Cesium.Matrix3.multiplyByVector(view3, w, w), w);
        };
        cs.setUniform('u_sunEC', toEC(u.sun));
        cs.setUniform('u_earthEC', toEC(u.earth));
        cs.setUniform('u_centerEC', Cesium.Matrix4.multiplyByPoint(scene.camera.viewMatrix, center, new Cesium.Cartesian3()));
        cs.setUniform('u_earthLit', u.earthLit);
      }
    }
    globeCommand.renderState = inAir ? additive : opaque;
    globeCommand.pass = inAir ? Cesium.Pass.TRANSLUCENT : Cesium.Pass.OPAQUE;
    if (inAir) {
      const density = Math.exp(-camHeight / ATMOSPHERE_SCALE_HEIGHT_M);
      const up = Cesium.Cartesian3.normalize(cam, scratch);
      const toMoon = Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(center, cam, scratch2), scratch2);
      const sinEl = Cesium.Math.clamp(Cesium.Cartesian3.dot(up, toMoon), -0.2, 1);
      const elDeg = (Math.asin(sinEl) * 180) / Math.PI;
      let airmass = 1 / (sinEl + 0.50572 * Math.pow(Math.max(elDeg, -4) + 6.07995, -1.6364));
      airmass = Cesium.Math.clamp(airmass, 1, 38) * density;
      u.transmit.x = Math.exp(-EXTINCTION_PER_AIRMASS[0] * airmass);
      u.transmit.y = Math.exp(-EXTINCTION_PER_AIRMASS[1] * airmass);
      u.transmit.z = Math.exp(-EXTINCTION_PER_AIRMASS[2] * airmass);
    } else {
      u.transmit.x = u.transmit.y = u.transmit.z = 1;
    }

    // Where its disc is on screen, for the sky (which must not wash it out like the stars).
    const disc = (scene.moonDisc ??= new Cesium.Cartesian4(0, 0, 0, 0));
    disc.w = 0;
    const win = Cesium.SceneTransforms.worldToDrawingBufferCoordinates(scene, center, new Cesium.Cartesian2());
    if (win && enabled) {
      const fovy = scene.camera.frustum.fovy ?? 1;
      disc.x = win.x / scene.drawingBufferWidth;
      disc.y = 1 - win.y / scene.drawingBufferHeight;
      // Radius in screen heights: the tangent of the angle to the edge (the edge, seen from close, is nearer than the centre).
      disc.z = 0.5 * Math.tan(Math.asin(Math.min(0.999, (MOON_RADIUS_M * u.scale) / dist))) / Math.tan(fovy / 2);
      // 2: the Moon is nearer than the Earth, so it is in front of anything of the Earth's behind it on screen.
      disc.w = dist < Cesium.Cartesian3.magnitude(cam) ? 2 : 1;
    }
  });

  // Cesium Moon Terrain (ion asset): the real Moon streamed as 3D tiles, LRO pictures and heights down to fine detail.
  // Used from closer than TERRAIN_WITHIN_M (from further away, and through the Earth's air, the sphere above). Needs the
  // asset added to the Cesium ion account; without it the sphere is used all the way down.
  let terrain = null;
  // The ground as the detailed terrain has it. The height map above has a point every 3.8 km, so on rough ground the
  // camera could end up inside the real surface. Near the ground a ray is cast down onto the terrain (a few times a
  // second, only close in), and its height is used where it is higher.
  const detail = { dir: new Cesium.Cartesian3(), h: 0, valid: false, t: 0 };
  const probeRay = new Cesium.Ray();
  const rotT = new Cesium.Matrix3();
  const surfaceHeight = (d) => {
    const base = groundHeight(d);
    if (!terrain?.show) {
      detail.valid = false;
      return base;
    }
    const now = performance.now();
    const closeIn = Cesium.Cartesian3.distance(scene.camera.positionWC, center) < MOON_RADIUS_M + 80_000;
    const off = detail.valid ? Math.acos(Math.min(1, Cesium.Cartesian3.dot(d, detail.dir))) : Infinity;
    if (closeIn && (now - detail.t > 120 || (detail.valid && off > 0.002))) {
      detail.t = now;
      // From 40 km above the reference radius, straight down.
      const up = Cesium.Matrix3.multiplyByVector(rotation, d, new Cesium.Cartesian3());
      // From 3 km above the camera, straight down (a short ray: a long one loses its precision at this distance).
      const camR = Cesium.Cartesian3.distance(scene.camera.positionWC, center);
      Cesium.Cartesian3.add(center, Cesium.Cartesian3.multiplyByScalar(up, Math.max(camR, MOON_RADIUS_M) + 3000, new Cesium.Cartesian3()), probeRay.origin);
      Cesium.Cartesian3.negate(up, probeRay.direction);
      const hit = scene.pickFromRay(probeRay, []);
      if (hit?.position) {
        Cesium.Matrix3.transpose(rotation, rotT);
        const local = Cesium.Matrix3.multiplyByVector(rotT, Cesium.Cartesian3.subtract(hit.position, center, new Cesium.Cartesian3()), new Cesium.Cartesian3());
        detail.h = Cesium.Cartesian3.magnitude(local) - MOON_RADIUS_M;
        Cesium.Cartesian3.clone(d, detail.dir);
        detail.valid = true;
      }
    }
    return detail.valid && off < 0.01 ? Math.max(base - 400, detail.h) : base;
  };
  Cesium.Cesium3DTileset.fromIonAssetId(MOON_TERRAIN_ASSET, { maximumScreenSpaceError: 6 })
    .then((tileset) => {
      tileset.customShader = new Cesium.CustomShader({
        lightingModel: Cesium.LightingModel.UNLIT,
        uniforms: {
          u_sunEC: { type: Cesium.UniformType.VEC3, value: new Cesium.Cartesian3(1, 0, 0) },
          u_earthEC: { type: Cesium.UniformType.VEC3, value: new Cesium.Cartesian3(-1, 0, 0) },
          u_centerEC: { type: Cesium.UniformType.VEC3, value: new Cesium.Cartesian3(0, 0, -1) },
          u_earthLit: { type: Cesium.UniformType.FLOAT, value: 1 }
        },
        // Lit as the sphere is (Lommel-Seeliger, earthshine), all in eye space: the tiles each have their own frames,
        // so the surface's slope comes from the drawn geometry itself and the Sun's direction is given in eye space.
        fragmentShaderText: `
          void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
            vec3 p = fsInput.attributes.positionEC;
            vec3 n = normalize(cross(dFdx(p), dFdy(p)));
            if (dot(n, -p) < 0.0) n = -n;
            vec3 up = normalize(p - u_centerEC);
            vec3 view = normalize(-p);
            float mu0 = max(dot(n, u_sunEC), 0.0);
            float mu = max(dot(n, view), 0.02);
            float lit = 2.0 * mu0 / (mu0 + mu) * 0.85 + 0.15 * mu0;
            lit *= smoothstep(-0.02, 0.06, dot(up, u_sunEC)); // the terminator as the body's own shadow
            vec3 albedo = material.diffuse;
            material.diffuse = albedo * lit * 1.9 + albedo * vec3(0.55, 0.72, 1.0) * ${EARTHSHINE} * u_earthLit * max(dot(up, u_earthEC), 0.0);
          }
        `
      });
      tileset.show = false;
      scene.primitives.add(tileset);
      terrain = tileset;
    })
    .catch(() => {}); // not on this account: the sphere does it all

  const body = {
    update(frameState) {
      if (!enabled || !frameState.passes.render) return;
      if (terrain?.show) return; // the real terrain is drawn instead
      frameState.commandList.push(globeCommand);
      if (patch && !u.additive) frameState.commandList.push(patch.command);
    },
    isDestroyed: () => false,
    destroy() {}
  };
  scene.primitives.add(body);

  return {
    primitive, // modelMatrix: Moon-fixed -> world (true scale), for code that only needs where it is
    radius: MOON_RADIUS_M,
    get center() {
      return center;
    },
    /** Moon-fixed -> world rotation. */
    get rotation() {
      return rotation;
    },
    get scale() {
      return u.scale;
    },
    groundHeight,
    surfaceHeight,
    setVisible(on) {
      enabled = !!on;
    },
    destroy() {
      removePre();
      scene.primitives.remove(body);
      globeVA.destroy();
      patch?.va.destroy();
      colour.destroy();
      heightTex.destroy();
    }
  };
}
