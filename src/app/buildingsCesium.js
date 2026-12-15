import * as Cesium from 'cesium';

/**
 * 3D buildings from Cesium OSM Buildings: every OpenStreetMap building in the world, already built into streamed 3D
 * tiles with levels of detail (as Google Earth does with its own). Cesium decodes them on background threads and only
 * fetches what the view needs, so nothing is built on the main thread and no OpenStreetMap server is asked.
 *
 * The tiles carry walls and roofs but no pictures. So:
 *  - roofs take their colour from the satellite photo itself, a patch of which (around where you are looking) is
 *    handed to the shader: every roof looks as it does from above;
 *  - facades are drawn on the graphics card: a wall material per building (limestone, plaster, concrete, brick in
 *    several colours), floors and window bays sized per building, frames and sills, balconies on some homes, glass
 *    that reflects the sky, and some rooms lit at night. Steel towers and leaning surfaces get no windows.
 *
 * Needs a Cesium ion access token (VITE_CESIUM_ION_TOKEN).
 */
const SHOW_BELOW_M = 25_000; // camera height: higher up the buildings are smaller than a pixel, so nothing is streamed
const PHOTO_TILES = 6; // the photo patch is PHOTO_TILES x PHOTO_TILES map tiles
const PHOTO_BELOW_M = 8000; // camera height above ground under which roofs are coloured from the photo

// The style's colour multiplies whatever the shader makes, roofs included: so only light tints here (the wall materials
// themselves are chosen in the shader), and strong colours only where they are mapped or for steel.
const kind = (names) => names.map((n) => `\${feature['building']} === '${n}'`).join(' || ');
const STYLE = new Cesium.Cesium3DTileStyle({
  color: {
    conditions: [
      ["${feature['man_made']} === 'tower' || ${feature['man_made']} === 'mast' || ${feature['tower:construction']} === 'lattice'", "color('#6e5a44')"],
      ["${feature['cesium#color']} !== undefined", "color(${feature['cesium#color']}) * 0.45 + color('#ffffff') * 0.55"],
      [kind(['office', 'commercial', 'retail', 'hotel', 'hospital', 'university']), "color('#eef2f6')"],
      [kind(['industrial', 'warehouse', 'factory', 'manufacture', 'hangar', 'service']), "color('#e6e6e4')"],
      ['true', "color('#ffffff')"]
    ]
  }
});

