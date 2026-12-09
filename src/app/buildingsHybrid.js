import { loadGooglePhotorealisticBuildings, getGoogleMapsApiKey } from './buildingsGoogle.js';
import { createOverpassBuildingsLayer } from './buildingsOverpass.js';

/**
 * Hybrid 3D buildings:
 * - Google Photorealistic 3D Tiles (textured mesh) where Google's data exists
 * - OpenStreetMap / Overpass extrusions everywhere else as a neutral fallback
 */
export async function createHybridBuildings(viewer, ctx) {
  const googleTileset = await loadGooglePhotorealisticBuildings(viewer);
  const hasGoogleTiles = !!googleTileset;

  const overpass = createOverpassBuildingsLayer(viewer, { hasGoogleTiles });
  const getZoom = () => ctx.map?.getZoom?.() ?? 0;

  const onMoveEnd = () => {
    if (!ctx.state.buildingsEnabled) return;
    overpass.scheduleRefresh(getZoom);
  };

  const unsubMoveEnd = ctx.map?.on?.('moveend', onMoveEnd);
  const unsubZoom = ctx.map?.on?.('zoom', onMoveEnd);

  if (hasGoogleTiles) {
    console.info('3D buildings: Google Photorealistic 3D Tiles enabled (OSM footprint fallback active elsewhere).');
  } else {
    console.info(
      '3D buildings: OpenStreetMap footprint extrusion active. Add VITE_GOOGLE_MAPS_API_KEY for photorealistic cities.'
    );
  }

  return {
    googleTileset,
    overpass,
    hasGoogleTiles,
    hasGoogleApiKey: !!getGoogleMapsApiKey(),
    setVisible(visible) {
      if (googleTileset) googleTileset.show = visible;
      overpass.setVisible(visible);
      if (visible) overpass.scheduleRefresh(getZoom);
    },
    destroy() {
      try {
        unsubMoveEnd?.();
      } catch (e) {}
      try {
        unsubZoom?.();
      } catch (e) {}
      try {
        if (googleTileset) {
          viewer.scene.primitives.remove(googleTileset);
        }
      } catch (e) {}
      overpass.destroy();
    }
  };
}
