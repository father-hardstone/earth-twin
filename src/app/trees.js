import * as Cesium from 'cesium';
import { ESRI_WORLD_IMAGERY_TILES } from '../config/endpoints.js';
import { AREA_ZOOM, createOsmTrees } from './osmTrees.js';

/**
 * 3D trees near the ground (a first test of greenery).
 *
 * Forests come from Esri's 10 m land cover map ("trees" class), trimmed with the satellite photo so that roofs and roads
 * inside it stay clear. City, park and street trees are too small for that map and come from OpenStreetMap, tree by
 * tree (osmTrees.js). Each tree takes its colour from the photo under it. They are drawn by instancing:
 * a few small meshes, repeated by the graphics card once per tree.
 *
 * Near the camera (cells, ~450 m) every tree is planted with the detailed shapes and shadows; farther out, out to
 * FAR_RANGE_M, one region of sparser forest with the simple shapes: planted at once wherever a coarse land cover image
 * says trees, then trimmed on the graphics card by a sharp one (a few requests for the whole region). The two
 * cross-fade, so the forest has no edge.
 */
const LAND_COVER =
  'https://ic.imagery1.arcgis.com/arcgis/rest/services/Sentinel2_10m_LandCover/ImageServer/exportImage';
const TREES_RGB = [53, 130, 33]; // the map's colour for "trees"
const CELL_ZOOM = 16; // one cell = one web-mercator tile, ~450 m in mid latitudes
const PHOTO_ZOOM = CELL_ZOOM + 1;
const SPACING_M = 7;
const APPEAR_BELOW_M = 350; // camera height above ground; they start to grow in 150 m higher
const RANGE_M = 800; // trees shrink away towards this distance from the camera
const BUILD_RADIUS_M = 600;
const NEAR_M = 350; // cells closer than this get the detailed tree and ground shadows
const MAX_CELLS = 48;
const NEAR_PARALLEL = 3; // cells planted at the same time
// The far forest: one region around the camera (~20 km square), planted at once from a coarse land cover image, then
// trimmed on the graphics card by a sharp one. Sparser trees with the simple shapes; they grow in where the near trees
// shrink away, out to FAR_RANGE_M. A new region is planted (and swapped in) after the camera has moved RECENTRE_M.
const FAR_RANGE_M = 10000;
const FULL_DENSITY_M = 4000; // beyond this, fewer trees with wider crowns (same canopy, a fraction of the trees)
const REGION_HALF_M = FAR_RANGE_M;
const RECENTRE_M = 3000;
const FAR_SPACING_M = 14;
const FAR_APPEAR_BELOW_M = 3000; // camera height above ground; they start to grow in 400 m higher
const COARSE_PX = 512; // ~39 m a pixel: where to plant, at once
const SHARP_PX = 2048; // ~10 m a pixel (the map's own): which of those to keep
const REGION_HEIGHTS = 129; // terrain grid over the region (~155 m)
const REGION_CHUNKS = 6; // 6 x 6 chunks, each its own buffer (small uploads, culled separately)
const PHOTO_ZOOM_FAR = 12; // colour for the far trees (~30 m a pixel; usually cached)
const HEIGHT_GRID = 33;
const MERC = 20037508.342789244;
const STRIDE = 9; // floats per tree: x y z, radius height seed, r g b

const tileX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};
const lonAt = (x, z) => (x / 2 ** z) * 360 - 180;
const latAt = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

// Same tree every time for the same spot on Earth.
const rand = (a, b, c) => {
  let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// ---------------------------------------------------------------- shapes (unit size: radius 1, height 1)
// Each vertex: x y z, part (0 bark, 1 leaves, 2 needles, 3 ground shadow), then the direction it is lit from.

function addShape(out, verts, normals, tris, part) {
  const base = out.v.length / 7;
  verts.forEach(([x, y, z], k) => {
    const n = normals[k];
    const l = Math.hypot(...n) || 1;
    out.v.push(x, y, z, part, n[0] / l, n[1] / l, n[2] / l);
  });
  for (const t of tris) out.i.push(base + t[0], base + t[1], base + t[2]);
}

function icosahedron() {
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => {
    const l = Math.hypot(...p);
    return p.map((c) => c / l);
  });
  const f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6],
    [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  return { v, f };
}

/** A ball of leaves at (x, y, z), lit partly as itself and partly as a piece of the whole crown around `heart`. */
function clump(out, [x, y, z, across, up], heart) {
  const ico = icosahedron();
  const verts = ico.v.map((p) => [x + p[0] * across, y + p[1] * across, z + p[2] * up]);
  const normals = verts.map((q, k) => [
    ico.v[k][0] * 0.6 + q[0] * 0.9,
    ico.v[k][1] * 0.6 + q[1] * 0.9,
    ico.v[k][2] * 0.6 + (q[2] - heart) * 2.2
  ]);
  addShape(out, verts, normals, ico.f, 1);
}

function trunk(out, height, r = 0.085) {
  const v = [[r, 0, 0], [0, r, 0], [-r, 0, 0], [0, -r, 0], [r * 0.6, 0, height], [0, r * 0.6, height], [-r * 0.6, 0, height], [0, -r * 0.6, height]];
  const normals = v.map(([x, y]) => [x, y, 0]);
  const f = [0, 1, 2, 3].flatMap((k) => {
    const n = (k + 1) % 4;
    return [[k, n, 4 + n], [k, 4 + n, 4 + k]];
  });
  addShape(out, v, normals, f, 0);
}

/** Broad-leaved tree: a crown of overlapping leaf clumps on a trunk. Far away, a single clump. */
function broadleaf(detailed) {
  const out = { v: [], i: [] };
  if (!detailed) {
    clump(out, [0, 0, 0.62, 0.95, 0.38], 0.62);
    return out;
  }
  const clumps = [[0, 0, 0.62, 0.66, 0.27], [0.06, -0.04, 0.85, 0.46, 0.16]];
  for (let k = 0; k < 5; k++) {
    const a = k * 1.2566 + 0.4;
    clumps.push([Math.cos(a) * 0.56, Math.sin(a) * 0.56, [0.52, 0.66, 0.56, 0.73, 0.49][k], [0.46, 0.4, 0.5, 0.38, 0.44][k], 0.17]);
  }
  clumps.forEach((c) => clump(out, c, 0.62));
  trunk(out, 0.5);
  return out;
}