const FRAGMENT = `
  float hashF(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hashF(i.x + i.y * 57.0), b = hashF(i.x + 1.0 + i.y * 57.0);
    float c = hashF(i.x + (i.y + 1.0) * 57.0), d = hashF(i.x + 1.0 + (i.y + 1.0) * 57.0);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float band(float c, float a, float b, float w) {
    return smoothstep(a - w, a + w, c) * (1.0 - smoothstep(b - w, b + w, c));
  }

  // Wall materials: limestone, white and coloured plaster, concrete, bricks.
  vec3 wallColour(float k, out float brick) {
    brick = 0.0;
    if (k < 1.0) return vec3(0.84, 0.78, 0.66);
    if (k < 2.0) return vec3(0.9, 0.89, 0.86);
    if (k < 3.0) return vec3(0.64, 0.64, 0.62);
    if (k < 4.0) return vec3(0.84, 0.72, 0.52);
    if (k < 5.0) return vec3(0.84, 0.66, 0.57);
    brick = 1.0;
    if (k < 6.0) return vec3(0.56, 0.32, 0.24);
    if (k < 7.0) return vec3(0.42, 0.27, 0.21);
    return vec3(0.72, 0.55, 0.42);
  }

  void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    vec3 pWC = fsInput.attributes.positionWC;
    vec3 upWC = normalize(pWC);
    vec3 upMC = normalize(mat3(czm_inverseModel) * upWC);
    vec3 nEC = normalize(fsInput.attributes.normalEC);
    vec3 n = normalize(mat3(czm_inverseModelView) * nEC);
    vec3 p = fsInput.attributes.positionMC; // the tile's own frame: small numbers, precise to the centimetre
    float id = float(fsInput.featureIds.featureId_0);
    float r = hashF(id + 0.5);
    float sunUp = dot(czm_lightDirectionWC, upWC);
    float lightsOn = 1.0 - smoothstep(-0.04, 0.1, sunUp);
    float vertical = abs(dot(n, upMC));

    if (vertical > 0.04) {
      // Roofs, and anything leaning (mansard roofs, the legs of steel towers): the photo seen from above.
      float lat = atan(pWC.z, length(pWC.xy) * 0.99330562);
      float lon = atan(pWC.y, pWC.x);
      vec2 uv = vec2((lon - u_box.x) / (u_box.y - u_box.x), (u_box.z - log(tan(0.78539816 + lat * 0.5))) / (u_box.z - u_box.w));
      float inside = u_photoOn * step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
      // The photo is used for the roof's hue only: copied as it is, roofs take on trees, courtyards and cast shadows
      // and melt into the ground around them. Kept in the range real roofing has (slate, zinc, gravel, terracotta):
      // greens and dark shadow become grey, brightness lifted above the street's.
      vec3 seen = texture(u_photo, uv).rgb;
      float lum = dot(seen, vec3(0.299, 0.587, 0.114));
      float green = smoothstep(0.0, 0.08, seen.g - max(seen.r, seen.b));
      vec3 hue = mix(seen / max(lum, 0.05), vec3(1.0), 0.5 + 0.5 * green); // tint relative to grey
      float roofLum = 0.42 + 0.32 * smoothstep(0.1, 0.7, lum);
      vec3 roof = clamp(hue * roofLum, 0.0, 1.0);
      roof *= 0.92 + 0.14 * noise2(p.xy * 0.25 + r * 40.0);
      vec3 plain = vec3(0.55, 0.54, 0.52) * (0.85 + 0.2 * r);
      material.diffuse = mix(plain, roof, inside);
      material.roughness = 0.92;
      return;
    }

    vec3 along = normalize(cross(upMC, n));
    float u = dot(p, along);
    float v = dot(p, upMC);
    float brick;
    vec3 wall = wallColour(floor(hashF(id * 1.7) * 8.0), brick);
    wall = mix(wall, vec3(0.95, 0.93, 0.88), 0.18) * (0.95 + 0.12 * r); // lighter: walls should stand out from the ground

    // Facade grid, sized per building: tall glass offices, ordinary homes and flats.
    float glassy = step(0.85, hashF(id * 3.1));
    float floorH = mix(3.0 + 0.5 * hashF(id * 7.0), 3.8, glassy);
    float bay = mix(2.7 + 1.1 * hashF(id * 13.0), 1.6, glassy);
    float fx = u / bay;
    float fy = v / floorH;
    vec2 fw = fwidth(vec2(fx, fy));
    float detail = 1.0 - smoothstep(0.2, 0.5, max(fw.x, fw.y));
    float cx = fract(fx);
    float cy = fract(fy);
    float x0 = mix(0.27, 0.05, glassy), x1 = mix(0.73, 0.95, glassy);
    float y0 = mix(0.3, 0.1, glassy), y1 = mix(0.84, 0.92, glassy);
    float win = band(cx, x0, x1, fw.x) * band(cy, y0, y1, fw.y);
    float frame = band(cx, x0 - 0.05, x1 + 0.05, fw.x) * band(cy, y0 - 0.04, y1 + 0.03, fw.y) - win;
    float sill = band(cx, x0 - 0.08, x1 + 0.08, fw.x) * band(cy, y0 - 0.08, y0 - 0.03, fw.y);
    float balcony = (1.0 - glassy) * step(0.6, hashF(id * 9.0)) * band(cy, 0.02, 0.27, fw.y) * band(cx, x0 - 0.12, x1 + 0.12, fw.x);
    float average = (x1 - x0) * (y1 - y0);

    // Wall: weathering, a line at each floor, mortar courses on brick.
    wall *= 0.94 + 0.08 * noise2(vec2(u * 0.3, v * 0.7) + r * 50.0);
    wall *= 1.0 - 0.1 * detail * (1.0 - smoothstep(0.0, 0.05, cy));
    float brickFine = 1.0 - smoothstep(0.25, 0.6, fwidth(v / 0.075));
    float course = fract(v / 0.075);
    float joint = fract(u / 0.24 + step(0.5, fract(v / 0.15)) * 0.5);
    wall *= 1.0 - brick * brickFine * 0.18 * max(1.0 - smoothstep(0.0, 0.12, course), 1.0 - smoothstep(0.0, 0.05, joint));
    vec3 col = wall;
    col = mix(col, vec3(0.88, 0.87, 0.84), (frame * 0.8 + sill * 0.6) * detail * (1.0 - glassy));
    col = mix(col, vec3(0.12, 0.12, 0.13), balcony * detail * 0.75);

    // Glass: dark inside, the sky reflected at a glancing look.
    float pane = hashF(floor(fx) * 17.0 + floor(fy) * 131.0 + id);
    vec3 view = normalize(-fsInput.attributes.positionEC);
    float fres = pow(1.0 - abs(dot(nEC, view)), 3.0);
    vec3 glassCol = mix(vec3(0.06, 0.08, 0.1), vec3(0.32, 0.42, 0.52), 0.25 + 0.55 * fres) * (0.75 + 0.5 * pane);
    glassCol = mix(glassCol, vec3(0.2, 0.3, 0.36), glassy * 0.4);
    float glass = mix(average * 0.8, win, detail);
    material.diffuse = mix(col, glassCol, glass);
    material.roughness = mix(0.9, 0.12, glass);
    material.specular = mix(material.specular, vec3(0.6), glass * 0.6);

    // At night some rooms are lit.
    float lit = step(pane, mix(0.15, 0.4, hashF(id * 5.0))) * lightsOn;
    vec3 room = mix(vec3(1.0, 0.7, 0.4), vec3(0.95, 0.92, 0.85), step(0.75, fract(pane * 9.0)));
    material.emissive += room * lit * mix(average, win, detail) * 0.9;
  }
`;

