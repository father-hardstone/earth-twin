import * as Cesium from 'cesium';
import { OCEAN_COMMON } from './oceanShaders.js';

/**
 * Near-camera 3D waves: a disc-shaped mesh centred under the camera, finest right below you and coarser
 * outward (rings spaced geometrically), whose points are lifted by the same wave noise the flat sea uses.
 * Wave height fades to nothing toward the rim, and so does the patch's colour, where the flat shader
 * (the globe material) takes over; inside the patch the globe material steps aside so nothing is drawn twice.
 * The mesh follows the camera, and the waves are fixed to the ground, so it works moving or standing still.
 *
 * Custom draw command (not a Primitive) so the shader can use camera-relative positions directly.
 */
export const PATCH_RADIUS_M = 2000;
const INNER_RADIUS_M = 0.5;
const SEGMENTS = 224;
const RINGS = 240; // ring 0 is the centre point
const EARTH_RADIUS_M = 6371000;

function buildMesh() {
  const vertexCount = 1 + (RINGS - 1) * SEGMENTS;
  const verts = new Float32Array(vertexCount * 2);
  const growth = Math.pow(PATCH_RADIUS_M / INNER_RADIUS_M, 1 / (RINGS - 2));
  for (let i = 1; i < RINGS; i++) {
    const r = INNER_RADIUS_M * Math.pow(growth, i - 1);
    for (let s = 0; s < SEGMENTS; s++) {
      const a = (s / SEGMENTS) * Math.PI * 2;
      const v = 1 + (i - 1) * SEGMENTS + s;
      verts[v * 2] = Math.cos(a) * r;
      verts[v * 2 + 1] = Math.sin(a) * r;
    }
  }
  const idx = [];
  for (let s = 0; s < SEGMENTS; s++) idx.push(0, 1 + s, 1 + ((s + 1) % SEGMENTS));
  for (let i = 1; i < RINGS - 1; i++) {
    const a0 = 1 + (i - 1) * SEGMENTS;
    const b0 = 1 + i * SEGMENTS;
    for (let s = 0; s < SEGMENTS; s++) {
      const s1 = (s + 1) % SEGMENTS;
      idx.push(a0 + s, b0 + s, b0 + s1, a0 + s, b0 + s1, a0 + s1);
    }
  }
  return { verts, indices: new Uint16Array(idx) };
}

const VERTEX = `
  ${OCEAN_COMMON}
  in vec2 aLocal;
  uniform vec3 uCenterRel;   // patch centre minus camera, Earth-fixed axes (m)
  uniform vec3 uE;
  uniform vec3 uN;
  uniform vec3 uU;           // east / north / up of the patch centre, Earth-fixed unit vectors
  uniform vec3 uOriginMod;
  uniform float uSeaH;       // sea surface height above the ellipsoid (m): the patch rides on it
  uniform float uTime;
  uniform float uWaveSpeed;
  uniform float uHeightScale;
  uniform float uChop;
  uniform float uRogue;
  uniform float uRadius;
  out vec3 v_relEC;
  out vec3 v_q;
  out vec3 v_up;
  out float v_r;
  out vec2 v_local;

  void main() {
    float r = length(aLocal);
    float cell = 0.0355 * max(r, 0.5);                                   // mesh spacing here
    float edge = 1.0 - smoothstep(0.55 * uRadius, uRadius, r);
    vec3 flatPos = uE * aLocal.x + uN * aLocal.y - uU * (r * r * (0.5 / ${EARTH_RADIUS_M}.0)); // follows Earth's curve
    vec3 q0 = flatPos + uU * uSeaH + uCenterRel + uOriginMod;
    float h = 0.0;
    for (int k = 0; k < 5; k++) {
      float vis = 1.0 - smoothstep(0.25 * OC_CELL[k], 0.7 * OC_CELL[k], cell); // too fine for the mesh => off
      if (vis < 0.004) continue;
      h += OC_AMP[k] * vis * noised((q0 + oceanDrift(k, uTime, uWaveSpeed)) / OC_CELL[k], ${4096}.0 / OC_CELL[k]).w;
    }
    h *= uHeightScale * edge;
    h += uChop * (1.0 - smoothstep(60.0, 450.0, r)) * oceanChop(q0, uTime, uWaveSpeed, cell).w; // tall sharp waves, near you only
    h += uRogue * (1.0 - smoothstep(250.0, 1300.0, r)) * oceanRogue(q0, uTime, uWaveSpeed, cell).w; // rare very tall swells
    vec3 relECEF = flatPos + uU * (h + uSeaH) + uCenterRel;
    vec3 relEC = mat3(czm_view) * relECEF;
    v_relEC = relEC;
    v_q = q0;
    v_up = normalize(uU + (uE * aLocal.x + uN * aLocal.y) * (1.0 / ${EARTH_RADIUS_M}.0));
    v_r = r;
    v_local = aLocal;
    gl_Position = czm_projection * vec4(relEC, 1.0);
  }
`;

