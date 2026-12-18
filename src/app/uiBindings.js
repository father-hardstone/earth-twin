import { VIEW } from '../services/styleBundle.js';
import { bindControlPanel } from './controlPanel.js';
import { bindToolbar } from './toolbar.js';
import { initTooltips } from './tooltips.js';
import { scheduleSpin, stopSpin } from './spin.js';
import { applyCommonScene, setOverlayVisibility, syncToggleState } from './scene.js';
import { switchView } from './viewSwitch.js';
import { setCloudsEnabled } from '../services/clouds.js';
import { applyLighting } from '../services/night.js';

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
    if (open) panel.refresh();
    else closeAllFlyouts();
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

  // --- Coordinates, search, zoom / pitch / field of view, featured places ---
  const panel = bindControlPanel(ctx);
  const toolbar = bindToolbar(ctx);
  initTooltips();

  // --- Core Toggles ---
  elements.viewDark.addEventListener('sl-change', (event) => {
    if (!ctx.map) return;
    const view = event.target.checked ? VIEW.DARK : VIEW.SATELLITE;
    switchView(ctx, view);
  });

  elements.lightRealtime.addEventListener('sl-change', () => {
    state.realtimeLightingEnabled = elements.lightRealtime.checked;
    applyLighting(ctx);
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
    else stopSpin(ctx);
  });

  // Terrain
  elements.terrainToggle.addEventListener('sl-change', (event) => {
    state.terrainEnabled = event.target.checked;
    ctx.map.emit('cesium-refresh-terrain');
  });

  elements.buildingsToggle.addEventListener('sl-change', (event) => {
    state.buildingsEnabled = event.target.checked;
    ctx.buildingsLayer?.setVisible?.(state.buildingsEnabled);
    ctx.landmarks?.setVisible(state.buildingsEnabled);
    ctx.map?.emit?.('cesium-refresh-terrain');
  });

  elements.treesToggle.addEventListener('sl-change', (event) => {
    state.treesEnabled = event.target.checked;
    ctx.trees?.setVisible(state.treesEnabled);
  });

  elements.auroraToggle.addEventListener('sl-change', (event) => {
    state.auroraEnabled = event.target.checked;
    ctx.aurora?.setVisible(state.auroraEnabled);
  });

  elements.waterToggle.addEventListener('sl-change', (event) => {
    state.waterMaskEnabled = event.target.checked;
    ctx.setOceanEnabled?.(state.waterMaskEnabled);
  });

  // --- Initial Sync ---
  ctx.syncUiToState = () => {
    elements.viewDark.checked = state.currentView === VIEW.DARK;
    elements.lightRealtime.checked = state.realtimeLightingEnabled;
    elements.lightToggle.checked = state.lighting === 'night';
    
    elements.atmosToggle.checked = state.atmosphereEnabled;
    elements.labelsToggle.checked = state.labelsVisible && state.supportsCartographyToggle;
    elements.labelsToggle.disabled = !state.supportsCartographyToggle;
    elements.cloudsToggle.checked = state.cloudsEnabled;
    elements.spinToggle.checked = state.autoSpin;
    
    elements.terrainToggle.checked = state.terrainEnabled;
    elements.buildingsToggle.checked = state.buildingsEnabled;
    elements.treesToggle.checked = state.treesEnabled;
    elements.auroraToggle.checked = state.auroraEnabled;
    elements.waterToggle.checked = state.waterMaskEnabled;
    
    panel.follow();
    toolbar.follow();
  };

  setPanelOpen(false);
}