const blankPhoto = () => new Cesium.TextureUniform({ typedArray: new Uint8Array([128, 128, 128, 255]), width: 1, height: 1 });

const makeShader = () => new Cesium.CustomShader({
  lightingModel: Cesium.LightingModel.PBR,
  uniforms: {
    u_photo: { type: Cesium.UniformType.SAMPLER_2D, value: blankPhoto() },
    u_box: { type: Cesium.UniformType.VEC4, value: new Cesium.Cartesian4(0, 1, 1, 0) }, // west, east lon; north, south mercator y
    u_photoOn: { type: Cesium.UniformType.FLOAT, value: 0 }
  },
  fragmentShaderText: FRAGMENT
});

/**
 * Keeps a patch of the satellite photo (as the map shows it) under the view, for the roofs. Rebuilt when the view
 * moves well away from its middle or changes scale a lot: a few times on a long flight, never while still.
 */
function createRoofPhoto(viewer, shader) {
  const scene = viewer.scene;
  let current = null; // { z, x0, y0 }
  let busy = false;
  let checked = 0;
  const canvas = new OffscreenCanvas(PHOTO_TILES * 256, PHOTO_TILES * 256);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const carto = new Cesium.Cartographic();

  const build = async (z, x0, y0) => {
    busy = true;
    try {
      const provider = viewer.imageryLayers.get(0).imageryProvider;
      const jobs = [];
      for (let j = 0; j < PHOTO_TILES; j++) {
        for (let i = 0; i < PHOTO_TILES; i++) {
          // The provider may be too busy to take a request just now: ask again a little later.
          const ask = async () => {
            for (let k = 0; k < 20; k++) {
              const req = provider.requestImage(x0 + i, y0 + j, z);
              if (req) return req;
              await new Promise((res) => setTimeout(res, 150));
            }
            return null;
          };
          jobs.push(ask().catch(() => null).then((img) => ({ img, i, j })));
        }
      }
      const tiles = await Promise.all(jobs);
      g.fillStyle = '#808080';
      g.fillRect(0, 0, canvas.width, canvas.height);
      for (const { img, i, j } of tiles) {
        if (!img) continue;
        const flipped = img instanceof ImageBitmap; // Cesium's bitmaps come upside down
        g.save();
        g.translate(i * 256, j * 256 + (flipped ? 256 : 0));
        g.scale(1, flipped ? -1 : 1);
        g.drawImage(img, 0, 0, 256, 256);
        g.restore();
      }
      const data = g.getImageData(0, 0, canvas.width, canvas.height).data;
      const n = 2 ** z;
      const merc = (t) => Math.PI * (1 - (2 * t) / n);
      shader.setUniform('u_photo', new Cesium.TextureUniform({
        typedArray: new Uint8Array(data.buffer), width: canvas.width, height: canvas.height,
        minificationFilter: Cesium.TextureMinificationFilter.LINEAR, magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
      }));
      shader.setUniform('u_box', new Cesium.Cartesian4(
        (x0 / n) * 2 * Math.PI - Math.PI, ((x0 + PHOTO_TILES) / n) * 2 * Math.PI - Math.PI, merc(y0), merc(y0 + PHOTO_TILES)
      ));
      shader.setUniform('u_photoOn', 1);
      current = { z, x0, y0 };
    } finally {
      busy = false;
    }
  };

  const follow = () => {
    const now = performance.now();
    if (busy || now - checked < 500) return;
    checked = now;
    const camera = scene.camera;
    const pos = camera.positionCartographic;
    if (!pos) return;
    const above = pos.height; // near enough: only the scale is chosen from it
    if (above > PHOTO_BELOW_M + 2000) return;
    // Around a point a little ahead of the camera, where you are looking.
    const ahead = Math.min(1500, above * 1.2 + 200) / 6371000;
    carto.latitude = pos.latitude + Math.cos(camera.heading) * ahead;
    carto.longitude = pos.longitude + (Math.sin(camera.heading) * ahead) / Math.cos(pos.latitude);
    const z = above < 700 ? 17 : above < 2500 ? 16 : 15;
    const n = 2 ** z;
    const tx = ((Cesium.Math.toDegrees(carto.longitude) + 180) / 360) * n;
    const lat = carto.latitude;
    const ty = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n;
    const x0 = Math.floor(tx - PHOTO_TILES / 2);
    const y0 = Math.floor(ty - PHOTO_TILES / 2);
    if (current && current.z === z && Math.abs(current.x0 - x0) <= 1 && Math.abs(current.y0 - y0) <= 1) return;
    build(z, x0, y0).catch(() => {});
  };
  scene.preUpdate.addEventListener(follow);
  return () => scene.preUpdate.removeEventListener(follow);
}

