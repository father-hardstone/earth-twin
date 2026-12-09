import { VIEW } from '../services/styleBundle.js';
import { findLocationById, flyToLocation } from './locations.js';
import { FEATURED_LOCATIONS } from './constants.js';
import { schedulePitchUpdate, animatePitchTo } from './pitch.js';
import { animateFovTo } from './fov.js';
import { scheduleSpin } from './spin.js';
import { scheduleTerrainUpdate } from './terrain.js';
import { applyCommonScene, setOverlayVisibility, syncProjectionState, syncToggleState, syncViewState } from './scene.js';
import { switchView } from './viewSwitch.js';
import { setCloudsEnabled } from '../services/clouds.js';
import { applyLighting } from '../services/night.js';

function toDMS(decimal, isLat) {
  const absolute = Math.abs(decimal);
  const degrees = Math.floor(absolute);
  const minutesNotTruncated = (absolute - degrees) * 60;
  const minutes = Math.floor(minutesNotTruncated);
  const seconds = Math.floor((minutesNotTruncated - minutes) * 60);

  let direction = '';
  if (isLat) {
    direction = decimal >= 0 ? 'N' : 'S';
  } else {
    direction = decimal >= 0 ? 'E' : 'W';
  }

  return `${degrees}° ${minutes}' ${seconds}" ${direction}`;
}

function stepRangeValue(rangeEl, direction) {
  const min = Number(rangeEl.min);
  const max = Number(rangeEl.max);
  const step = Number(rangeEl.step) || 1;
  const current = Number(rangeEl.value);
  const next = Math.min(max, Math.max(min, current + direction * step));
  rangeEl.value = String(next);
  return next;
}

function bindPanelFlyout(trigger, flyout, { onCloseAll }) {
  const closeBtn = flyout.querySelector('.panel-flyout__close');
  const backdrop = flyout.querySelector('.panel-flyout__backdrop');

  const close = () => {
    flyout.classList.remove('is-open');
    flyout.setAttribute('aria-hidden', 'true');
    trigger.setAttribute('aria-expanded', 'false');
  };

  const open = () => {
    onCloseAll();
    flyout.classList.add('is-open');
    flyout.setAttribute('aria-hidden', 'false');
    trigger.setAttribute('aria-expanded', 'true');
  };

  trigger.addEventListener('click', () => {
    if (flyout.classList.contains('is-open')) close();
    else open();
  });

  closeBtn?.addEventListener('click', close);
  backdrop?.addEventListener('click', close);

  return { close, isOpen: () => flyout.classList.contains('is-open') };
}

