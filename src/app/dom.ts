type SlSwitch = HTMLElement & { checked: boolean; disabled: boolean };
type SlRange = HTMLElement & { value: number | string };
type SlButton = HTMLElement & { loading?: boolean };

function req<T extends Element>(selector: string): T {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Missing required element: ${selector}`);
  return el as T;
}

export type DomRefs = {
  status: HTMLElement;
  zoomValue: HTMLInputElement;
  pitchValue: HTMLInputElement;
  fovValue: HTMLInputElement;
  coordsDms: HTMLElement;
  heightValue: HTMLElement;
  
  inputLat: HTMLInputElement;
  inputLng: HTMLInputElement;
  inputPlace: HTMLInputElement;
  btnPinLocation: HTMLButtonElement;
  btnGoCoords: HTMLButtonElement;
  
  btnResetZoom: HTMLButtonElement;
  btnResetPitch: HTMLButtonElement;
  btnResetFov: HTMLButtonElement;
  btnZoomDec: HTMLButtonElement;
  btnZoomInc: HTMLButtonElement;
  btnPitchDec: HTMLButtonElement;
  btnPitchInc: HTMLButtonElement;
  btnFovDec: HTMLButtonElement;
  btnFovInc: HTMLButtonElement;

  zoomRange: SlRange;
  pitchRange: SlRange;
  fovRange: SlRange;

  cloudsToggle: SlSwitch;
  atmosToggle: SlSwitch;
  labelsToggle: SlSwitch;
  spinToggle: SlSwitch;
  viewDark: SlSwitch;
  lightToggle: SlSwitch;
  lightRealtime: SlSwitch;
  terrainToggle: SlSwitch;
  buildingsToggle: SlSwitch;
  treesToggle: SlSwitch;
  auroraToggle: SlSwitch;
  waterToggle: SlSwitch;

  sidePanel: HTMLElement;
  toggleControls: HTMLButtonElement;
  closeControls: HTMLButtonElement;
  landingPage: HTMLElement;
  landingHeader: HTMLElement;
  goToMapHeroBtn: HTMLButtonElement;
  goToMapNavBtn: HTMLButtonElement;
  backToLandingBtn: HTMLElement;
  btnCapture: HTMLButtonElement;
  btnMoon: HTMLButtonElement;
  btnSunFly: HTMLButtonElement;
  btnEarthHome: HTMLButtonElement;
  btnEarthMoon: HTMLButtonElement;
  btnLand: HTMLButtonElement;
  btnSunEvent: HTMLButtonElement;
  btnAurora: HTMLButtonElement;
  btnMoonMarker: HTMLButtonElement;
  btnZoomIn: HTMLButtonElement;
  btnZoomOut: HTMLButtonElement;
  btnResetNorth: HTMLButtonElement;
  btnFullscreen: HTMLButtonElement;
  compass3d: HTMLElement;
  compass3dModel: HTMLElement;

  locations: HTMLElement;
  fpsMonitor: HTMLElement;
};

export function getDomRefs(): DomRefs {
  return {
    status: req('#status'),
    zoomValue: req('#zoom-value'),
    pitchValue: req('#pitch-value'),
    fovValue: req('#fov-value'),
    coordsDms: req('#coords-dms'),
    heightValue: req('#height-value'),

    inputLat: req('#input-lat'),
    inputLng: req('#input-lng'),
    inputPlace: req('#input-place'),
    btnPinLocation: req('#btn-pin-location'),
    btnGoCoords: req('#btn-go-coords'),

    btnResetZoom: req('#btn-reset-zoom'),
    btnResetPitch: req('#btn-reset-pitch'),
    btnResetFov: req('#btn-reset-fov'),
    btnZoomDec: req('#btn-zoom-dec'),
    btnZoomInc: req('#btn-zoom-inc'),
    btnPitchDec: req('#btn-pitch-dec'),
    btnPitchInc: req('#btn-pitch-inc'),
    btnFovDec: req('#btn-fov-dec'),
    btnFovInc: req('#btn-fov-inc'),

    zoomRange: req('#zoom-range'),
    pitchRange: req('#pitch-range'),
    fovRange: req('#fov-range'),

    cloudsToggle: req('#clouds-toggle'),
    atmosToggle: req('#atmos-toggle'),
    labelsToggle: req('#labels-toggle'),
    spinToggle: req('#spin-toggle'),
    viewDark: req('#view-dark'),
    lightToggle: req('#light-toggle'),
    lightRealtime: req('#light-realtime'),
    terrainToggle: req('#terrain-toggle'),
    buildingsToggle: req('#buildings-toggle'),
    treesToggle: req('#trees-toggle'),
    auroraToggle: req('#aurora-toggle'),
    waterToggle: req('#water-toggle'),

    sidePanel: req('#side-panel'),
    toggleControls: req('#toggle-controls'),
    closeControls: req('#close-controls'),
    landingPage: req('#landing-page'),
    landingHeader: req('#landing-header'),
    goToMapHeroBtn: req('#go-to-map-hero'),
    goToMapNavBtn: req('#go-to-map-nav'),
    backToLandingBtn: req('#back-to-landing'),
    btnCapture: req('#btn-capture'),
    btnMoon: req('#btn-moon'),
    btnSunFly: req('#btn-sun-fly'),
    btnEarthHome: req('#btn-earth-home'),
    btnEarthMoon: req('#btn-earth-moon'),
    btnLand: req('#btn-land'),
    btnSunEvent: req('#btn-sun-event'),
    btnAurora: req('#btn-aurora'),
    btnMoonMarker: req('#btn-moon-marker'),
    btnZoomIn: req('#btn-zoom-in'),
    btnZoomOut: req('#btn-zoom-out'),
    btnResetNorth: req('#btn-reset-north'),
    btnFullscreen: req('#btn-fullscreen'),
    compass3d: req('#compass-3d'),
    compass3dModel: req('#compass-3d-model'),

    locations: req('#locations'),
    fpsMonitor: req('#fps-monitor')
  };
}