export async function createCesiumOsmBuildings(viewer, { enabled = true } = {}) {
  const scene = viewer.scene;
  // Building outlines the app used to fetch itself are no longer needed.
  if ('caches' in window) ['earth-twin-osm-buildings-v1', 'earth-twin-osm-buildings-v2'].forEach((c) => caches.delete(c).catch(() => {}));
  let tileset;
  try {
    tileset = await Cesium.createOsmBuildingsAsync({ style: STYLE });
  } catch (e) {
    console.warn('Cesium OSM Buildings unavailable (an ion access token is needed):', e);
    return null;
  }
  let stopPhoto = () => {};
  try {
    const shader = makeShader();
    tileset.customShader = shader;
    stopPhoto = createRoofPhoto(viewer, shader);
  } catch (e) {
    console.warn('Building facades unavailable:', e); // plain buildings rather than none
  }
  tileset.name = 'cesium-osm-buildings';
  scene.primitives.add(tileset);

  let on = enabled;
  const follow = () => {
    const h = scene.camera.positionCartographic?.height ?? Infinity;
    tileset.show = on && h < SHOW_BELOW_M;
  };
  scene.preUpdate.addEventListener(follow);
  follow();

  return {
    tileset,
    setVisible(v) {
      on = !!v;
      follow();
    },
    destroy() {
      stopPhoto();
      scene.preUpdate.removeEventListener(follow);
      scene.primitives.remove(tileset);
    }
  };
}
