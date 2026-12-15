import { createAppState } from './state';
import { getDomRefs } from './dom';

export type AppContext = {
  state: ReturnType<typeof createAppState>;
  elements: ReturnType<typeof getDomRefs>;
  maplibregl: any;
  map: any;
  viewer?: any;
  renderer?: 'maplibre' | 'cesium';
  setCartographyVisible?: ((visible: boolean) => void) | null;
  locateMoon?: (() => boolean) | null;
  showEarthMoon?: (() => boolean) | null;
  tileCache?: { stats: () => Promise<any>; clear: () => Promise<any> } | null;
  landOnSurface?: (() => Promise<string>) | null;
  flyToSunEvent?: (() => Promise<string>) | null;
  toggleMoonMarker?: (() => boolean) | null;
  steering?: any;
  trees?: { setVisible: (on: boolean) => void; destroy: () => void } | null;
  aurora?: { setVisible: (on: boolean) => void; destroy: () => void } | null;
  flyToAurora?: (() => Promise<string>) | null;
  capture?: (longSide: number, sharpMap?: boolean) => Promise<{ blob: Blob; width: number; height: number }>;
  locationMarkers: any[];
};

/**
 * Shared runtime for the globe UI: DOM, map handles, and mutable app state.
 * Created once in boot(); modules receive this object instead of closed-over globals.
 */
export function createAppContext(): AppContext {
  return {
    state: createAppState(),
    elements: getDomRefs(),
    maplibregl: null,
    map: null,
    viewer: null,
    renderer: undefined,
    setCartographyVisible: null,
    locateMoon: null,
    showEarthMoon: null,
    landOnSurface: null,
    flyToSunEvent: null,
    toggleMoonMarker: null,
    locationMarkers: []
  };
}
