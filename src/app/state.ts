import { VIEW } from '../services/styleBundle.js';

export type AppState = {
  currentView: (typeof VIEW)[keyof typeof VIEW];
  projection: 'globe' | 'flat';
  lighting: 'day' | 'night';
  realtimeLightingEnabled: boolean;
  terrainEnabled: boolean;
  buildingsEnabled: boolean;
  waterMaskEnabled: boolean;
  terrainExaggeration: number;
  labelsVisible: boolean;
  autoSpin: boolean;
  cloudsEnabled: boolean;
  treesEnabled: boolean;
  auroraEnabled: boolean;
  cloudsAnimating: boolean;
  cloudsOpacity: number;
  cloudsTimer: number | null;
  cloudsTime: number | null;
  atmosphereEnabled: boolean;
  interacting: boolean;
  stopSpin: (() => void) | null;
  pendingTerrainUpdateRaf: number | null;
  pendingPitchUpdateRaf: number | null;
  overlayLayerIds: string[];
  inspectableLayerIds: string[];
  supportsCartographyToggle: boolean;
  isFlipping: boolean;
  popup: unknown;
  fov: number;
  lastCameraZoom: number | null;
  height: number | null;
};

export function createAppState(): AppState {
  return {
    currentView: VIEW.SATELLITE,
    projection: 'globe',
    lighting: 'day',
    realtimeLightingEnabled: true,
    terrainEnabled: true,
    buildingsEnabled: true,
    waterMaskEnabled: true,
    terrainExaggeration: 1.15,
    labelsVisible: false,
    autoSpin: false,
    cloudsEnabled: true,
    treesEnabled: true,
    auroraEnabled: true,
    cloudsAnimating: true,
    cloudsOpacity: 0.95,
    cloudsTimer: null,
    cloudsTime: null,
    atmosphereEnabled: true,
    interacting: false,
    stopSpin: null,
    pendingTerrainUpdateRaf: null,
    pendingPitchUpdateRaf: null,
    overlayLayerIds: [],
    inspectableLayerIds: [],
    supportsCartographyToggle: true,
    isFlipping: false,
    popup: null,
    fov: 60,
    lastCameraZoom: null,
    height: null
  };
}