/** Scots-pine kind: a bare stem with a few flat clouds of needles up top. */
function pine(detailed) {
  const out = { v: [], i: [] };
  const clumps = detailed
    ? [[0, 0, 0.8, 0.78, 0.11], [0.34, 0.2, 0.67, 0.56, 0.08], [-0.36, -0.12, 0.72, 0.5, 0.08], [-0.05, 0.1, 0.92, 0.46, 0.08], [0.1, -0.42, 0.62, 0.38, 0.06]]
    : [[0, 0, 0.78, 0.85, 0.2]];
  clumps.forEach((c) => clump(out, c, 0.74));
  out.v.forEach((_, k) => { if (k % 7 === 3) out.v[k] = 2; }); // needles, not leaves
  if (detailed) trunk(out, 0.8, 0.07);
  return out;
}

/** Spruce: drooping whorls of branches, each a jagged star, narrowing to the tip. */
function spruce(detailed) {
  const out = { v: [], i: [] };
  const tiers = detailed ? 6 : 1;
  const points = detailed ? 7 : 6;
  for (let t = 0; t < tiers; t++) {
    const f = detailed ? t / tiers : 0;
    const bottom = 0.14 + f * 0.74;
    const top = detailed ? Math.min(1, bottom + 0.27) : 1;
    const radius = 1 - f * 0.78;
    const verts = [[0, 0, top]];
    const normals = [[0, 0, 1]];
    const around = detailed ? points * 2 : points;
    for (let k = 0; k < around; k++) {
      const a = (k / around) * Math.PI * 2 + t * 0.9;
      const tip = !detailed || k % 2 === 0;
      const rr = radius * (tip ? 1 : 0.52);
      verts.push([Math.cos(a) * rr, Math.sin(a) * rr, bottom + (tip ? -0.035 : 0.045)]);
      normals.push([Math.cos(a) * 1.2, Math.sin(a) * 1.2, tip ? 0.45 : 0.9]);
    }
    addShape(out, verts, normals, Array.from({ length: around }, (_, k) => [0, 1 + k, 1 + ((k + 1) % around)]), 2);
  }
  if (detailed) trunk(out, 0.4);
  return out;
}

function disc() {
  const out = { v: [], i: [] };
  const verts = [[0, 0, 0]];
  for (let k = 0; k < 8; k++) verts.push([Math.cos((k / 8) * Math.PI * 2), Math.sin((k / 8) * Math.PI * 2), 0]);
  addShape(out, verts, verts.map(() => [0, 0, 1]), Array.from({ length: 8 }, (_, k) => [0, 1 + k, 1 + ((k + 1) % 8)]), 3);
  return out;
}

// ---------------------------------------------------------------- shaders

const VERTEX = `
  in vec4 shape;      // unit mesh position, part (0 trunk, 1 leaves, 2 needles, 3 ground shadow)
  in vec3 place;      // east, north, up of the foot, metres
  in vec3 size;       // crown radius, height, seed
  in vec3 tint;       // colour of the photo at the foot
  in vec3 norm;       // direction the vertex is lit from, unit mesh
  uniform float u_appear;
  uniform vec4 u_fade;  // grow in between x and y metres away, shrink away between z and w
  uniform vec3 u_sunLocal;
  uniform sampler2D u_mask; // far trees: the sharp land cover of their region (red = trees), applied once it arrives
  uniform vec3 u_maskBox;   // x: on (0/1), y, z: the region's half width east and north (m), centred on the frame
  out vec3 v_local;
  out vec3 v_normal;
  out vec3 v_tint;
  out float v_part;
  out float v_seed;
  out float v_dist;
  out float v_up;      // 0 at the foot, 1 at the top
  out vec3 v_eyeNormal;
  out vec3 v_eyePos;

  float hash(float n) { return fract(sin(n) * 43758.5453); }

  void main() {
    float part = shape.w;
    float seed = size.z;
    float dist = length((czm_modelView * vec4(place, 1.0)).xyz);
    // Fading in and out with distance thins the forest rather than shrinking it: every tree keeps its full size and
    // drops out at its own point in the band (shrinking made the far forest look stunted toward the horizon).
    float keep = smoothstep(u_fade.x, u_fade.y, dist) * (1.0 - smoothstep(u_fade.z, u_fade.w, dist));
    float grow = u_appear * step(fract(seed * 13.37 + 0.31), keep);
    if (u_maskBox.x > 0.5) {
      // Planted from the coarse map; the sharp one takes away those standing on roads, fields, water, clearings.
      vec2 uv = vec2(place.x / (2.0 * u_maskBox.y) + 0.5, 0.5 - place.y / (2.0 * u_maskBox.z));
      grow *= step(0.5, textureLod(u_mask, uv, 0.0).r);
    }
    vec3 p = shape.xyz;
    vec3 n;
    if (part > 2.5) {
      // Shadow: a flat blob thrown away from the Sun.
      vec2 away = -u_sunLocal.xy / max(u_sunLocal.z, 0.25);
      vec3 foot = vec3(away * size.y * 0.55, 0.0);
      vec3 q = vec3(p.xy * size.x * 1.15, 0.7) + foot;
      v_local = p;
      v_normal = vec3(0.0, 0.0, 1.0);
      v_tint = tint;
      v_part = part;
      v_seed = seed;
      v_dist = dist;
      gl_Position = czm_modelViewProjection * vec4(place + q * grow, 1.0);
      return;
    }
    float a = seed * 6.2831853;
    mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
    p.xy = turn * p.xy;
    n = vec3(turn * norm.xy, norm.z);
    if (part > 0.5) {
      // Each vertex in or out by its own amount, and the whole crown a little off-centre and leaning: no two alike.
      float lump = 0.8 + 0.4 * hash(float(gl_VertexID) * 12.9898 + seed * 78.233);
      p.xy *= lump;
      p.z += (lump - 1.0) * 0.07;
    }
    p.xy += vec2(fract(seed * 17.3) - 0.5, fract(seed * 29.7) - 0.5) * 0.3 * p.z * p.z;
    vec3 q = vec3(p.xy * size.x, p.z * size.y);
    v_up = p.z;
    v_eyeNormal = (czm_modelView * vec4(normalize(n), 0.0)).xyz;
    v_eyePos = (czm_modelView * vec4(place + q * grow, 1.0)).xyz;
    v_local = q;
    v_normal = n;
    v_tint = tint;
    v_part = part;
    v_seed = seed;
    v_dist = dist;
    gl_Position = czm_modelViewProjection * vec4(place + q * grow, 1.0);
  }
`;

