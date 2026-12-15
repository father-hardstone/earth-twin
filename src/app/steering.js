/**
 * What stays steady while you move the view. Shared by the mouse (cesiumInteraction.js), the keyboard
 * (cesiumSurfaceControls.js) and the View mode menu (toolbar.js).
 *
 *   auto   far away the globe rolls freely; closer in, the horizon stays level and your heading holds
 *   north  north is always up; the globe only turns around its poles
 *   free   the globe rolls freely at every distance
 *
 * Hold tilt works with any of them: the angle you look down at stays put, whatever you drag.
 */
export const VIEW_MODES = ['auto', 'north', 'free'];
const STORE = 'earth-twin-steering';

export function createSteering() {
  const listeners = new Set();
  const steering = {
    mode: 'auto',
    holdTilt: false,
    set(change) {
      Object.assign(steering, change);
      try {
        localStorage.setItem(STORE, JSON.stringify({ mode: steering.mode, holdTilt: steering.holdTilt }));
      } catch (e) {}
      listeners.forEach((fn) => fn(steering));
    },
    onChange(fn) {
      listeners.add(fn);
      fn(steering);
    }
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE));
    if (VIEW_MODES.includes(saved?.mode)) steering.mode = saved.mode;
    steering.holdTilt = saved?.holdTilt === true;
  } catch (e) {}
  return steering;
}
