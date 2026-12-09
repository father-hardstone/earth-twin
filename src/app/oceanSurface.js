import * as Cesium from 'cesium';
import { OCEAN_COMMON, PERIOD_M } from './oceanShaders.js';
import { OceanPatch, PATCH_RADIUS_M } from './oceanPatch.js';

/**
 * Animated sea. Two layers that hand over to each other:
 *  - A globe material (a per-pixel shader on the globe surface, no geometry, no data): the flat sea. The
 *    surface does not move, only its lighting does (tilted normals from five wave layers, Fresnel sky
 *    reflection, GGX sun glint, water-body colour over the satellite imagery). See oceanShaders.js.
 *  - Near the camera (below ~1.5 km up), a 3D wave patch (oceanPatch.js) takes over within ~2 km of the
 *    point under you: same waves, but the surface itself rises and falls.
 *
 * Where is sea? The terrain provider clamps everything below sea level to exactly 0 m, so the sea is
 * the part of the globe at ~0 m. (This also floods the few dry lowlands below sea level; accepted.)
 * The whole effect fades out between FADE_START and FADE_END camera heights: from up there the waves are
 * invisible, and the coarse terrain mesh would give the sea a jagged coast.
 */
const FADE_START_HEIGHT_M = 80_000;
const FADE_END_HEIGHT_M = 250_000;
// The 3D patch is only worth drawing when you can resolve its detail.
const PATCH_FULL_BELOW_M = 600;
const PATCH_GONE_ABOVE_M = 1500;

const OCEAN_FRAGMENT = `
  ${OCEAN_COMMON}
  // Uniforms (declared by the Material from its fabric): time (s), originMod (camera position modulo the
  // noise period, metres), camPos (camera position, Earth-fixed, metres), waveSpeed (1 = default),
  // strength (0..1 master amount), nadir (surface point under the camera), patchR / patchOn (the 3D patch's
  // radius and how much it is on: inside it this material steps aside).

  czm_material czm_getMaterial(czm_materialInput materialInput) {
    czm_material material = czm_getDefaultMaterial(materialInput);
    material.alpha = 0.0;

    // Sea mask: the terrain is exactly 0 m there. Soft edge so the coast is not a hard line.
    float mask = (1.0 - smoothstep(0.05, 0.9, materialInput.height)) * strength;
    if (mask < 0.003) return material;

    vec3 relEC = -materialInput.positionToEyeEC;          // surface point relative to the camera (eye space)
    // Wave coordinates are world-aligned: the surface point relative to the camera, rotated to Earth-fixed
    // axes, plus the camera position modulo the noise period (so the pattern is fixed to the ground).
    mat3 toWorld = mat3(czm_inverseView);
    vec3 q = toWorld * relEC + originMod;
    // Surface up: the ellipsoid normal at this point (camera position + offset, both Earth-fixed).
    // (Not the input's own normal field or tangent frame: Cesium scans the shader text for the former, even
    // in comments, and drops the whole material; the latter is not filled in for this surface.)
    vec3 pW = camPos + toWorld * relEC;
    vec3 up = normalize(vec3(pW.x, pW.y, pW.z * 1.0067395));

    // Hand over to the 3D patch inside its radius.
    float own = mix(1.0, smoothstep(0.55 * patchR, 0.95 * patchR, length(pW - nadir)), patchOn);
    mask *= own;
    if (mask < 0.003) return material;

    vec4 s = oceanShade(q, up, relEC, time, waveSpeed, vec3(0.0));
    float alpha = s.a * mask;
    material.alpha = alpha;
    material.diffuse = s.rgb * mask / max(alpha, 1e-4);
    return material;
  }
`;

function smoothstep01(t) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

export function addOceanSurface(viewer, opts = {}) {
  const scene = viewer.scene;
  const baseStrength = opts.strength ?? 1.0;
  const material = new Cesium.Material({
    fabric: {
      type: 'EarthTwinOcean',
      uniforms: {
        time: 0.0,
        originMod: new Cesium.Cartesian3(),
        camPos: new Cesium.Cartesian3(),
        waveSpeed: opts.waveSpeed ?? 1.0,
        strength: baseStrength,
        nadir: new Cesium.Cartesian3(),
        patchR: PATCH_RADIUS_M,
        patchOn: 0.0
      },
      source: OCEAN_FRAGMENT
    },
    translucent: false
  });
  scene.globe.material = material;

  // Per-frame values shared with the 3D patch.
  const state = {
    time: 0,
    waveSpeed: opts.waveSpeed ?? 1.0,
    originMod: new Cesium.Cartesian3(),
    nadir: new Cesium.Cartesian3(),
    patchOn: 0
  };
  const patch = new OceanPatch(state, { waveHeight: opts.waveHeight ?? 2.5, chop: opts.chop ?? 3.0, rogue: opts.rogue ?? 7.0 });
  scene.primitives.add(patch);

  const t0 = performance.now();
  const remove = scene.preRender.addEventListener(() => {
    const height = scene.camera.positionCartographic?.height ?? 0;
    const fade = smoothstep01((height - FADE_START_HEIGHT_M) / (FADE_END_HEIGHT_M - FADE_START_HEIGHT_M));
    const p = scene.camera.positionWC;
    state.time = (performance.now() - t0) / 1000;
    Cesium.Cartesian3.fromElements(
      ((p.x % PERIOD_M) + PERIOD_M) % PERIOD_M,
      ((p.y % PERIOD_M) + PERIOD_M) % PERIOD_M,
      ((p.z % PERIOD_M) + PERIOD_M) % PERIOD_M,
      state.originMod
    );
    scene.globe.ellipsoid.scaleToGeodeticSurface(p, state.nadir);
    state.patchOn =
      patch.show && scene.mode === Cesium.SceneMode.SCENE3D
        ? 1 - smoothstep01((height - PATCH_FULL_BELOW_M) / (PATCH_GONE_ABOVE_M - PATCH_FULL_BELOW_M))
        : 0;

    const u = material.uniforms;
    u.strength = baseStrength * (1 - fade);
    u.time = state.time;
    u.camPos = Cesium.Cartesian3.clone(p, u.camPos);
    u.originMod = Cesium.Cartesian3.clone(state.originMod, u.originMod);
    u.nadir = Cesium.Cartesian3.clone(state.nadir, u.nadir);
    u.patchOn = state.patchOn;
  });

  return {
    material,
    patch,
    setEnabled(on) {
      scene.globe.material = on ? material : undefined;
      patch.show = on;
    },
    destroy() {
      remove();
      scene.globe.material = undefined;
      scene.primitives.remove(patch);
    }
  };
}
