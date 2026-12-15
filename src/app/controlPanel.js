import { FEATURED_LOCATIONS } from './constants.js';
import { MAX_ZOOM, MIN_ZOOM } from './cesiumUtils.js';
import { findLocationById, flyToLocation } from './locations.js';

/**
 * The camera part of the side panel: where you are looking, zoom / pitch / field of view, and going somewhere.
 * Every value can be dragged, stepped or typed, and follows the camera while it moves by any other means.
 */

const DEFAULTS = { zoom: 2, pitch: 0, fov: 60 };
const REFRESH_MS = 80;

function toDMS(decimal, positive, negative) {
  const total = Math.round(Math.abs(decimal) * 3600);
  const pad = (n) => String(n).padStart(2, '0');
  return `${Math.floor(total / 3600)}° ${pad(Math.floor(total / 60) % 60)}' ${pad(total % 60)}" ${decimal >= 0 ? positive : negative}`;
}

export function formatKm(meters) {
  if (!Number.isFinite(meters)) return '–';
  const km = meters / 1000;
  const digits = km >= 100 ? 0 : km >= 10 ? 1 : km >= 1 ? 2 : 3;
  return `${km.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} km`;
}

/** Reads what someone typed: "4.49", "4,49", "45°". NaN when it is not a number. */
function parseTyped(text) {
  const t = String(text).trim().replace(/[°\s]/g, '').replace(',', '.');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
}

/** Slider + minus/plus + typed value + reset, all for one number. */
function bindValueControl({ range, input, dec, inc, reset, min, max, step, get, set, format, initial, onInvalid }) {
  let dragging = false;
  let typed = null; // keep showing exactly what was typed until the value moves on
  const limit = (v) => Math.min(max, Math.max(min, v));
  const tidy = (v) => Number(v.toFixed(6));

  const show = (value) => {
    if (!dragging) range.value = value;
    if (document.activeElement === input) return;
    if (typed && performance.now() > typed.arriveBy && Math.abs(typed.value - value) > 0.0015) typed = null;
    input.value = typed ? typed.text : format(value);
  };

  const apply = (value, seconds) => set(limit(value), seconds);

  range.addEventListener('pointerdown', () => { dragging = true; });
  window.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('pointercancel', () => { dragging = false; });
  range.addEventListener('sl-input', () => {
    const value = Number(range.value);
    if (!Number.isFinite(value)) return;
    typed = null;
    apply(value, 0);
    input.value = format(value);
  });

  const nudge = (direction) => {
    typed = null;
    apply(tidy(get() + direction * step), 0.25);
  };
  dec.addEventListener('click', () => nudge(-1));
  inc.addEventListener('click', () => nudge(1));
  reset.addEventListener('click', () => {
    typed = null;
    apply(initial, 0.8);
  });

  let before = '';
  const commit = () => {
    if (input.value === before) return;
    const value = parseTyped(input.value);
    if (!Number.isFinite(value)) {
      onInvalid(min, max);
      input.value = before;
      return;
    }
    const target = limit(value);
    typed = { value: target, text: format(target, input.value), arriveBy: performance.now() + 900 };
    input.value = typed.text;
    before = input.value;
    apply(target, 0.6);
  };
  input.addEventListener('focus', () => {
    before = input.value;
    input.select();
  });
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      commit();
      input.select();
    } else if (event.key === 'Escape') {
      input.value = before;
      input.blur();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const from = parseTyped(input.value);
      const value = limit(tidy((Number.isFinite(from) ? from : get()) + (event.key === 'ArrowUp' ? 1 : -1) * step * 0.1));
      input.value = before = format(value, String(value));
      typed = { value, text: input.value, arriveBy: 0 };
      apply(value, 0);
    }
  });

  return { show };
}

