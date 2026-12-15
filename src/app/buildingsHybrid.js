import { loadGooglePhotorealisticBuildings, getGoogleMapsApiKey } from './buildingsGoogle.js';
import { createCesiumOsmBuildings } from './buildingsCesium.js';

/**
 * Hybrid 3D buildings:
 * - Google Photorealistic 3D Tiles (textured mesh) where Google's data exists
 * - otherwise Cesium OSM Buildings: every OpenStreetMap building, streamed as 3D tiles, with facades drawn on the
 *   graphics card (buildingsCesium.js)
 */
export async function createHybridBuildings(viewer, ctx) {
  const googleTileset = await loadGooglePhotorealisticBuildings(viewer);
  const hasGoogleTiles = !!googleTileset;

  // Google's photographed cities, where there is a key, replace ours entirely.
  const osm = hasGoogleTiles ? null : await createCesiumOsmBuildings(viewer, { enabled: ctx.state.buildingsEnabled });

  if (hasGoogleTiles) {
    console.info('3D buildings: Google Photorealistic 3D Tiles enabled (OSM footprint fallback active elsewhere).');
  } else {
    console.info(
      '3D buildings: Cesium OSM Buildings active. Add VITE_GOOGLE_MAPS_API_KEY for photographed cities.'
    );
  }

  return {
    googleTileset,
    osm,
    hasGoogleTiles,
    hasGoogleApiKey: !!getGoogleMapsApiKey(),
    setVisible(visible) {
      if (googleTileset) googleTileset.show = visible;
      osm?.setVisible(visible);
    },
    destroy() {
      try {
        if (googleTileset) {
          viewer.scene.primitives.remove(googleTileset);
        }
      } catch (e) {}
      osm?.destroy();
    }
  };
}
