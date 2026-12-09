import * as Cesium from 'cesium';

// Fetch a global equirectangular cloud image from GIBS via WMS and create
// two ellipsoid layers that map it as a texture. Uses VIIRS if available,
// falls back to MODIS and BlueMarble for coverage.
async function fetchGIBSLayerImage(layer, width = 4096, height = 2048, time) {
  const base = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
  const bbox = '-180,-90,180,90';
  const t = time || new Date().toISOString().slice(0, 10);
  const url = `${base}?SERVICE=WMS&REQUEST=GetMap&LAYERS=${layer}&STYLES=&FORMAT=image/png&CRS=EPSG:4326&BBOX=${bbox}&WIDTH=${width}&HEIGHT=${height}&TIME=${t}`;

  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`GIBS WMS fetch failed: ${resp.status}`);
  const blob = await resp.blob();
  const img = await createImageBitmap(blob);
  return img;
}

function canvasFromImageBitmap(bitmap) {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  return canvas;
}

export async function addTexturedCloudLayers(viewer, opts = {}) {
  const scene = viewer.scene;
  const ellipsoid = scene.globe.ellipsoid;
  const radii = ellipsoid.radii;
  const width = opts.width || 4096;
  const height = opts.height || 2048;
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  const date = opts.time || d.toISOString().slice(0, 10);

  // Preferred layers (VIIRS has good coverage and frequent updates)
  const layers = [
    'VIIRS_SNPP_CorrectedReflectance_TrueColor',
    'MODIS_Terra_CorrectedReflectance_TrueColor',
    'BlueMarble_ShadedRelief_Bathymetry'
  ];

  let bitmap = null;
  let usedLayer = null;
  for (const layer of layers) {
    try {
      bitmap = await fetchGIBSLayerImage(layer, width, height, date);
      usedLayer = layer;
      break;
    } catch (e) {
      // try next
    }
  }

  if (!bitmap) {
    throw new Error('Could not fetch any GIBS layer for clouds');
  }

  const canvas = canvasFromImageBitmap(bitmap);

  // Two cloud layers at different altitudes and opacities
  const createCloudPrimitive = (offset, opacity, speed) => {
    const layerRadii = new Cesium.Cartesian3(
      radii.x * (1 + offset),
      radii.y * (1 + offset),
      radii.z * (1 + offset)
    );

    const ellipsoidGeometry = new Cesium.EllipsoidGeometry({
      radii: layerRadii,
      stackPartitions: 64,
      slicePartitions: 64,
      vertexFormat: Cesium.VertexFormat.POSITION_AND_ST
    });

    const geometryInstance = new Cesium.GeometryInstance({ geometry: ellipsoidGeometry });

    // Fabric material that samples the provided image canvas and applies opacity
    const fabric = {
      type: 'CloudImage',
      uniforms: {
        image: canvas,
        u_opacity: opacity,
        u_offset: [0.0, 0.0]
      },
      source: `
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          vec2 st = materialInput.st + vec2(u_offset[0], u_offset[1]);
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

    const appearance = new Cesium.MaterialAppearance({
      material,
      translucent: true,
      faceForward: false,
      flat: true
    });

    const primitive = new Cesium.Primitive({
      geometryInstances: geometryInstance,
      appearance,
      asynchronous: false,
      allowPicking: false,
      releaseGeometryInstances: false
    });

    scene.primitives.add(primitive);
    return { primitive, material };
  };

  const layerA = createCloudPrimitive(opts.baseOffset || 0.01, opts.opacityA ?? 0.9, opts.speedA ?? 0.01);
  const layerB = createCloudPrimitive((opts.baseOffset || 0.01) + 0.003, opts.opacityB ?? 0.55, opts.speedB ?? -0.004);

  // Animate offsets by updating material.uniforms.u_offset each frame
  let last = performance.now();
  const onTick = () => {
    const now = performance.now();
    const dt = (now - last) / 1000.0;
    last = now;

    if (layerA.material && layerA.material.uniforms) {
      const u = layerA.material.uniforms.u_offset;
      layerA.material.uniforms.u_offset = [u[0] + dt * (opts.speedA ?? 0.01), u[1]];
    }
    if (layerB.material && layerB.material.uniforms) {
      const u = layerB.material.uniforms.u_offset;
      layerB.material.uniforms.u_offset = [u[0] + dt * (opts.speedB ?? -0.004), u[1]];
    }
  };

  const postRenderListener = scene.postRender.addEventListener(onTick);

  return {
    layerSource: usedLayer,
    setVisible(visible) {
      if (layerA && layerA.primitive) layerA.primitive.show = visible;
      if (layerB && layerB.primitive) layerB.primitive.show = visible;
    },
    destroy() {
      try {
        scene.postRender.removeEventListener(postRenderListener);
      } catch (e) {}
      try {
        scene.primitives.remove(layerA.primitive);
        scene.primitives.remove(layerB.primitive);
      } catch (e) {}
    }
  };
}