export function bindControlPanel(ctx) {
  const { elements, state } = ctx;
  const say = (text, ms = 3500) => {
    elements.status.textContent = text;
    window.clearTimeout(say.timer);
    say.timer = window.setTimeout(() => { elements.status.textContent = 'Ready'; }, ms);
  };
  const onInvalid = (min, max) => say(`Type a number from ${min} to ${max}`);

  const moveTo = (opts, seconds) => {
    if (!ctx.map) return;
    if (seconds > 0) ctx.map.flyTo({ ...opts, duration: seconds });
    else ctx.map.jumpTo(opts);
  };

  const zoom = bindValueControl({
    range: elements.zoomRange, input: elements.zoomValue,
    dec: elements.btnZoomDec, inc: elements.btnZoomInc, reset: elements.btnResetZoom,
    min: MIN_ZOOM, max: MAX_ZOOM, step: 0.1, initial: DEFAULTS.zoom, onInvalid,
    get: () => ctx.map?.getZoom() ?? DEFAULTS.zoom,
    set: (value, seconds) => moveTo({ zoom: value }, seconds),
    // Two decimals, or as many (up to 4) as were typed.
    format: (v, text = '') => v.toFixed(Math.min(4, Math.max(2, text.replace(',', '.').split('.')[1]?.trim().length ?? 0)))
  });

  const pitch = bindValueControl({
    range: elements.pitchRange, input: elements.pitchValue,
    dec: elements.btnPitchDec, inc: elements.btnPitchInc, reset: elements.btnResetPitch,
    min: 0, max: 89, step: 1, initial: DEFAULTS.pitch, onInvalid,
    get: () => ctx.map?.getPitch() ?? 0,
    set: (value, seconds) => moveTo({ pitch: value }, seconds),
    format: (v) => `${Number(v.toFixed(1))}°`
  });

  let fovRaf = 0;
  const setFov = (value) => {
    state.fov = value;
    if (ctx.viewer) ctx.viewer.camera.frustum.fov = (value * Math.PI) / 180;
  };
  const fov = bindValueControl({
    range: elements.fovRange, input: elements.fovValue,
    dec: elements.btnFovDec, inc: elements.btnFovInc, reset: elements.btnResetFov,
    min: 30, max: 120, step: 1, initial: DEFAULTS.fov, onInvalid,
    get: () => state.fov,
    set: (value, seconds) => {
      cancelAnimationFrame(fovRaf);
      if (!(seconds > 0)) return setFov(value);
      const from = state.fov;
      const start = performance.now();
      const tick = () => {
        const t = Math.min(1, (performance.now() - start) / (seconds * 1000));
        setFov(from + (value - from) * t * (2 - t));
        if (t < 1) fovRaf = requestAnimationFrame(tick);
      };
      tick();
    },
    format: (v) => `${Number(v.toFixed(1))}°`
  });

  // ---- follow the camera ----
  const coordInputs = [elements.inputLat, elements.inputLng];
  let coordsEdited = false;
  const refresh = () => {
    if (!ctx.map) return;
    const { lat, lng } = ctx.map.getCenter();
    const body = ctx.map.getBody?.() ?? 'earth';
    const on = body === 'moon' ? 'On the Moon: ' : body === 'sun' ? 'On the Sun: ' : '';
    elements.coordsDms.textContent = `${on}${toDMS(lat, 'N', 'S')}, ${toDMS(lng, 'E', 'W')}`;
    if (!coordsEdited && !coordInputs.includes(document.activeElement)) {
      elements.inputLat.value = lat.toFixed(4);
      elements.inputLng.value = lng.toFixed(4);
    }
    zoom.show(ctx.map.getZoom());
    pitch.show(ctx.map.getPitch());
    fov.show(state.fov);
    elements.heightValue.textContent = formatKm(ctx.map.getHeightAboveGround());
  };
  let last = 0;
  const isOpen = () => !elements.sidePanel.classList.contains('is-hidden');
  /** Called once the map exists. */
  const follow = () => {
    ctx.map.on('render', () => {
      const now = performance.now();
      if (!isOpen() || now - last < REFRESH_MS) return;
      last = now;
      refresh();
    });
    refresh();
  };

  // ---- go somewhere ----
  const goTo = (lat, lng, zoomLevel) => {
    coordsEdited = false;
    const current = ctx.map.getZoom();
    ctx.map.flyTo({ center: [lng, lat], zoom: zoomLevel ?? (current > 6 ? current : 10) });
  };
  const goToCoords = () => {
    const lat = parseTyped(elements.inputLat.value);
    const lng = parseTyped(elements.inputLng.value);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) {
      say('Latitude goes from -90 to 90, longitude from -180 to 180');
      return;
    }
    goTo(lat, lng);
    say('On the way...');
  };
  const goToPlace = async () => {
    const name = elements.inputPlace.value.trim();
    if (!name) return;
    if ((ctx.map.getBody?.() ?? 'earth') !== 'earth') return say('Places are on the Earth: use "Back to the Earth" first');
    const featured = FEATURED_LOCATIONS.find((l) => l.title.toLowerCase() === name.toLowerCase());
    if (featured) return flyToLocation(ctx, featured);
    say('Searching...', 15000);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(name)}`
      );
      if (!res.ok) throw new Error(String(res.status));
      const [hit] = await res.json();
      if (!hit) return say(`No place found for "${name}"`);
      // Come close enough for the place to fill the view: its size on the ground sets the distance.
      const [south, north, west, east] = hit.boundingbox.map(Number);
      const km = Math.max((north - south) * 111, (east - west) * 111 * Math.cos((Number(hit.lat) * Math.PI) / 180), 0.8);
      goTo(Number(hit.lat), Number(hit.lon), Math.min(16, Math.max(1.5, Math.log2(20000 / (km * 1.3)))));
      say(`Flying to ${hit.display_name.split(',').slice(0, 2).join(',')} (search: OpenStreetMap)`, 6000);
    } catch (e) {
      say('Place search is not reachable right now');
    }
  };
  coordInputs.forEach((input) => {
    input.addEventListener('input', () => { coordsEdited = true; });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') goToCoords();
      if (e.key === 'Escape') {
        coordsEdited = false;
        input.blur();
      }
    });
  });
  elements.inputPlace.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') goToPlace();
  });
  elements.btnGoCoords.addEventListener('click', goToCoords);
  elements.btnPinLocation.addEventListener('click', goToPlace);

  elements.locations.innerHTML = FEATURED_LOCATIONS.map(
    (loc) => `<button class="loc-btn" type="button" data-location-id="${loc.id}" title="${loc.note}">${loc.title}</button>`
  ).join('');
  elements.locations.addEventListener('click', (event) => {
    const loc = findLocationById(event.target.closest('[data-location-id]')?.dataset.locationId);
    if (loc) flyToLocation(ctx, loc);
  });

  // Typing in the panel must not drive the camera (W/A/S/D) or trigger shortcuts.
  elements.sidePanel.querySelectorAll('input').forEach((input) => {
    input.addEventListener('keydown', (e) => e.stopPropagation());
  });

  return { follow, refresh };
}