const FRAGMENT = `
  ${OCEAN_COMMON}
  uniform float uTime;
  uniform float uWaveSpeed;
  uniform float uRadius;
  uniform float uStrength;
  uniform float uChop;
  uniform float uRogue;
  uniform sampler2D uMask;   // where the terrain's water mask says water (255) or land (0), a square around the patch
  uniform vec3 uMaskInfo;    // east and north of the patch centre from the mask's centre (m), and its half width (m)
  uniform float uMaskOn;
  in vec2 v_local;
  in vec3 v_relEC;
  in vec3 v_q;
  in vec3 v_up;
  in float v_r;

  void main() {
    // Not over land: the patch is a sea surface with crests of its own, and low land (an island a few metres high)
    // would otherwise be covered by them.
    float shore = 1.0;
    if (uMaskOn > 0.5) {
      vec2 uv = 0.5 + (uMaskInfo.xy + v_local) / (2.0 * uMaskInfo.z);
      if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
        shore = smoothstep(0.4, 0.8, texture(uMask, uv).r);
        if (shore < 0.02) discard;
      }
    }
    float cell = 0.0355 * max(v_r, 0.5);
    float chopW = uChop * (1.0 - smoothstep(60.0, 450.0, v_r));
    float rogueW = uRogue * (1.0 - smoothstep(250.0, 1300.0, v_r));
    vec4 chop = chopW > 0.001 ? oceanChop(v_q, uTime, uWaveSpeed, cell) : vec4(0.0);
    vec4 rogue = rogueW > 0.001 ? oceanRogue(v_q, uTime, uWaveSpeed, cell) : vec4(0.0);
    vec3 up = normalize(v_up);
    vec4 s = oceanShade(v_q, up, v_relEC, uTime, uWaveSpeed, chop.xyz * chopW + rogue.xyz * rogueW);

    // Foam: white broken water on the tallest sharp crests, close to the viewer only (breaks up with a fine
    // noise so it looks like patches, not a stripe).
    float foam = 0.0;
    vec3 foamCol = vec3(0.0);
    float foamRange = 1.0 - smoothstep(40.0, 200.0, v_r);
    if (foamRange > 0.001 && chop.w > 0.7) {
      vec3 fp = v_q + oceanDrift(3, uTime, uWaveSpeed);
      float fn = 0.6 * noised(fp / 0.75, ${4096}.0 / 0.75).w + 0.4 * noised(fp / 0.25, ${4096}.0 / 0.25).w; // fine breakup
      foam = smoothstep(0.80, 0.97, chop.w) * smoothstep(0.42, 0.72, fn) * foamRange * 0.85; // thin, only the crest tips
      vec3 Ls = normalize(czm_sunDirectionEC);
      float sunUp = dot(Ls, normalize(mat3(czm_view) * up));
      // Foam is white: lit by the Sun and the sky, so at sunset it is still the brightest thing on the water,
      // warmed by the light. Only truly dark at night.
      float light = 0.05 + 0.95 * smoothstep(-0.14, 0.2, sunUp);
      vec3 tint = mix(vec3(1.0, 0.66, 0.48), vec3(0.95, 0.97, 1.0), smoothstep(0.0, 0.3, sunUp));
      foamCol = tint * light * 0.9;
    }
    float e = (1.0 - smoothstep(0.55 * uRadius, 0.95 * uRadius, v_r)) * uStrength;
    vec3 rgb = foamCol * foam + s.rgb * (1.0 - foam);
    float a = foam + s.a * (1.0 - foam);
    out_FragColor = vec4(rgb * e * shore, a * e * shore);   // premultiplied
  }
`;

