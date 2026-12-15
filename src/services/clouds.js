import { buildGibsCloudTileUrl, processCloudMaskTile } from './cloudMaskProcessing.js';

const CLOUDS_LAYER_ID = 'sim-clouds';
const CLOUDS_SOURCE_ID = 'sim-clouds-src';
const PROTOCOL = 'gibscloud';

let protocolRegistered = false;

function buildRealUrl(z, y, x) {
  return buildGibsCloudTileUrl(z, y, x);
}

function processImage(img) {
  return processCloudMaskTile(img);
}

function registerProtocol(maplibregl) {
  if (protocolRegistered) {
    return;
  }
  protocolRegistered = true;

  maplibregl.addProtocol(PROTOCOL, async (params, abortController) => {
    const parts = params.url.replace(`${PROTOCOL}://`, '').split('/');
    const z = Number(parts[0]);
    const y = Number(parts[1]);
    const x = Number(parts[2]);
    const realUrl = buildRealUrl(z, y, x);

    const signal = abortController?.signal ?? new AbortController().signal;
    const response = await fetch(realUrl, { signal });
    if (!response.ok) {
      throw new Error(`GIBS tile error: ${response.status}`);
    }

    const blob = await response.blob();
    const imageBitmap = await createImageBitmap(blob);

    const canvas = processImage(imageBitmap);
    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const buffer = await pngBlob.arrayBuffer();
    return { data: buffer };
  });
}

export function setCloudsEnabled(ctx, enabled) {
  const { state, map } = ctx;
  state.cloudsEnabled = enabled;

  if (ctx.renderer === 'cesium') {
    if (ctx.viewer?._cloudLayers) {
      try {
        ctx.viewer._cloudLayers.setVisible?.(enabled);
      } catch (e) {
        console.warn('Failed to set Cesium cloud visibility:', e);
      }
    } else if (enabled && ctx.viewer?._cloudLoadPromise) {
      ctx.viewer._cloudLoadPromise
        .then((layers) => layers?.setVisible?.(true))
        .catch((e) => console.warn('Failed to enable clouds after load:', e));
    }
    return;
  }
  if (!map) {
    return;
  }

  if (enabled) {
    registerProtocol(ctx.maplibregl);
    if (map.getZoom() < 0.95) {
      map.easeTo({ zoom: 1.05, duration: 350, essential: true });
    }
    addOrRefreshClouds(ctx);
    updateCloudsForZoom(ctx);
  } else {
    removeClouds(ctx);
  }
}

export function startCloudsAnimation(ctx) {
  void ctx;
}

export function stopCloudsAnimation(ctx) {
  void ctx;
}

export function addOrRefreshClouds(ctx) {
  const { map, state } = ctx;
  if (ctx.renderer === 'cesium') return;
  if (!map || !state.cloudsEnabled) {
    return;
  }

  if (!map.getSource(CLOUDS_SOURCE_ID)) {
    map.addSource(CLOUDS_SOURCE_ID, {
      type: 'raster',
      tiles: [`${PROTOCOL}://{z}/{y}/{x}`],
      tileSize: 256,
      maxzoom: 9
    });
  }

  if (!map.getLayer(CLOUDS_LAYER_ID)) {
    map.addLayer(
      {
        id: CLOUDS_LAYER_ID,
        type: 'raster',
        source: CLOUDS_SOURCE_ID,
        paint: {
          'raster-opacity': 0.88,
          'raster-resampling': 'linear',
          'raster-saturation': -0.12,
          'raster-contrast': 0.1
        }
      },
      pickBeforeId(map)
    );
  }

  updateCloudsForZoom(ctx);
}

export function removeClouds(ctx) {
  const { map } = ctx;
  if (ctx.renderer === 'cesium') return;
  if (!map) {
    return;
  }
  if (map.getLayer(CLOUDS_LAYER_ID)) {
    map.removeLayer(CLOUDS_LAYER_ID);
  }
  if (map.getSource(CLOUDS_SOURCE_ID)) {
    map.removeSource(CLOUDS_SOURCE_ID);
  }
}

export function updateCloudsForZoom(ctx) {
  const { map, state } = ctx;
  if (ctx.renderer === 'cesium') return;
  if (!map || !state.cloudsEnabled) {
    return;
  }

  const zoom = map.getZoom();
  const visible = zoom >= 0.8 && zoom <= 2.9;
  const opacity = visible
    ? computeOpacity(zoom) * Number(state.cloudsOpacity ?? 1)
    : 0;

  if (map.getLayer(CLOUDS_LAYER_ID)) {
    map.setLayoutProperty(CLOUDS_LAYER_ID, 'visibility', visible ? 'visible' : 'none');
    map.setPaintProperty(CLOUDS_LAYER_ID, 'raster-opacity', Math.min(1, opacity));
  }
}

function computeOpacity(zoom) {
  if (zoom < 0.8) return 0;
  if (zoom <= 1) return 0.92 * ((zoom - 0.8) / 0.2);
  if (zoom <= 2.4) return 0.92;
  if (zoom <= 2.9) return 0.92 * (1 - (zoom - 2.4) / 0.5);
  return 0;
}

function pickBeforeId(map) {
  const layers = map.getStyle()?.layers ?? [];
  return layers.find((l) => l.type === 'symbol')?.id;
}
