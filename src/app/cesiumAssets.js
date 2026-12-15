import * as Cesium from 'cesium';
import { createTerrariumTerrainProvider } from './terrariumTerrain.js';

const ION_TOKEN = import.meta.env?.VITE_CESIUM_ION_TOKEN;
if (ION_TOKEN) {
  Cesium.Ion.defaultAccessToken = ION_TOKEN;
}

/**
 * Terrain source: Cesium World Terrain when a Cesium ion token is configured (it needs one),
 * otherwise (or if that fails) the free AWS Terrain Tiles, resampled to the globe's geographic tiling
 * (see terrariumTerrain.js). Either way the globe has real relief.
 */
export async function loadTerrain(viewer) {
  if (ION_TOKEN) {
    try {
      viewer.terrainProvider = await Cesium.CesiumTerrainProvider.fromIonAssetId(1, {
        requestVertexNormals: true,
        // The app's own sea needs to know where the water is (its height is not 0 m in this terrain).
        requestWaterMask: true
      });
      viewer.scene.globe.showWaterEffect = false; // Cesium's own water shading is not used: the app has its own sea
      return;
    } catch (e) {
      console.warn('Cesium World Terrain failed, using AWS Terrain Tiles:', e);
    }
  }
  viewer.terrainProvider = createTerrariumTerrainProvider();
}

export function updateTerrainExaggeration(viewer, exaggeration) {
  if (viewer.scene.globe) {
    viewer.scene.globe.terrainExaggeration = exaggeration;
  }
}