export class OceanPatch {
  /** @param {object} state shared per-frame values written by oceanSurface.js */
  constructor(state, opts = {}) {
    this._state = state;
    this._heightScale = opts.waveHeight ?? 1.0;
    this._chop = opts.chop ?? 3.0; // crest height (m) of the sparse tall sharp waves
    this._rogue = opts.rogue ?? 7.0; // height (m) of the rare very tall swells
    this._command = undefined;
    this._frame = new Cesium.Matrix4();
    this._col = new Cesium.Cartesian4();
    this._e = new Cesium.Cartesian3();
    this._n = new Cesium.Cartesian3();
    this._u = new Cesium.Cartesian3();
    this._centerRel = new Cesium.Cartesian3();
    this._sphere = new Cesium.BoundingSphere(new Cesium.Cartesian3(), PATCH_RADIUS_M + 50);
    this.show = true;
  }

  _build(context) {
    const { verts, indices } = buildMesh();
    const vertexBuffer = Cesium.Buffer.createVertexBuffer({
      context,
      typedArray: verts,
      usage: Cesium.BufferUsage.STATIC_DRAW
    });
    const indexBuffer = Cesium.Buffer.createIndexBuffer({
      context,
      typedArray: indices,
      usage: Cesium.BufferUsage.STATIC_DRAW,
      indexDatatype: Cesium.IndexDatatype.UNSIGNED_SHORT
    });
    const vertexArray = new Cesium.VertexArray({
      context,
      attributes: [
        { index: 0, vertexBuffer, componentsPerAttribute: 2, componentDatatype: Cesium.ComponentDatatype.FLOAT }
      ],
      indexBuffer
    });
    const shaderProgram = Cesium.ShaderProgram.fromCache({
      context,
      vertexShaderSource: VERTEX,
      fragmentShaderSource: FRAGMENT,
      attributeLocations: { aLocal: 0 }
    });
    const renderState = Cesium.RenderState.fromCache({
      depthTest: { enabled: true },
      depthMask: true,
      cull: { enabled: false },
      blending: Cesium.BlendingState.PRE_MULTIPLIED_ALPHA_BLEND
    });
    const s = this._state;
    const uniformMap = {
      uCenterRel: () => this._centerRel,
      uE: () => this._e,
      uN: () => this._n,
      uU: () => this._u,
      uOriginMod: () => s.originMod,
      uSeaH: () => s.seaH,
      uTime: () => s.time,
      uWaveSpeed: () => s.waveSpeed,
      uHeightScale: () => this._heightScale,
      uChop: () => this._chop,
      uRogue: () => this._rogue,
      uRadius: () => PATCH_RADIUS_M,
      uStrength: () => s.patchOn,
      uMask: () => s.maskTexture ?? context.defaultTexture,
      uMaskInfo: () => s.maskInfo,
      uMaskOn: () => (s.maskTexture ? 1 : 0)
    };
    this._command = new Cesium.DrawCommand({
      vertexArray,
      shaderProgram,
      renderState,
      uniformMap,
      pass: Cesium.Pass.OPAQUE, // blended by hand over the globe (the translucent pass would route it through OIT)
      primitiveType: Cesium.PrimitiveType.TRIANGLES,
      boundingVolume: this._sphere,
      owner: this
    });
  }

  update(frameState) {
    const s = this._state;
    if (!this.show || !frameState.passes.render || s.patchOn <= 0.002) return;
    if (frameState.mode !== Cesium.SceneMode.SCENE3D) return;
    if (!this._command) this._build(frameState.context);

    const camPos = frameState.camera.positionWC;
    Cesium.Transforms.eastNorthUpToFixedFrame(s.nadir, undefined, this._frame);
    for (const [i, out] of [[0, this._e], [1, this._n], [2, this._u]]) {
      Cesium.Matrix4.getColumn(this._frame, i, this._col);
      out.x = this._col.x;
      out.y = this._col.y;
      out.z = this._col.z;
    }
    Cesium.Cartesian3.subtract(s.nadir, camPos, this._centerRel);
    Cesium.Cartesian3.clone(s.nadir, this._sphere.center);
    frameState.commandList.push(this._command);
  }

  isDestroyed() {
    return false;
  }

  destroy() {
    if (this._command) {
      this._command.vertexArray.destroy();
      this._command.shaderProgram.destroy();
      this._command = undefined;
    }
  }
}