const FRAGMENT = `
  uniform vec3 u_sunLocal;
  in vec3 v_local;
  in vec3 v_normal;
  in vec3 v_tint;
  in float v_part;
  in float v_seed;
  in float v_dist;
  in float v_up;
  in vec3 v_eyeNormal;
  in vec3 v_eyePos;

  float hash3(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }

  float noise3(vec3 p) { // smooth, so leaf clusters have no square edges
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y);
    float b = mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y);
    return mix(a, b, f.z);
  }

  void main() {
    // The same day/night fall-off the ground has.
    float day = mix(0.3, 1.0, clamp(u_sunLocal.z * 5.0 + 0.3, 0.0, 1.0)); // with the ground's night floor
    if (v_part > 2.5) {
      float a = 0.42 * smoothstep(1.0, 0.35, length(v_local.xy)) * smoothstep(0.02, 0.25, u_sunLocal.z);
      out_FragColor = vec4(0.0, 0.01, 0.02, a);
      return;
    }
    // Foliage is the photo's colour, pulled a little towards leaf green, each tree a touch different.
    vec3 leaf = v_tint * mix(vec3(0.92, 1.08, 0.78), vec3(1.14, 1.04, 0.72), fract(v_seed * 7.13));
    leaf = mix(leaf, vec3(0.13, 0.21, 0.07), 0.3);
    if (v_part > 1.5) leaf *= vec3(0.74, 0.84, 0.86);
    leaf *= 0.9 + 0.35 * fract(v_seed * 3.77);
    vec3 col = v_part < 0.5 ? vec3(0.17, 0.12, 0.08) : leaf;

    vec3 n = normalize(v_normal);
    // Clumps of leaves: broken light and dark, faded out where they would be smaller than a pixel.
    float fine = 1.0 - smoothstep(150.0, 450.0, v_dist);
    float clump = (noise3(v_local * 2.1 + v_seed * 91.0) - 0.5) * 1.3 + (noise3(v_local * 5.3) - 0.5) * 0.7;
    // Ragged outline: nibble the edges of the crown into leaf clusters instead of a clean cone or ball.
    if (v_part > 0.5 && fine > 0.5 && clump < -0.12 && abs(dot(normalize(v_eyeNormal), normalize(v_eyePos))) < 0.45) discard;
    n = normalize(n + clump * fine * vec3(0.9, -0.7, 0.6));
    float sun = max(dot(n, u_sunLocal), 0.0);
    float height = clamp(n.z * 0.5 + 0.5, 0.0, 1.0);
    float light = 0.34 + 0.24 * height + 0.95 * sun;
    light *= 1.0 + clump * 0.55 * fine;
    light *= mix(0.5, 1.08, smoothstep(0.15, 0.85, v_up)); // shade down between the trees
    out_FragColor = vec4(col * light * day, 1.0);
  }
`;

// ---------------------------------------------------------------- layer

