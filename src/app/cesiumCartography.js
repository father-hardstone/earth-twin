import * as Cesium from 'cesium';
import { ESRI_REFERENCE_TILES, ESRI_TRANSPORTATION_TILES } from '../config/endpoints.js';

export function configureCesiumCartography(viewer) {
  const layers = viewer?.imageryLayers;
  if (!layers) return { setVisible: () => {}, destroy: () => {}, update: () => {} };

  let enabled = false;

  // 1) Orbital/continental reference (borders + major places)
  const orbitalProvider = new Cesium.UrlTemplateImageryProvider({
    url: ESRI_REFERENCE_TILES,
    credit: new Cesium.Credit('Tiles © Esri'),
    minimumLevel: 1,
    maximumLevel: 6
  });
  const orbitalLayer = layers.addImageryProvider(orbitalProvider);

  // 2) Country/city labels (denser, but gated by height so it doesn't spam requests)
  const detailedProvider = new Cesium.UrlTemplateImageryProvider({
    url: ESRI_REFERENCE_TILES,
    credit: new Cesium.Credit('Tiles © Esri'),
    // Scale labels up for readability (acts like a "larger font" without changing data).
    // Height gating below ensures we don't fetch these dense tiles too early.
    tileWidth: 128,
    tileHeight: 128,
    minimumLevel: 6,
    maximumLevel: 12
  });
  const detailedLayer = layers.addImageryProvider(detailedProvider);

  // 3) Roads (only at city/street scale)
  const transportProvider = new Cesium.UrlTemplateImageryProvider({
    url: ESRI_TRANSPORTATION_TILES,
    credit: new Cesium.Credit('Tiles © Esri'),
    // Scale up road labels/symbology at close zooms.
    tileWidth: 128,
    tileHeight: 128,
    minimumLevel: 10,
    maximumLevel: 15
  });
  const transportLayer = layers.addImageryProvider(transportProvider);

  // Defaults (off until toggled on)
  orbitalLayer.show = false;
  detailedLayer.show = false;
  transportLayer.show = false;

  // Make borders/labels more prominent.
  orbitalLayer.alpha = 0.95;
  orbitalLayer.brightness = 1.12;
  orbitalLayer.contrast = 1.28;
  orbitalLayer.saturation = 0.95;

  detailedLayer.alpha = 0.95;
  detailedLayer.brightness = 1.1;
  detailedLayer.contrast = 1.25;
  detailedLayer.saturation = 1.0;

  transportLayer.alpha = 0.72;
  transportLayer.brightness = 1.05;
  transportLayer.contrast = 1.22;
  transportLayer.saturation = 0.95;

  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const smoothstep = (edge0, edge1, x) => {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  const getHeightMeters = () => {
    const h = viewer?.camera?.positionCartographic?.height;
    if (Number.isFinite(h)) return h;
    try {
      return Cesium.Cartographic.fromCartesian(viewer.camera.position).height;
    } catch (e) {
      return undefined;
    }
  };

  // Height thresholds (meters). These gate *which layers are active* so we don't
  // request street-level tiles while the user is viewing a whole continent.
  const H_ORBITAL = 2_200_000; // > this: orbital only
  const H_COUNTRY = 900_000; // < this: start fading in detailed labels
  const H_CITY = 220_000; // < this: allow roads layer
  const H_STREET = 90_000; // < this: stronger roads

  const update = () => {
    if (!enabled) {
      orbitalLayer.show = false;
      detailedLayer.show = false;
      transportLayer.show = false;
      return;
    }

    const h = getHeightMeters();
    if (!Number.isFinite(h)) {
      orbitalLayer.show = true;
      detailedLayer.show = false;
      transportLayer.show = false;
      return;
    }

    // Keep borders visible even when zoomed in; fade it down near city/street.
    const showOrbital = true;
    const showDetailed = h < H_ORBITAL;
    const showTransport = h < H_CITY;

    orbitalLayer.show = showOrbital;
    detailedLayer.show = showDetailed;
    transportLayer.show = showTransport;

    // Fade orbital borders down as we zoom in so it doesn't overpower.
    const orbitalT = smoothstep(H_ORBITAL, H_COUNTRY, h); // 1 far -> 0 close
    orbitalLayer.alpha = 0.55 + orbitalT * 0.4;

    // Fade in density smoothly as we zoom.
    const detailT = 1 - smoothstep(H_ORBITAL, H_COUNTRY, h); // 0 far -> 1 close
    detailedLayer.alpha = 0.55 + detailT * 0.45;

    const roadsT = 1 - smoothstep(H_CITY, H_STREET, h); // 0 city -> 1 street
    transportLayer.alpha = 0.38 + roadsT * 0.52;
  };

  const setVisible = (visible) => {
    enabled = !!visible;
    update();
  };

  const destroy = () => {
    try {
      layers.remove(orbitalLayer, true);
      layers.remove(detailedLayer, true);
      layers.remove(transportLayer, true);
    } catch (e) {}
  };

  update();
  return { setVisible, destroy, update };
}
