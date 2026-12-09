import * as Cesium from 'cesium';

const ION_TOKEN = import.meta.env?.VITE_CESIUM_ION_TOKEN;
if (ION_TOKEN) {
  Cesium.Ion.defaultAccessToken = ION_TOKEN;
}

/**
 * Cesium World Terrain is only available through Cesium ion. Without a token we keep
 * the flat ellipsoid instead of firing requests that are guaranteed to 401.
 */
export async function loadTerrain(viewer, waterMaskEnabled = true) {
  if (!ION_TOKEN) {
    viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
    return;
  }
  try {
    viewer.terrainProvider = await Cesium.CesiumTerrainProvider.fromIonAssetId(1, {
      requestVertexNormals: true,
      requestWaterMask: waterMaskEnabled
    });
  } catch (e) {
    console.warn('Terrain load failed:', e);
  }
}

export function updateTerrainExaggeration(viewer, exaggeration) {
  if (viewer.scene.globe) {
    viewer.scene.globe.terrainExaggeration = exaggeration;
  }
}