export function createTreeLayer(viewer, { enabled = true } = {}) {
  const scene = viewer.scene;
  const context = scene.context;
  const cells = new Map(); // "x/y" -> { state, commands..., used }
  let on = enabled;
  let building = 0; // cells being planted now
  const pending = new Set(); // their keys
  let shared = null;
  let visible = [];
  let appearHeight = 0;
  let farAppearHeight = 0;
  const NEAR_FADE = new Cesium.Cartesian4(-2, -1, RANGE_M * 0.7, RANGE_M);
  const FAR_FADE = new Cesium.Cartesian4(RANGE_M * 0.7, RANGE_M, FAR_RANGE_M * 0.6, FAR_RANGE_M); // thin out gently
  const NO_MASK = new Cesium.Cartesian3(0, 1, 1);
  let region = null; // the far forest around the camera (drawn)
  let nextRegion = null; // the one being planted to replace it
  const osm = createOsmTrees();
  const osmArea = (cx, cy) => osm.area(cx >> (CELL_ZOOM - AREA_ZOOM), cy >> (CELL_ZOOM - AREA_ZOOM));

  const makeShared = () => {
    const mesh = ({ v, i }) => {
      const vertexBuffer = Cesium.Buffer.createVertexBuffer({
        context, typedArray: new Float32Array(v), usage: Cesium.BufferUsage.STATIC_DRAW
      });
      const indexBuffer = Cesium.Buffer.createIndexBuffer({
        context, typedArray: new Uint16Array(i), usage: Cesium.BufferUsage.STATIC_DRAW,
        indexDatatype: Cesium.IndexDatatype.UNSIGNED_SHORT
      });
      vertexBuffer.vertexArrayDestroyable = false; // shared by every cell
      indexBuffer.vertexArrayDestroyable = false;
      return { vertexBuffer, indexBuffer };
    };
    return {
      broadNear: mesh(broadleaf(true)),
      broadFar: mesh(broadleaf(false)),
      spruceNear: mesh(spruce(true)),
      spruceFar: mesh(spruce(false)),
      pineNear: mesh(pine(true)),
      pineFar: mesh(pine(false)),
      shadow: mesh(disc()),
      program: Cesium.ShaderProgram.fromCache({
        context,
        vertexShaderSource: VERTEX,
        fragmentShaderSource: FRAGMENT,
        attributeLocations: { shape: 0, place: 1, size: 2, tint: 3, norm: 4 }
      }),
      solid: Cesium.RenderState.fromCache({ depthTest: { enabled: true }, depthMask: true, cull: { enabled: false } }),
      blended: Cesium.RenderState.fromCache({
        depthTest: { enabled: true }, depthMask: false, blending: Cesium.BlendingState.ALPHA_BLEND
      })
    };
  };

  const command = (cell, mesh, instances, count, blended) => {
    if (!count) return null;
    const f = Cesium.ComponentDatatype.FLOAT;
    const perTree = (index, offset) => ({
      index, vertexBuffer: instances, componentsPerAttribute: 3, componentDatatype: f,
      offsetInBytes: offset * 4, strideInBytes: STRIDE * 4, instanceDivisor: 1
    });
    const vertexArray = new Cesium.VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer: mesh.vertexBuffer, componentsPerAttribute: 4, componentDatatype: f, offsetInBytes: 0, strideInBytes: 28 },
        { index: 4, vertexBuffer: mesh.vertexBuffer, componentsPerAttribute: 3, componentDatatype: f, offsetInBytes: 16, strideInBytes: 28 },
        perTree(1, 0), perTree(2, 3), perTree(3, 6)
      ],
      indexBuffer: mesh.indexBuffer
    });
    return new Cesium.DrawCommand({
      vertexArray,
      shaderProgram: shared.program,
      instanceCount: count,
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      modelMatrix: cell.matrix,
      boundingVolume: cell.sphere,
      renderState: blended ? shared.blended : shared.solid,
      pass: Cesium.Pass.OPAQUE,
      uniformMap: {
        u_appear: () => cell.appear * (cell.region ? farAppearHeight : appearHeight),
        u_fade: () => (cell.region ? FAR_FADE : NEAR_FADE),
        u_sunLocal: () => cell.sun,
        u_mask: () => cell.region?.mask ?? context.defaultTexture,
        u_maskBox: () => (cell.region?.mask ? cell.region.maskBox : NO_MASK)
      }
    });
  };

  const dropCell = (key) => {
    const cell = cells.get(key);
    cells.delete(key);
    for (const c of cell?.all ?? []) c.vertexArray.destroy(); // the cell's tree buffers go with it
  };

  const loadImage = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(res.status);
    return createImageBitmap(await res.blob(), { colorSpaceConversion: 'none' });
  };

  const readPixels = (size, draw) => {
    const c = new OffscreenCanvas(size, size);
    const g = c.getContext('2d', { willReadFrequently: true });
    draw(g);
    return g.getImageData(0, 0, size, size).data;
  };

  /**
   * Ground heights over the cell, read straight from the terrain data at a fixed fine level. (Asking the globe for the
   * height of what it draws costs about 3 ms a point, a stutter for every cell; this is about 2 ms for the whole cell,
   * and does not change as finer tiles come in, so nothing needs planting again.)
   */
  const heights = async (cx, cy, zoom = CELL_ZOOM, levels = [15, 13, 11]) => {
    const points = [];
    for (let i = 0; i < HEIGHT_GRID * HEIGHT_GRID; i++) {
      const u = (i % HEIGHT_GRID) / (HEIGHT_GRID - 1);
      const v = Math.floor(i / HEIGHT_GRID) / (HEIGHT_GRID - 1);
      points.push(Cesium.Cartographic.fromDegrees(lonAt(cx + u, zoom), latAt(cy + v, zoom)));
    }
    for (const level of levels) {
      try {
        await Cesium.sampleTerrain(viewer.terrainProvider, level, points);
        if (points.every((p) => Number.isFinite(p.height))) return Float32Array.from(points, (p) => p.height);
      } catch {}
    }
    return null;
  };

  const build = async (cx, cy) => {
    const key = `${cx}/${cy}`;
    const size = (2 * MERC) / 2 ** CELL_ZOOM;
    const bbox = [-MERC + cx * size, MERC - (cy + 1) * size, -MERC + (cx + 1) * size, MERC - cy * size].join(',');
    const cover = await loadImage(
      `${LAND_COVER}?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=128,128&format=png&interpolation=RSP_NearestNeighbor&f=image`
    );
    const coverPx = readPixels(128, (g) => g.drawImage(cover, 0, 0));
    const isTreePixel = (i) =>
      Math.abs(coverPx[i] - TREES_RGB[0]) < 8 && Math.abs(coverPx[i + 1] - TREES_RGB[1]) < 8 && Math.abs(coverPx[i + 2] - TREES_RGB[2]) < 8;
    let any = false;
    for (let i = 0; i < coverPx.length && !any; i += 4) any = isTreePixel(i);

    const cell = { key, all: [], near: [], far: [], appear: 0, trees: 0, used: performance.now() };
    const midLon = lonAt(cx + 0.5, CELL_ZOOM);
    const midLat = latAt(cy + 0.5, CELL_ZOOM);
    cell.lon = midLon;
    cell.lat = midLat;

    // Mapped trees standing in this cell, as (share of the way east, share of the way south).
    const area = osmArea(cx, cy);
    cell.hasMapped = area.state === 'ready'; // if not yet, the cell is planted again when they arrive
    const mappedTrees = [];
    for (let i = 0; i < area.points.length; i += 2) {
      const u = tileX(area.points[i], CELL_ZOOM) - cx;
      const v = tileY(area.points[i + 1], CELL_ZOOM) - cy;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) mappedTrees.push(u, v);
    }
    if (!any && !mappedTrees.length) return cell;

    const ground = await heights(cx, cy);
    if (!ground) return null;

    // The photo: once as taken (to tell crowns from roofs) and once as the map shows it (for the colour).
    const layer = viewer.imageryLayers.get(0);
    const tiles = [[0, 0], [1, 0], [0, 1], [1, 1]];
    const raw = await Promise.all(tiles.map(([dx, dy]) => loadImage(
      ESRI_WORLD_IMAGERY_TILES[0].replace('{z}', PHOTO_ZOOM).replace('{x}', cx * 2 + dx).replace('{y}', cy * 2 + dy)
    )));
    const shown = await Promise.all(tiles.map(([dx, dy]) =>
      Promise.resolve(layer.imageryProvider.requestImage(cx * 2 + dx, cy * 2 + dy, PHOTO_ZOOM)).catch(() => null)
    ));
    const rawPx = readPixels(512, (g) => tiles.forEach(([dx, dy], k) => g.drawImage(raw[k], dx * 256, dy * 256)));
    const shownPx = readPixels(512, (g) => tiles.forEach(([dx, dy], k) => {
      // Cesium's bitmaps come upside down (ready for the graphics card).
      const flipped = shown[k] instanceof ImageBitmap;
      g.save();
      g.translate(dx * 256, dy * 256 + (flipped ? 256 : 0));
      g.scale(1, flipped ? -1 : 1);
      g.drawImage(shown[k] || raw[k], 0, 0);
      g.restore();
    }));

    const centreHeight = ground[(HEIGHT_GRID * HEIGHT_GRID) >> 1];
    const centre = Cesium.Cartesian3.fromDegrees(midLon, midLat, 0);
    cell.matrix = Cesium.Transforms.eastNorthUpToFixedFrame(centre);
    const toLocal = Cesium.Matrix4.inverseTransformation(cell.matrix, new Cesium.Matrix4());
    const rotation = Cesium.Matrix4.getMatrix3(toLocal, new Cesium.Matrix3());
    cell.sunScratch = new Cesium.Cartesian3();
    Object.defineProperty(cell, 'sun', {
      get() {
        const wc = context.uniformState.sunPositionWC;
        Cesium.Matrix3.multiplyByVector(rotation, wc, cell.sunScratch);
        return Cesium.Cartesian3.normalize(cell.sunScratch, cell.sunScratch);
      }
    });
    const widthM = size * Math.cos((midLat * Math.PI) / 180);
    cell.sphere = new Cesium.BoundingSphere(
      Cesium.Cartesian3.fromDegrees(midLon, midLat, centreHeight), widthM * 0.75 + 40
    );
    cell.width = widthM;

    // Jittered grid over the cell; a tree where the map says trees and the photo does not say otherwise.
    const n = Math.max(1, Math.round(widthM / SPACING_M));
    const broads = [];
    const spruces = [];
    const pines = [];
    const point = new Cesium.Cartesian3();
    const stand = (u, v) => {
      const gx = u * (HEIGHT_GRID - 1);
      const gy = v * (HEIGHT_GRID - 1);
      const x0 = Math.min(HEIGHT_GRID - 2, Math.floor(gx));
      const y0 = Math.min(HEIGHT_GRID - 2, Math.floor(gy));
      const at = (a, b) => ground[b * HEIGHT_GRID + a];
      const h =
        (at(x0, y0) * (1 - (gx - x0)) + at(x0 + 1, y0) * (gx - x0)) * (1 - (gy - y0)) +
        (at(x0, y0 + 1) * (1 - (gx - x0)) + at(x0 + 1, y0 + 1) * (gx - x0)) * (gy - y0);
      Cesium.Cartesian3.fromDegrees(lonAt(cx + u, CELL_ZOOM), latAt(cy + v, CELL_ZOOM), h, undefined, point);
      Cesium.Matrix4.multiplyByPoint(toLocal, point, point);
      return h;
    };
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const sx = cx * n + i;
        const sy = cy * n + j;
        const u = (i + 0.1 + 0.8 * rand(sx, sy, 1)) / n;
        const v = (j + 0.1 + 0.8 * rand(sx, sy, 2)) / n;
        if (!isTreePixel((Math.floor(v * 128) * 128 + Math.floor(u * 128)) * 4)) continue;
        const p = (Math.floor(v * 512) * 512 + Math.floor(u * 512)) * 4;
        const [r, g, b] = [rawPx[p], rawPx[p + 1], rawPx[p + 2]];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const grey = Math.max(r, g, b) - Math.min(r, g, b) < 0.11 * Math.max(r, g, b);
        if (luma > 150 || (grey && luma > 80) || r > g * 1.12 || b > g * 1.25) continue; // roofs, roads, soil, water

        const h = stand(u, v);

        // More conifers towards the poles and up mountains, in stands rather than one by one.
        const share = Math.min(0.9, Math.max(0.08, (Math.abs(midLat) - 38) / 24 + (h - 500) / 1100));
        const isPine = rand(sx >> 3, sy >> 3, 3) * 0.7 + rand(sx, sy, 3) * 0.3 < share;
        const tall = 0.75 + 0.5 * rand(sx, sy, 4);
        const kind = !isPine ? broads : rand(sx >> 2, sy >> 2, 7) < 0.25 ? pines : spruces;
        const radius = (kind === spruces ? 3.3 : kind === pines ? 3.8 : 4.4) * (0.75 + 0.5 * rand(sx, sy, 5));
        const height = (kind === spruces ? 15 : kind === pines ? 14 : 11.5) * tall;
        kind.push(
          point.x, point.y, point.z - 0.3, radius, height, rand(sx, sy, 6),
          shownPx[p] / 255, shownPx[p + 1] / 255, shownPx[p + 2] / 255
        );
      }
    }

    for (let k = 0; k < mappedTrees.length; k += 2) {
      const u = mappedTrees[k];
      const v = mappedTrees[k + 1];
      if (isTreePixel((Math.floor(v * 128) * 128 + Math.floor(u * 128)) * 4)) continue; // the forest grid has it
      const p = (Math.floor(v * 512) * 512 + Math.floor(u * 512)) * 4;
      // The photo under a mapped tree may show pavement or shadow (another season, or a little offset): only take its
      // colour where it looks like foliage.
      const leafy = shownPx[p + 1] > shownPx[p] * 0.95 && shownPx[p + 1] > shownPx[p + 2] && shownPx[p + 1] < 140 && shownPx[p + 1] > 40;
      const sx = Math.round(u * 100000) + cx * 100000;
      const sy = Math.round(v * 100000) + cy * 100000;
      stand(u, v);
      broads.push(
        point.x, point.y, point.z - 0.3, 3.2 * (0.75 + 0.5 * rand(sx, sy, 5)), 9 * (0.75 + 0.5 * rand(sx, sy, 4)), rand(sx, sy, 6),
        leafy ? shownPx[p] / 255 : 0.24, leafy ? shownPx[p + 1] / 255 : 0.34, leafy ? shownPx[p + 2] / 255 : 0.14
      );
    }

    for (const [data, near, far] of [[broads, 'broadNear', 'broadFar'], [spruces, 'spruceNear', 'spruceFar'], [pines, 'pineNear', 'pineFar']]) {
      const count = data.length / STRIDE;
      if (!count) continue;
      cell.trees += count;
      const instances = Cesium.Buffer.createVertexBuffer({
        context, typedArray: new Float32Array(data), usage: Cesium.BufferUsage.STATIC_DRAW
      });
      instances.vertexArrayDestroyable = false;
      const detailed = command(cell, shared[near], instances, count, false);
      const simple = command(cell, shared[far], instances, count, false);
      const shadow = command(cell, shared.shadow, instances, count, true);
      cell.near.push(shadow, detailed);
      cell.far.push(simple);
      cell.all.push(detailed, simple, shadow);
      (cell.buffers ??= []).push(instances);
    }
    return cell;
  };

  /** Species and size for a tree here: more conifers towards the poles and up mountains, in stands. */
  const species = (sx, sy, lat, h, broads, spruces, pines) => {
    const share = Math.min(0.9, Math.max(0.08, (Math.abs(lat) - 38) / 24 + (h - 500) / 1100));
    const isPine = rand(sx >> 3, sy >> 3, 3) * 0.7 + rand(sx, sy, 3) * 0.3 < share;
    const kind = !isPine ? broads : rand(sx >> 2, sy >> 2, 7) < 0.25 ? pines : spruces;
    const radius = (kind === spruces ? 3.3 : kind === pines ? 3.8 : 4.4) * (0.75 + 0.5 * rand(sx, sy, 5));
    const height = (kind === spruces ? 15 : kind === pines ? 14 : 11.5) * (0.75 + 0.5 * rand(sx, sy, 4));
    return { kind, radius, height };
  };

  // Let the page breathe between slices of planting. (A message, not a timer: timers are slowed to once a second in
  // a background tab, and clamped to 4 ms anyway.)
  const yieldChannel = new MessageChannel();
  const yieldQueue = [];
  yieldChannel.port1.onmessage = () => yieldQueue.shift()?.();
  const yieldFrame = () =>
    new Promise((r) => {
      yieldQueue.push(r);
      yieldChannel.port2.postMessage(0);
    });
  const isTreeAt = (px, size, i) =>
    Math.abs(px[i] - TREES_RGB[0]) < 8 && Math.abs(px[i + 1] - TREES_RGB[1]) < 8 && Math.abs(px[i + 2] - TREES_RGB[2]) < 8;
  const coverImage = (w, s, e, n, size) =>
    loadImage(
      `${LAND_COVER}?bbox=${w},${s},${e},${n}&bboxSR=4326&imageSR=4326&size=${size},${size}&format=png&interpolation=RSP_NearestNeighbor&f=image`
    );

  /**
   * The far forest around (lon0, lat0): planted from the coarse land cover at once (in small slices of time, so no
   * frame waits for it), its sharp land cover becoming the mask as soon as it arrives.
   */
  const buildRegion = async (lon0, lat0) => {
    const r = { lon0, lat0, chunks: [], trees: 0, appear: 0, mask: null, maskBox: null, dead: false };
    const cos0 = Math.cos((lat0 * Math.PI) / 180);
    const halfLon = REGION_HALF_M / (111_320 * cos0);
    const halfLat = REGION_HALF_M / 110_574;
    const [w, s, e, n] = [lon0 - halfLon, lat0 - halfLat, lon0 + halfLon, lat0 + halfLat];
    r.maskBox = new Cesium.Cartesian3(1, REGION_HALF_M, REGION_HALF_M);

    // The sharp map is asked for now and applied whenever it comes.
    coverImage(w, s, e, n, SHARP_PX)
      .then((img) => {
        if (r.dead) return;
        const px = readPixels(SHARP_PX, (g) => g.drawImage(img, 0, 0));
        const data = new Uint8Array(SHARP_PX * SHARP_PX); // one byte a pixel (4 MB, not 16)
        for (let k = 0; k < data.length; k++) data[k] = isTreeAt(px, SHARP_PX, k * 4) ? 255 : 0;
        r.mask = new Cesium.Texture({
          context,
          pixelFormat: Cesium.PixelFormat.LUMINANCE,
          pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
          source: { width: SHARP_PX, height: SHARP_PX, arrayBufferView: data },
          sampler: new Cesium.Sampler({
            minificationFilter: Cesium.TextureMinificationFilter.NEAREST,
            magnificationFilter: Cesium.TextureMagnificationFilter.NEAREST
          })
        });
      })
      .catch(() => {}); // without it, the coarse planting stands

    const coarse = await coverImage(w, s, e, n, COARSE_PX);
    const coarsePx = readPixels(COARSE_PX, (g) => g.drawImage(coarse, 0, 0));
    let any = false;
    for (let i = 0; i < coarsePx.length && !any; i += 4) any = isTreeAt(coarsePx, COARSE_PX, i);
    if (!any || r.dead) return r;

    // Ground: one grid over the region.
    const G = REGION_HEIGHTS;
    const points = [];
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) points.push(Cesium.Cartographic.fromDegrees(w + ((e - w) * i) / (G - 1), n - ((n - s) * j) / (G - 1)));
    let ground = null;
    for (const level of [13, 12, 11]) {
      try {
        await Cesium.sampleTerrain(viewer.terrainProvider, level, points);
        if (points.every((p) => Number.isFinite(p.height))) {
          ground = Float32Array.from(points, (p) => p.height);
          break;
        }
      } catch {}
    }
    if (!ground || r.dead) return null;

    // Colour: the photo's zoom-12 tiles over the region (a few, cached by the browser).
    const x0 = Math.floor(tileX(w, PHOTO_ZOOM_FAR));
    const x1 = Math.floor(tileX(e, PHOTO_ZOOM_FAR));
    const y0 = Math.floor(tileY(n, PHOTO_ZOOM_FAR));
    const y1 = Math.floor(tileY(s, PHOTO_ZOOM_FAR));
    const tw = x1 - x0 + 1;
    const th = y1 - y0 + 1;
    const tiles = [];
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) tiles.push([tx, ty]);
    const photos = await Promise.all(tiles.map(([tx, ty]) =>
      loadImage(ESRI_WORLD_IMAGERY_TILES[0].replace('{z}', PHOTO_ZOOM_FAR).replace('{x}', tx).replace('{y}', ty)).catch(() => null)
    ));
    const mosaic = new OffscreenCanvas(tw * 256, th * 256);
    const mg = mosaic.getContext('2d', { willReadFrequently: true });
    tiles.forEach(([tx, ty], k) => photos[k] && mg.drawImage(photos[k], (tx - x0) * 256, (ty - y0) * 256));
    const photoPx = mg.getImageData(0, 0, tw * 256, th * 256).data;
    if (r.dead) return r;

    // Frame: east-north-up at the centre.
    const centreHeight = ground[(G * G) >> 1];
    r.matrix = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(lon0, lat0, 0));
    const toLocal = Cesium.Matrix4.inverseTransformation(r.matrix, new Cesium.Matrix4());
    const rotation = Cesium.Matrix4.getMatrix3(toLocal, new Cesium.Matrix3());
    const sunScratch = new Cesium.Cartesian3();
    const sun = () => {
      Cesium.Matrix3.multiplyByVector(rotation, context.uniformState.sunPositionWC, sunScratch);
      return Cesium.Cartesian3.normalize(sunScratch, sunScratch);
    };

    // A fixed grid on the globe (so a new region keeps the trees the old one had where they overlap): steps in degrees
    // from the spacing, the east one fixed per degree band of latitude.
    const stepLat = FAR_SPACING_M / 110_574;
    const stepLon = FAR_SPACING_M / (111_320 * Math.cos((Math.round(lat0) * Math.PI) / 180));
    const i0 = Math.floor(w / stepLon);
    const i1 = Math.ceil(e / stepLon);
    const j0 = Math.floor(s / stepLat);
    const j1 = Math.ceil(n / stepLat);
    const K = REGION_CHUNKS;
    const lists = Array.from({ length: K * K }, () => ({ broads: [], spruces: [], pines: [] }));
    const point = new Cesium.Cartesian3();
    const range2 = FAR_RANGE_M * FAR_RANGE_M;
    let sliceAt = performance.now();
    for (let j = j0; j <= j1; j++) {
      if (performance.now() - sliceAt > 6) {
        await yieldFrame(); // a little at a time: never a long frame
        if (r.dead) return r;
        sliceAt = performance.now();
      }
      for (let i = i0; i <= i1; i++) {
        const lon = (i + 0.1 + 0.8 * rand(i, j, 11)) * stepLon;
        const lat = (j + 0.1 + 0.8 * rand(i, j, 12)) * stepLat;
        const u = (lon - w) / (e - w);
        const v = (n - lat) / (n - s);
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const ex = (u - 0.5) * 2 * REGION_HALF_M;
        const ny = (0.5 - v) * 2 * REGION_HALF_M;
        const d2 = ex * ex + ny * ny;
        if (d2 > range2) continue; // past the range: faded out anyway
        // Thinner with distance (a quarter of them at twice FULL_DENSITY_M), the ones kept wider to cover the same ground.
        const keep = d2 > FULL_DENSITY_M * FULL_DENSITY_M ? (FULL_DENSITY_M * FULL_DENSITY_M) / d2 : 1;
        if (rand(i, j, 13) > keep) continue;
        if (!isTreeAt(coarsePx, COARSE_PX, (Math.floor(v * COARSE_PX) * COARSE_PX + Math.floor(u * COARSE_PX)) * 4)) continue;
        const px = Math.floor((tileX(lon, PHOTO_ZOOM_FAR) - x0) * 256);
        const py = Math.floor((tileY(lat, PHOTO_ZOOM_FAR) - y0) * 256);
        const pp = (py * tw * 256 + px) * 4;
        const [cr, cg, cb] = [photoPx[pp], photoPx[pp + 1], photoPx[pp + 2]];
        if (cb > cg * 1.25) continue; // water in the photo
        const gx = u * (G - 1);
        const gy = v * (G - 1);
        const xa = Math.min(G - 2, Math.floor(gx));
        const ya = Math.min(G - 2, Math.floor(gy));
        const at = (a, b) => ground[b * G + a];
        const h =
          (at(xa, ya) * (1 - (gx - xa)) + at(xa + 1, ya) * (gx - xa)) * (1 - (gy - ya)) +
          (at(xa, ya + 1) * (1 - (gx - xa)) + at(xa + 1, ya + 1) * (gx - xa)) * (gy - ya);
        Cesium.Cartesian3.fromDegrees(lon, lat, h, undefined, point);
        Cesium.Matrix4.multiplyByPoint(toLocal, point, point);
        const list = lists[Math.min(K - 1, Math.floor(v * K)) * K + Math.min(K - 1, Math.floor(u * K))];
        const { kind, radius, height } = species(i, j, lat, h, list.broads, list.spruces, list.pines);
        const widen = Math.min(2.2, 1 / Math.sqrt(keep));
        kind.push(point.x, point.y, point.z - 0.3, radius * 1.35 * widen, height * (0.85 + 0.15 * widen), rand(i, j, 6), cr / 255, cg / 255, cb / 255);
      }
    }

    // One buffer per chunk and kind, uploaded one after another.
    for (let c = 0; c < K * K; c++) {
      const cu = (c % K) + 0.5;
      const cv = Math.floor(c / K) + 0.5;
      const chunk = {
        region: r,
        matrix: r.matrix,
        get sun() {
          return sun();
        },
        sphere: new Cesium.BoundingSphere(
          Cesium.Matrix4.multiplyByPoint(
            r.matrix,
            new Cesium.Cartesian3((cu / K - 0.5) * 2 * REGION_HALF_M, (0.5 - cv / K) * 2 * REGION_HALF_M, centreHeight),
            new Cesium.Cartesian3()
          ),
          (REGION_HALF_M / K) * 1.5 + 300
        ),
        get appear() {
          return r.appear;
        },
        commands: [],
        buffers: []
      };
      for (const [data, far] of [[lists[c].broads, 'broadFar'], [lists[c].spruces, 'spruceFar'], [lists[c].pines, 'pineFar']]) {
        const count = data.length / STRIDE;
        if (!count) continue;
        r.trees += count;
        const instances = Cesium.Buffer.createVertexBuffer({
          context, typedArray: new Float32Array(data), usage: Cesium.BufferUsage.STATIC_DRAW
        });
        instances.vertexArrayDestroyable = false;
        chunk.commands.push(command(chunk, shared[far], instances, count, false));
        chunk.buffers.push(instances);
      }
      lists[c] = null;
      if (chunk.commands.length) r.chunks.push(chunk);
      await yieldFrame();
      if (r.dead) {
        releaseRegion(r);
        return r;
      }
    }
    return r;
  };

  const releaseRegion = (r) => {
    if (!r) return;
    r.dead = true;
    for (const chunk of r.chunks) {
      for (const c of chunk.commands) c.vertexArray.destroy();
      for (const b of chunk.buffers) b.destroy();
    }
    r.chunks = [];
    r.mask?.destroy();
    r.mask = null;
  };

  const release = (key) => {
    const buffers = cells.get(key)?.buffers ?? [];
    dropCell(key);
    buffers.forEach((b) => b.destroy());
  };

  const carto = new Cesium.Cartographic();
  let last = performance.now();
  let ground = 0;
  let groundAt = -Infinity;
  const removePre = scene.preRender.addEventListener(() => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    visible = [];
    const camera = viewer.camera;
    const position = camera.positionCartographic;
    if (!on || !position || position.height > 12_000) return;
    // The ground under the camera: asking the globe costs about 3 ms, so only a few times a second.
    if (now - groundAt > 300) {
      groundAt = now;
      ground = Math.max(0, scene.globe.getHeight(position) ?? ground);
    }
    const above = position.height - ground;
    appearHeight = 1 - Cesium.Math.clamp((above - APPEAR_BELOW_M) / 150, 0, 1);
    farAppearHeight = 1 - Cesium.Math.clamp((above - FAR_APPEAR_BELOW_M) / 300, 0, 1);
    if (farAppearHeight <= 0) return;
    shared ??= makeShared();

    // Build around a point a little way ahead of the camera, where you are looking.
    const ahead = Math.min(300, above * 1.2 + 80);
    const metres = 1 / 6371000;
    carto.latitude = position.latitude + Math.cos(camera.heading) * ahead * metres;
    carto.longitude = position.longitude + (Math.sin(camera.heading) * ahead * metres) / Math.cos(position.latitude);
    const lon = Cesium.Math.toDegrees(carto.longitude);
    const lat = Cesium.Math.toDegrees(carto.latitude);
    const cellM = ((2 * MERC) / 2 ** CELL_ZOOM) * Math.cos(carto.latitude);
    const reach = Math.ceil(BUILD_RADIUS_M / cellM);
    const x = tileX(lon, CELL_ZOOM);
    const y = tileY(lat, CELL_ZOOM);
    const wanted = [];
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const cx = Math.floor(x) + dx;
        const cy = Math.floor(y) + dy;
        const d = Math.hypot(cx + 0.5 - x, cy + 0.5 - y) * cellM;
        if (d < BUILD_RADIUS_M) wanted.push({ cx, cy, d });
      }
    }
    wanted.sort((a, b) => a.d - b.d);

    for (const { cx, cy } of appearHeight > 0 ? wanted : []) {
      const key = `${cx}/${cy}`;
      const cell = cells.get(key);
      const area = osmArea(cx, cy); // also what asks the server, one area at a time
      if (cell && !cell.hasMapped && area.state === 'ready') cell.stale = true;
      if ((!cell || cell.stale) && building < NEAR_PARALLEL && !pending.has(key)) {
        building++;
        pending.add(key);
        build(cx, cy)
          .then((made) => {
            if (!made || viewer.isDestroyed()) return;
            const old = cells.get(made.key);
            if (old) {
              made.appear = old.appear;
              release(made.key);
            }
            cells.set(made.key, made);
          })
          .catch((e) => console.warn('Trees unavailable here:', e))
          .finally(() => {
            building--;
            pending.delete(key);
          });
      }
      if (cell) {
        cell.used = now;
        if (!cell.trees) continue;
        cell.appear = Math.min(1, cell.appear + dt * 1.6);
        const distance = Cesium.Cartesian3.distance(camera.positionWC, cell.sphere.center);
        visible.push(...(distance - cell.width * 0.5 < NEAR_M ? cell.near : cell.far));
      }
    }
    if (cells.size > MAX_CELLS) {
      [...cells.values()].sort((a, b) => a.used - b.used).slice(0, cells.size - MAX_CELLS).forEach((c) => release(c.key));
    }

    // The far forest: one region around the point ahead, planted again (in the background) once that point has moved.
    const away = region
      ? Math.hypot((lon - region.lon0) * 111_320 * Math.cos(carto.latitude), (lat - region.lat0) * 110_574)
      : Infinity;
    if (!nextRegion && (!region || away > RECENTRE_M)) {
      const pending = (nextRegion = { lon0: lon, lat0: lat });
      buildRegion(lon, lat)
        .then((made) => {
          if (nextRegion !== pending || !made || viewer.isDestroyed()) {
            releaseRegion(made);
            return;
          }
          // Where the two overlap they hold the same trees: the new one takes over at full size.
          made.appear = region?.appear ?? 0;
          releaseRegion(region);
          region = made;
        })
        .catch((e) => console.warn('Far trees unavailable here:', e))
        .finally(() => {
          if (nextRegion === pending) nextRegion = null;
        });
    }
    if (region) {
      region.appear = Math.min(1, region.appear + dt * 1.2);
      for (const chunk of region.chunks) visible.push(...chunk.commands);
    }
  });

  let destroyed = false;
  const primitive = scene.primitives.add({
    update(frameState) {
      if (!frameState.passes.render) return;
      for (const c of visible) frameState.commandList.push(c);
    },
    isDestroyed: () => destroyed,
    destroy() {
      destroyed = true;
    }
  });

  viewer.creditDisplay.addStaticCredit(new Cesium.Credit('Land cover © Esri, Impact Observatory'));
  viewer.creditDisplay.addStaticCredit(new Cesium.Credit('Trees © OpenStreetMap contributors'));

  return {
    setVisible(v) {
      on = !!v;
    },
    /** For checking: how many trees are being drawn. */
    stats: () => ({
      cells: cells.size,
      building,
      trees: [...cells.values()].reduce((s, c) => s + c.trees, 0),
      farTrees: region?.trees ?? 0,
      farMask: !!region?.mask,
      farPlanting: !!nextRegion,
      commands: visible.length
    }),
    destroy() {
      removePre();
      [...cells.keys()].forEach(release);
      releaseRegion(region);
      releaseRegion(nextRegion?.chunks ? nextRegion : null);
      scene.primitives.remove(primitive);
    }
  };
}
