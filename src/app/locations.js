import { FEATURED_LOCATIONS } from './constants.js';
import { removePopup } from './popups.js';

export function addLocationMarker(ctx, location) {
  const { map, maplibregl } = ctx;
  if (!map || !maplibregl || typeof maplibregl.Marker !== 'function') {
    return null;
  }
  const markerElement = document.createElement('button');
  markerElement.type = 'button';
  markerElement.className = 'city-marker';
  markerElement.setAttribute('aria-label', `Fly to ${location.title}`);
  markerElement.innerHTML = '<span></span>';
  markerElement.addEventListener('click', () => flyToLocation(ctx, location));

  const marker = new maplibregl.Marker({
    element: markerElement,
    anchor: 'center'
  })
    .setLngLat(location.center)
    .addTo(map);

  if (Array.isArray(ctx.locationMarkers)) {
    ctx.locationMarkers.push(marker);
  }

  return marker;
}

export function flyToLocation(ctx, location) {
  const { map } = ctx;
  removePopup(ctx);
  map.flyTo({
    center: location.center,
    zoom: location.zoom,
    pitch: location.pitch,
    bearing: location.bearing
  });
}

export function findLocationById(id) {
  return FEATURED_LOCATIONS.find((item) => item.id === id);
}
