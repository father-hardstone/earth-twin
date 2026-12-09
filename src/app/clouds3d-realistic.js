import * as Cesium from 'cesium';

// Compose GIBS tiles (WMS GetMap) into a global equirectangular canvas,
// then create two ellipsoid primitives: a high-altitude image layer and
// a lower-frequency tiled FBM detail layer. Adds LOD blending based on camera height.

async function fetchTileWMS(layer, bbox, width, height, time) {
  const base = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
  const t = time || new Date().toISOString().slice(0, 10);
  const url = `${base}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=${layer}&STYLES=&FORMAT=image/png&CRS=EPSG:4326&BBOX=${bbox}&WIDTH=${width}&HEIGHT=${height}&TIME=${t}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`WMS tile fetch failed: ${resp.status}`);
  const blob = await resp.blob();
  const img = await createImageBitmap(blob);
  return img;
}

async function composeMosaic(layers, width = 2048, height = 1024, time) {
  // We'll request an 8x4 tile grid (256x256 tiles) to compose the mosaic.
  const tilesX = 8;
  const tilesY = 4;
  const tileW = Math.floor(width / tilesX);
  const tileH = Math.floor(height / tilesY);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  // Try each GIBS layer in order until one succeeds for all tiles.
  let usedLayer = null;
  for (const layer of layers) {
    try {
      for (let ty = 0; ty < tilesY; ty++) {
        for (let tx = 0; tx < tilesX; tx++) {
          const lonMin = -180 + (tx * 360) / tilesX;
          const lonMax = -180 + ((tx + 1) * 360) / tilesX;
          const latMin = -90 + (ty * 180) / tilesY;
          const latMax = -90 + ((ty + 1) * 180) / tilesY;
          const bbox = `${lonMin},${latMin},${lonMax},${latMax}`;
          const img = await fetchTileWMS(layer, bbox, tileW, tileH, time);
          ctx.drawImage(img, tx * tileW, (tilesY - 1 - ty) * tileH, tileW, tileH);
        }
      }
      usedLayer = layer;
      break;
    } catch (e) {
      // try next layer
      console.warn('layer fetch failed, trying next:', layer, e);
      ctx.clearRect(0, 0, width, height);
    }
  }

  if (!usedLayer) throw new Error('Could not compose mosaic from any GIBS layer');
  return { canvas, usedLayer };
}

export async function addRealisticClouds(viewer, opts = {}) {
  const scene = viewer.scene;
  const ellipsoid = scene.globe.ellipsoid;
  const radii = ellipsoid.radii;
  const width = opts.width || 2048;
  const height = opts.height || 1024;
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  const time = opts.time || d.toISOString().slice(0, 10);

  const layers = [
    'VIIRS_SNPP_CorrectedReflectance_TrueColor',
    'MODIS_Terra_CorrectedReflectance_TrueColor',
    'BlueMarble_ShadedRelief_Bathymetry'
  ];

  const { canvas, usedLayer } = await composeMosaic(layers, width, height, time);
  console.log('Composed cloud mosaic from', usedLayer);

  // Large-scale cloud ellipsoid (high altitude)
  const largeOffset = opts.largeOffsetMeters || 10000; // 10km
  const smallOffset = opts.smallOffsetMeters || 2500; // 2.5km
  const radius = (r) => r * (1 + opts.metersToScale ? opts.metersToScale / r : 0);
  const baseR = ellipsoid.radii.x; // approximate

  const createImageLayer = (offsetMeters, opacity) => {
    const offset = offsetMeters / baseR;
    const layerRadii = new Cesium.Cartesian3(
      radii.x * (1 + offset),
      radii.y * (1 + offset),
      radii.z * (1 + offset)
    );

    const geom = new Cesium.EllipsoidGeometry({
      radii: layerRadii,
      stackPartitions: 64,
      slicePartitions: 64,
      vertexFormat: Cesium.VertexFormat.POSITION_AND_ST
    });

    const instance = new Cesium.GeometryInstance({ geometry: geom });

    const fabric = {
      type: 'CloudMosaic',
      uniforms: {
        image: canvas,
        u_opacity: opacity
      },
      source: `
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          vec2 st = materialInput.st;
          vec4 tex = texture(image, st);
          
          // Calculate brightness (luma)
          float luma = dot(tex.rgb, vec3(0.299, 0.587, 0.114));
          
          // Clouds are white/gray. Measure channel differences (saturation).
          float maxDiff = max(max(abs(tex.r - tex.g), abs(tex.g - tex.b)), abs(tex.b - tex.r));
          
          // Threshold to isolate clouds (ocean is dark, land is darker than clouds)
          float threshold = 0.133;
          float t = (luma - threshold) / (1.0 - threshold);
          float cloudAlpha = clamp(t, 0.0, 1.0);
          
          // Keep only low-saturation pixels (clouds) and filter out highly saturated ones (deserts/land)
          float saturationScale = smoothstep(0.15, 0.05, maxDiff);
          
          czm_material m = czm_getDefaultMaterial(materialInput);
          m.diffuse = mix(tex.rgb, vec3(1.0), 0.35); // Maintain subtle cloud shadows but make them clean white
          m.alpha = cloudAlpha * saturationScale * u_opacity;
          return m;
        }
      `
    };

    const material = new Cesium.Material({ fabric });
    const appearance = new Cesium.MaterialAppearance({ material, translucent: true, flat: true });
    const prim = new Cesium.Primitive({ geometryInstances: instance, appearance, asynchronous: false, allowPicking: false });
    scene.primitives.add(prim);
    return { prim, material };
  };

  const largeLayer = createImageLayer(largeOffset, opts.largeOpacity ?? 0.9);

  // Small-scale detail layer uses tiled FBM mapped with high frequency
  const createDetailLayer = (offsetMeters, opacity, scale) => {
    const offset = offsetMeters / baseR;
    const layerRadii = new Cesium.Cartesian3(
      radii.x * (1 + offset),
      radii.y * (1 + offset),
      radii.z * (1 + offset)
    );

    const geom = new Cesium.EllipsoidGeometry({
      radii: layerRadii,
      stackPartitions: 64,
      slicePartitions: 64,
      vertexFormat: Cesium.VertexFormat.POSITION_AND_ST
    });

    const instance = new Cesium.GeometryInstance({ geometry: geom });

    const fabric = {
      type: 'CloudDetail',
      uniforms: { u_time: 0.0, u_scale: scale, u_opacity: opacity },
      source: `
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = hash(i + vec2(0.0));
          float b = hash(i + vec2(1.0,0.0));
          float c = hash(i + vec2(0.0,1.0));
          float d = hash(i + vec2(1.0,1.0));
          return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
        }
        float fbm(vec2 p) {
          float v=0.0; float a=0.5;
          for(int i=0;i<5;i++){ v+=a*noise(p); p*=2.0; a*=0.5; }
          return v;
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          vec2 st = materialInput.st * u_scale;
          float v = fbm(st + vec2(u_time*0.02));
          float c = smoothstep(0.45,0.7,v);
          czm_material m = czm_getDefaultMaterial(materialInput);
          m.diffuse = vec3(1.0);
          m.alpha = c * u_opacity;
          return m;
        }
      `
    };

    const material = new Cesium.Material({ fabric });
    const appearance = new Cesium.MaterialAppearance({ material, translucent: true, flat: true });
    const prim = new Cesium.Primitive({ geometryInstances: instance, appearance, asynchronous: false, allowPicking: false });
    scene.primitives.add(prim);
    return { prim, material };
  };

  const detailLayer = createDetailLayer(smallOffset, opts.detailOpacity ?? 0.55, opts.detailScale ?? 60.0);

  // Animate detail FBM time and apply simple LOD blending by camera altitude
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    const dt = (now - last) / 1000.0;
    last = now;

    // advance time uniform
    if (detailLayer.material && detailLayer.material.uniforms) {
      detailLayer.material.uniforms.u_time = (detailLayer.material.uniforms.u_time || 0) + dt;
    }

    // LOD blending
    const camPos = viewer.camera.positionCartographic?.height ?? Cesium.Cartographic.fromCartesian(viewer.camera.position).height;
    const h = camPos || 1e6;
    // fade detail in below 50000m, fully visible below 5000m
    const detailAlpha = Math.max(0, Math.min(1, (50000 - h) / (50000 - 5000)));
    if (detailLayer.material && detailLayer.material.uniforms) {
      detailLayer.material.uniforms.u_opacity = (opts.detailOpacity ?? 0.55) * detailAlpha;
    }
    // fade large layer slightly when very close to avoid z-fighting
    const largeAlpha = Math.max(0.25, Math.min(1, (h - 1000) / 50000));
    if (largeLayer.material && largeLayer.material.uniforms) {
      largeLayer.material.uniforms.u_opacity = (opts.largeOpacity ?? 0.9) * largeAlpha;
    }
  };

  const listener = scene.postRender.addEventListener(tick);

  return {
    setVisible(visible) {
      if (largeLayer && largeLayer.prim) largeLayer.prim.show = visible;
      if (detailLayer && detailLayer.prim) detailLayer.prim.show = visible;
    },
    destroy() {
      try { scene.postRender.removeEventListener(listener); } catch (e) {}
      try { scene.primitives.remove(largeLayer.prim); } catch (e) {}
      try { scene.primitives.remove(detailLayer.prim); } catch (e) {}
    },
    source: usedLayer,
    canvas
  };
}
