import * as Cesium from 'cesium';
import { GOOGLE_PHOTOREALISTIC_3D_TILES_URL } from '../config/endpoints.js';

export function getGoogleMapsApiKey() {
  const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  return typeof key === 'string' && key.trim().length > 0 ? key.trim() : null;
}

export async function loadGooglePhotorealisticBuildings(viewer) {
  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) return null;

  try {
    const url = `${GOOGLE_PHOTOREALISTIC_3D_TILES_URL}?key=${encodeURIComponent(apiKey)}`;
    const tileset = await Cesium.Cesium3DTileset.fromUrl(url, {
      showCreditsOnScreen: true,
      maximumScreenSpaceError: 8,
      dynamicScreenSpaceError: true,
      dynamicScreenSpaceErrorDensity: 0.0025,
      dynamicScreenSpaceErrorFactor: 4.0,
      dynamicScreenSpaceErrorHeightFalloff: 0.25,
      preferLeaves: true
    });
    tileset.name = 'google-photorealistic-3d';
    viewer.scene.primitives.add(tileset);
    return tileset;
  } catch (error) {
    console.warn('Google Photorealistic 3D Tiles failed to load:', error);
    return null;
  }
}
