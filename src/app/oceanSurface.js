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

    // Sea mask. With the free terrain the sea is exactly 0 m, so height says it. Cesium's own terrain has the sea at the
    // geoid (tens of metres either way, and with a sea floor in places), so there the tile's water mask says it.
    float heightSea = 1.0 - smoothstep(0.05, 0.9, materialInput.height);
    float mask = heightSea * strength;
    if (useMask > 0.5) mask = smoothstep(0.2, 0.8, materialInput.waterMask) * strength; // (only read when it exists)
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
        patchOn: 0.0,
        useMask: 0.0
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
    patchOn: 0,
    seaH: 0, // height of the sea surface above the ellipsoid under the camera (m)
    maskTexture: null, // water (255) and land (0) around the patch, from the terrain's water mask (see buildMask)
    maskInfo: new Cesium.Cartesian3(0, 0, 1)
  };
  let water = 1; // 0..1: is the camera over water (eases, so the 3D waves fade rather than pop)
  let probeAt = 0;
  let ringAt = 0;
  let ringBusy = false;
  let seaTarget = null; // the highest water within the patch's reach (+1 m), once known
  const carto = new Cesium.Cartographic();

  /** Is this spot water, by the terrain tile's own water mask? true / false, or null when that is not known. */
  const waterAt = (c) => {
    const tiles = scene.globe._surface?._tilesToRender;
    if (!tiles) return null;
    for (const tile of tiles) {
      const r = tile.rectangle;
      if (c.longitude < r.west || c.longitude > r.east || c.latitude < r.south || c.latitude > r.north) continue;
      const wm = tile.data?.terrainData?._waterMask;
      if (!wm || !wm.length) return null;
      if (wm.length === 1) return wm[0] > 0;
      const n = Math.round(Math.sqrt(wm.length));
      const u = (c.longitude - r.west) / (r.east - r.west);
      const v = (c.latitude - r.south) / (r.north - r.south);
      const x = Math.min(n - 1, Math.max(0, Math.floor(u * n)));
      const y = Math.min(n - 1, Math.max(0, Math.floor((1 - v) * n)));
      return wm[y * n + x] > 127 || wm[y * n + x] === 1;
    }
    return null;
  };
  // ---- land mask for the 3D patch
  const MASK_N = 512;
  const MASK_HALF_M = 2200;
  const MASK_REBUILD_M = 800;
  const MASK_MAX_AGE_MS = 5000;
  const maskBytes = new Uint8Array(MASK_N * MASK_N);
  let mask = null; // { lon, lat, cart, e, n, at }
  const eastNorth = new Cesium.Matrix4();
  const column = new Cesium.Cartesian4();
  const maskDelta = new Cesium.Cartesian3();
  const buildMask = () => {
    const tiles = scene.globe._surface?._tilesToRender;
    if (!tiles?.length) return;
    const c = Cesium.Cartographic.fromCartesian(state.nadir, scene.globe.ellipsoid);
    const R = 6378137;
    const cos0 = Math.max(0.05, Math.cos(c.latitude));
    const cell = (2 * MASK_HALF_M) / MASK_N;
    maskBytes.fill(255); // unknown counts as water: the patch is only removed where the mask says land
    for (const tile of tiles) {
      const wm = tile.data?.terrainData?._waterMask;
      if (!wm || !wm.length) continue;
      const r = tile.rectangle;
      const i0 = Math.max(0, Math.floor(((r.west - c.longitude) * R * cos0 + MASK_HALF_M) / cell));
      const i1 = Math.min(MASK_N - 1, Math.floor(((r.east - c.longitude) * R * cos0 + MASK_HALF_M) / cell));
      const j0 = Math.max(0, Math.floor(((r.south - c.latitude) * R + MASK_HALF_M) / cell));
      const j1 = Math.min(MASK_N - 1, Math.floor(((r.north - c.latitude) * R + MASK_HALF_M) / cell));
      if (i1 < i0 || j1 < j0) continue;
      if (wm.length === 1) {
        const v = wm[0] > 0 ? 255 : 0;
        for (let j = j0; j <= j1; j++) maskBytes.fill(v, j * MASK_N + i0, j * MASK_N + i1 + 1);
        continue;
      }
      const n = Math.round(Math.sqrt(wm.length));
      const w = r.east - r.west;
      const h = r.north - r.south;
      for (let j = j0; j <= j1; j++) {
        const lat = c.latitude + ((j + 0.5) * cell - MASK_HALF_M) / R;
        const row = Math.min(n - 1, Math.max(0, Math.floor((1 - (lat - r.south) / h) * n))) * n;
        for (let i = i0; i <= i1; i++) {
          const lon = c.longitude + ((i + 0.5) * cell - MASK_HALF_M) / (R * cos0);
          const col = Math.min(n - 1, Math.max(0, Math.floor(((lon - r.west) / w) * n)));
          const m = wm[row + col];
          maskBytes[j * MASK_N + i] = m > 127 || m === 1 ? 255 : 0;
        }
      }
    }
    if (!state.maskTexture) {
      state.maskTexture = new Cesium.Texture({
        context: scene.context,
        width: MASK_N,
        height: MASK_N,
        pixelFormat: Cesium.PixelFormat.LUMINANCE,
        pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
        sampler: new Cesium.Sampler({
          minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
          magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR,
          wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE,
          wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE
        })
      });
    }
    state.maskTexture.copyFrom({ source: { width: MASK_N, height: MASK_N, arrayBufferView: maskBytes } });
    const cart = Cesium.Cartesian3.fromRadians(c.longitude, c.latitude, 0);
    Cesium.Transforms.eastNorthUpToFixedFrame(cart, scene.globe.ellipsoid, eastNorth);
    Cesium.Matrix4.getColumn(eastNorth, 0, column);
    const e = new Cesium.Cartesian3(column.x, column.y, column.z);
    Cesium.Matrix4.getColumn(eastNorth, 1, column);
    mask = { cart, e, n: new Cesium.Cartesian3(column.x, column.y, column.z), at: performance.now() };
  };
  const updateMask = (now) => {
    if (!mask) return true;
    Cesium.Cartesian3.subtract(state.nadir, mask.cart, maskDelta);
    const east = Cesium.Cartesian3.dot(maskDelta, mask.e);
    const north = Cesium.Cartesian3.dot(maskDelta, mask.n);
    state.maskInfo.x = east;
    state.maskInfo.y = north;
    state.maskInfo.z = MASK_HALF_M;
    return Math.hypot(east, north) > MASK_REBUILD_M || now - mask.at > MASK_MAX_AGE_MS;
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
    // Cesium's terrain: where the sea is, and how high (its surface is not at 0 m).
    const useMask = scene.terrainProvider?.hasWaterMask ? 1 : 0;
    if (useMask) {
      const now = performance.now();
      if (height < 4000 && now - probeAt > 150) {
        probeAt = now;
        Cesium.Cartographic.fromCartesian(p, scene.globe.ellipsoid, carto);
        const isWater = waterAt(carto);
        if (isWater !== null) {
          const h = scene.globe.getHeight(carto);
          if (isWater && Number.isFinite(h) && seaTarget === null) state.seaH = h; // until the ring below has answered
          water = isWater ? 1 : 0;
        }
      }
      // The patch must sit on the highest water within its reach: the terrain under the sea is not flat (a shelf at
      // sea level next to a deeper floor), and anywhere the ground is above the patch, only wave crests show through
      // with dark holes between them. Sampled in the background (asking the globe directly costs ~3 ms a point).
      if (height < 4000 && water && !ringBusy && now - ringAt > 1500) {
        ringAt = now;
        Cesium.Cartographic.fromCartesian(p, scene.globe.ellipsoid, carto);
        const pts = [];
        for (const r of [0, 400, 900, 1400, 1900]) {
          for (let k = 0; k < (r ? 8 : 1); k++) {
            const b = (k / 8) * Math.PI * 2;
            const c = new Cesium.Cartographic(
              carto.longitude + (r * Math.sin(b)) / (6378137 * Math.max(0.05, Math.cos(carto.latitude))),
              carto.latitude + (r * Math.cos(b)) / 6378137
            );
            if (waterAt(c) === true) pts.push(c);
          }
        }
        if (pts.length) {
          ringBusy = true;
          Cesium.sampleTerrain(scene.terrainProvider, 13, pts)
            .then((res) => {
              const top = Math.max(...res.map((c) => c.height).filter(Number.isFinite));
              if (Number.isFinite(top)) seaTarget = top + 1.0; // a metre over it: the finer terrain drawn up close differs
            })
            .catch(() => {})
            .finally(() => {
              ringBusy = false;
            });
        }
      }
      if (seaTarget !== null) {
        const d = seaTarget - state.seaH;
        state.seaH = Math.abs(d) > 30 ? seaTarget : state.seaH + d * 0.1; // ease small changes, jump big ones
      }
    } else {
      state.seaH = 0;
      water = 1;
    }
    if (useMask && height < 4000 && patch.show && updateMask(performance.now())) {
      try {
        buildMask();
        updateMask(performance.now());
      } catch (e) {}
    }
    state.patchOn =
      patch.show && scene.mode === Cesium.SceneMode.SCENE3D
        ? (1 - smoothstep01((height - state.seaH - PATCH_FULL_BELOW_M) / (PATCH_GONE_ABOVE_M - PATCH_FULL_BELOW_M))) * (useMask ? water : 1)
        : 0;

    const u = material.uniforms;
    u.strength = baseStrength * (1 - fade);
    u.time = state.time;
    u.camPos = Cesium.Cartesian3.clone(p, u.camPos);
    u.originMod = Cesium.Cartesian3.clone(state.originMod, u.originMod);
    u.nadir = Cesium.Cartesian3.clone(state.nadir, u.nadir);
    u.patchOn = state.patchOn;
    u.useMask = useMask;
  });

  viewer.earthTwinOcean = {
    /** Height of the sea surface at this spot (m above the ellipsoid) if it is water, else null. */
    waterHeightAt(c) {
      if (!scene.terrainProvider?.hasWaterMask) {
        const h = scene.globe.getHeight(c);
        return Number.isFinite(h) && h <= 0.5 ? 0 : null;
      }
      return waterAt(c) === true && Number.isFinite(scene.globe.getHeight(c)) ? scene.globe.getHeight(c) : null;
    }
  };

  return {
    material,
    patch,
    setEnabled(on) {
      scene.globe.material = on ? material : undefined;
      patch.show = on;
    },
    destroy() {
      remove();
      state.maskTexture?.destroy();
      state.maskTexture = null;
      scene.globe.material = undefined;
      scene.primitives.remove(patch);
    }
  };
}
