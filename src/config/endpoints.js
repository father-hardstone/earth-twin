export const OPEN_FREEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const OPEN_FREEMAP_GLYPHS_URL =
  'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

export const CARTO_POSITRON_STYLE_URL =
  'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';
export const CARTO_DARK_MATTER_STYLE_URL =
  'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

export const ESRI_WORLD_IMAGERY_TILES = [
  'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
];

/**
 * NASA GIBS VIIRS true-colour in the native polar stereographic grids (EPSG:3413 Arctic, EPSG:3031
 * Antarctic), 250 m. Covers both poles, which Web Mercator imagery (Esri) cannot show beyond about
 * 85 degrees of latitude.
 */
export const GIBS_POLAR_VIIRS_TILES =
  'https://gibs.earthdata.nasa.gov/wmts/epsg{epsg}/best/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/{date}/250m/{z}/{row}/{col}.jpeg';

/**
 * NASA GIBS AMSR2 daily sea-ice concentration (12 km), polar stereographic. The tile's palette index is
 * the concentration in percent; land and missing data are transparent.
 */
export const GIBS_POLAR_SEA_ICE_TILES =
  'https://gibs.earthdata.nasa.gov/wmts/epsg{epsg}/best/AMSRU2_Sea_Ice_Concentration_12km/default/{date}/1km/{z}/{row}/{col}.png';

export const AWS_TERRARIUM_TILES = [
  'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png'
];

export const OPENSTREETMAP_TILES = [
  'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png'
];

export const ESRI_DARK_TILES =
  'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';

export const CARTO_LABELS_LIGHT = 'https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}.png';
export const CARTO_LABELS_DARK = 'https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}.png';

export const ESRI_REFERENCE_TILES = 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
export const ESRI_TRANSPORTATION_TILES = 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';

/** Google Map Tiles API — Photorealistic 3D Tiles (textured mesh, ~2500+ cities). */
export const GOOGLE_PHOTOREALISTIC_3D_TILES_URL = 'https://tile.googleapis.com/v1/3dtiles/root.json';

/** Public Overpass mirrors for OpenStreetMap building footprints (fallback extrusion). */
export const OVERPASS_API_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];