export function bindUi(ctx, router) {
  const { elements, state } = ctx;

  // --- Landing Page & Navigation ---
  if (elements.goToMapHeroBtn) {
    elements.goToMapHeroBtn.addEventListener('click', () => {
      router.navigate('/map');
    });
  }

  if (elements.goToMapNavBtn) {
    elements.goToMapNavBtn.addEventListener('click', () => {
      router.navigate('/map');
    });
  }

  elements.backToLandingBtn.addEventListener('click', () => {
    router.navigate('/landing');
  });

  // Handle Landing Page Scroll
  elements.landingPage.addEventListener('scroll', () => {
    const isScrolled = elements.landingPage.scrollTop > 100;
    elements.landingHeader.classList.toggle('scrolled', isScrolled);
  });

  // --- Controls Toggle ---
  const envFlyout = document.getElementById('menu-env-settings');
  const terrainFlyout = document.getElementById('menu-terrain-settings');
  const envTrigger = document.getElementById('btn-env-settings');
  const terrainTrigger = document.getElementById('btn-terrain-settings');

  const closeAllFlyouts = () => {
    envFlyout?.classList.remove('is-open');
    envFlyout?.setAttribute('aria-hidden', 'true');
    envTrigger?.setAttribute('aria-expanded', 'false');
    terrainFlyout?.classList.remove('is-open');
    terrainFlyout?.setAttribute('aria-hidden', 'true');
    terrainTrigger?.setAttribute('aria-expanded', 'false');
  };

  const envMenu = envTrigger && envFlyout
    ? bindPanelFlyout(envTrigger, envFlyout, { onCloseAll: closeAllFlyouts })
    : null;
  const terrainMenu = terrainTrigger && terrainFlyout
    ? bindPanelFlyout(terrainTrigger, terrainFlyout, { onCloseAll: closeAllFlyouts })
    : null;

  const setPanelOpen = (open) => {
    elements.sidePanel.classList.toggle('is-hidden', !open);
    elements.toggleControls.style.display = open ? 'none' : '';
    if (!open) closeAllFlyouts();
  };

  elements.toggleControls.addEventListener('click', () => setPanelOpen(true));
  if (elements.closeControls) {
    elements.closeControls.addEventListener('click', () => setPanelOpen(false));
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (envMenu?.isOpen() || terrainMenu?.isOpen()) {
      closeAllFlyouts();
      event.stopPropagation();
    }
  });

  // --- Navigation Hub & Search ---
  const updateLocationReadout = () => {
    if (!ctx.map) return;
    const center = ctx.map.getCenter();
    if (!center) return;
    
    const lat = center.lat;
    const lng = center.lng;
    
    elements.coordsDms.textContent = `${toDMS(lat, true)}, ${toDMS(lng, false)}`;
    
    // Auto-fill coordinates if user isn't typing
    if (document.activeElement !== elements.inputLat && document.activeElement !== elements.inputLng) {
      elements.inputLat.value = lat.toFixed(4);
      elements.inputLng.value = lng.toFixed(4);
    }
  };

  elements.btnPinLocation.addEventListener('click', () => {
    const lat = parseFloat(elements.inputLat.value);
    const lng = parseFloat(elements.inputLng.value);
    const place = elements.inputPlace.value.trim();

    if (place) {
      // Basic place search among featured locations
      const found = FEATURED_LOCATIONS.find(l => l.title.toLowerCase().includes(place.toLowerCase()));
      if (found) {
        flyToLocation(ctx, found);
        return;
      }
    }

    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      ctx.map.flyTo({
        center: [lng, lat],
        zoom: 12,
        duration: 1.5
      });
    }
  });

  // --- Range Controls & Resets ---
  elements.btnResetZoom.addEventListener('click', () => {
    ctx.map?.flyTo({ zoom: 2, duration: 1.0 });
  });

  elements.btnResetPitch.addEventListener('click', () => {
    animatePitchTo(ctx, 0, 1.0);
  });

  elements.btnResetFov.addEventListener('click', () => {
    animateFovTo(ctx, 70, 1.0);
  });

  const applyZoom = (zoom, duration = 0) => {
    if (!ctx.map) return;
    if (duration > 0) ctx.map.flyTo({ zoom, duration });
    else ctx.map.jumpTo({ zoom });
  };

  elements.btnZoomDec.addEventListener('click', () => {
    const zoom = stepRangeValue(elements.zoomRange, -1);
    applyZoom(zoom, 0.35);
  });

  elements.btnZoomInc.addEventListener('click', () => {
    const zoom = stepRangeValue(elements.zoomRange, 1);
    applyZoom(zoom, 0.35);
  });

  elements.btnPitchDec.addEventListener('click', () => {
    const pitch = stepRangeValue(elements.pitchRange, -1);
    animatePitchTo(ctx, pitch, 0.35);
  });

  elements.btnPitchInc.addEventListener('click', () => {
    const pitch = stepRangeValue(elements.pitchRange, 1);
    animatePitchTo(ctx, pitch, 0.35);
  });

  elements.btnFovDec.addEventListener('click', () => {
    const fov = stepRangeValue(elements.fovRange, -1);
    animateFovTo(ctx, fov, 0.35);
  });

  elements.btnFovInc.addEventListener('click', () => {
    const fov = stepRangeValue(elements.fovRange, 1);
    animateFovTo(ctx, fov, 0.35);
  });

  elements.zoomRange.addEventListener('sl-input', (event) => {
    if (event.target?.dataset?.syncing === '1') return;
    if (!ctx.map) return;
    const zoom = Number(event.target.value);
    ctx.map.jumpTo({ zoom });
  });

  elements.pitchRange.addEventListener('sl-input', (event) => {
    if (!ctx.map) return;
    const pitch = Number(event.target.value);
    schedulePitchUpdate(ctx, pitch);
  });

  elements.fovRange.addEventListener('sl-input', (event) => {
    if (!ctx.map) return;
    const val = Number(event.target.value);
    if (isNaN(val) || val <= 0) return; // Prevent 0 or NaN FOV
    state.fov = val;
    elements.fovValue.textContent = `${state.fov}°`;
    if (ctx.viewer) {
      ctx.viewer.camera.frustum.fov = (state.fov * Math.PI) / 180;
    }
  });

  // --- Core Toggles ---
  elements.viewDark.addEventListener('sl-change', (event) => {
    if (!ctx.map) return;
    const view = event.target.checked ? VIEW.DARK : VIEW.SATELLITE;
    switchView(ctx, view);
  });

  elements.projToggle.addEventListener('sl-change', (event) => {
    if (!ctx.map) return;
    state.projection = event.target.checked ? 'globe' : 'flat';
    schedulePitchUpdate(ctx, 0);
    applyCommonScene(ctx);
    syncProjectionState(ctx);
    syncLightingAvailability();
  });

  elements.lightRealtime.addEventListener('sl-change', () => {
    state.realtimeLightingEnabled = elements.lightRealtime.checked;
    applyLighting(ctx);
    syncLightingAvailability();
  });

  elements.lightToggle.addEventListener('sl-change', (event) => {
    state.lighting = event.target.checked ? 'night' : 'day';
    applyLighting(ctx);
  });

  // Environment
  elements.atmosToggle.addEventListener('sl-change', (event) => {
    state.atmosphereEnabled = event.target.checked;
    applyCommonScene(ctx);
  });

  // Cartography / Labels (borders, streets, names)
  elements.labelsToggle.addEventListener('sl-change', (event) => {
    state.labelsVisible = event.target.checked;
    setOverlayVisibility(ctx, state.labelsVisible);
    syncToggleState(ctx);
  });

  elements.cloudsToggle.addEventListener('sl-change', (event) => {
    setCloudsEnabled(ctx, event.target.checked);
  });

  elements.spinToggle.addEventListener('sl-change', (event) => {
    state.autoSpin = event.target.checked;
    if (state.autoSpin) scheduleSpin(ctx);
    else if (state.spinTimeout) window.clearTimeout(state.spinTimeout);
  });

  // Terrain
  elements.terrainToggle.addEventListener('sl-change', (event) => {
    state.terrainEnabled = event.target.checked;
    ctx.map.emit('cesium-refresh-terrain');
  });

  elements.buildingsToggle.addEventListener('sl-change', (event) => {
    state.buildingsEnabled = event.target.checked;
    ctx.buildingsLayer?.setVisible?.(state.buildingsEnabled);
    ctx.map?.emit?.('cesium-refresh-terrain');
  });

  elements.waterToggle.addEventListener('sl-change', (event) => {
    state.waterMaskEnabled = event.target.checked;
    ctx.map.emit('cesium-refresh-terrain');
  });

  const syncLightingAvailability = () => {
    const isGlobe = state.projection === 'globe';
    elements.dayNightContainer.classList.toggle('disabled', isGlobe);
    elements.lightRealtime.disabled = isGlobe;
    elements.lightToggle.disabled = isGlobe;
  };

  // --- Locations Grid ---
  const renderLocations = () => {
    elements.locations.innerHTML = FEATURED_LOCATIONS.map(loc => `
      <button class="loc-btn" data-location-id="${loc.id}">
        ${loc.title}
      </button>
    `).join('');
  };

  elements.locations.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-location-id]');
    if (!btn) return;
    const loc = findLocationById(btn.dataset.locationId);
    if (loc) flyToLocation(ctx, loc);
  });

  // --- Map Event Sync ---
  const syncRangeControlsFromCamera = () => {
    if (!ctx.map) return;
    updateLocationReadout();

    const zoom = ctx.map.getZoom();
    elements.zoomRange.dataset.syncing = '1';
    elements.zoomRange.value = zoom;
    delete elements.zoomRange.dataset.syncing;
    elements.zoomValue.textContent = zoom.toFixed(1);

    const pitch = ctx.map.getPitch();
    elements.pitchRange.value = pitch;
    elements.pitchValue.textContent = `${Math.round(pitch)}°`;
  };

  if (ctx.map) {
    ctx.map.on('move', syncRangeControlsFromCamera);
    ctx.map.on('zoom', syncRangeControlsFromCamera);
  }

  // --- Initial Sync ---
  ctx.syncUiToState = () => {
    elements.viewDark.checked = state.currentView === VIEW.DARK;
    elements.projToggle.checked = state.projection === 'globe';
    elements.lightRealtime.checked = state.realtimeLightingEnabled;
    elements.lightToggle.checked = state.lighting === 'night';
    
    elements.atmosToggle.checked = state.atmosphereEnabled;
    elements.labelsToggle.checked = state.labelsVisible && state.supportsCartographyToggle;
    elements.labelsToggle.disabled = !state.supportsCartographyToggle;
    elements.cloudsToggle.checked = state.cloudsEnabled;
    elements.spinToggle.checked = state.autoSpin;
    
    elements.terrainToggle.checked = state.terrainEnabled;
    elements.buildingsToggle.checked = state.buildingsEnabled;
    elements.waterToggle.checked = state.waterMaskEnabled;
    
    elements.fovRange.value = state.fov;
    elements.fovValue.textContent = `${state.fov}°`;
    
    syncLightingAvailability();
    renderLocations();
    updateLocationReadout();
  };

  // --- Other Tools ---
  elements.btnCapture.addEventListener('click', () => {
    if (!ctx.map) return;
    
    elements.status.textContent = 'Capturing high-res view...';
    
    const originalScale = ctx.viewer?.resolutionScale || 1.0;
    // Boost to 1.5x for high clarity without crashing the GPU
    if (ctx.viewer) ctx.viewer.resolutionScale = 1.5; 
    
    ctx.map.triggerRepaint();
    ctx.map.once('render', () => {
      const canvas = ctx.map.getCanvas();
      const out = document.createElement('canvas');
      out.width = canvas.width; 
      out.height = canvas.height;
      const g = out.getContext('2d');
      if (g) g.drawImage(canvas, 0, 0);
      
      const dataUrl = out.toDataURL('image/png');
      
      // Restore
      if (ctx.viewer) ctx.viewer.resolutionScale = originalScale;
      
      const link = document.createElement('a');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      link.download = `earth-twin-${timestamp}.png`;
      link.href = dataUrl;
      link.click();
      
      elements.status.textContent = 'Snapshot saved.';
      setTimeout(() => { elements.status.textContent = 'Ready'; }, 2000);
    });
  });

  elements.btnMoonMarker.addEventListener('click', () => {
    const on = ctx.toggleMoonMarker?.() ?? false;
    elements.btnMoonMarker.classList.toggle('is-active', on);
    elements.btnMoonMarker.setAttribute('aria-pressed', String(on));
  });

  elements.btnEarthMoon.addEventListener('click', () => {
    const ok = ctx.showEarthMoon?.();
    elements.status.textContent = ok ? 'Earth with the Moon in view...' : 'Moon not ready yet';
    setTimeout(() => { elements.status.textContent = 'Ready'; }, 2500);
  });

  const runNav = async (fn, notReady) => {
    elements.status.textContent = 'Working...';
    let msg = notReady;
    try {
      msg = (await fn?.()) ?? notReady;
    } catch (e) {
      msg = 'Could not do that from here';
    }
    elements.status.textContent = msg;
    setTimeout(() => { elements.status.textContent = 'Ready'; }, 3500);
  };
  elements.btnLand.addEventListener('click', () => runNav(ctx.landOnSurface, 'Globe not ready yet'));
  elements.btnSunEvent.addEventListener('click', () => runNav(ctx.flyToSunEvent, 'Globe not ready yet'));

  elements.btnMoon.addEventListener('click', () => {
    const ok = ctx.locateMoon?.();
    elements.status.textContent = ok ? 'Flying to the Moon...' : 'Moon not ready yet';
    setTimeout(() => { elements.status.textContent = 'Ready'; }, 2500);
  });

  elements.btnFullscreen.addEventListener('click', () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen();
    else document.exitFullscreen();
  });

  elements.btnResetNorth.addEventListener('click', () => {
    ctx.map?.flyTo({ bearing: 0, pitch: 0, duration: 1.0 });
  });

  elements.btnLockAxis.addEventListener('click', () => {
    // Cinematic mode: keep the camera fully unlocked (no fixed axis).
    state.fixedAxis = false;
    elements.btnLockAxis.classList.remove('is-active');
    try {
      if (ctx.viewer) ctx.viewer.scene.screenSpaceCameraController.constrainedAxis = undefined;
    } catch (e) {}
  });

  elements.btnZoomIn.addEventListener('click', () => {
    const zoom = Math.min(22, ctx.map.getZoom() + 1);
    ctx.map?.flyTo({ zoom, duration: 0.35 });
  });
  elements.btnZoomOut.addEventListener('click', () => {
    const zoom = Math.max(0, ctx.map.getZoom() - 1);
    ctx.map?.flyTo({ zoom, duration: 0.35 });
  });

  renderLocations();
  setPanelOpen(false);
}
