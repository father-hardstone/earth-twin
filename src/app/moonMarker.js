import * as Cesium from 'cesium';

const EDGE_MARGIN_PX = 34;
const MIN_RING_RADIUS_PX = 15;
const RING_SCALE = 1.9;

/**
 * A "where is the Moon?" hint for when it is dark or lost in the Sun's glare: a pulsing ring and
 * label on the Moon when it is in view, and an arrow on the screen edge pointing to it when it is
 * not. Pure DOM overlay, positioned from the camera each frame.
 *
 * @param {Cesium.Viewer} viewer
 * @param {HTMLElement} containerEl  the map container (must be positioned)
 * @param {Cesium.Primitive} moonPrimitive  its modelMatrix translation is the Moon's position
 * @param {number} moonRadiusM  rendered (scaled) Moon radius in metres
 */
export function createMoonMarker(viewer, containerEl, moonPrimitive, moonRadiusM) {
  const root = document.createElement('div');
  root.className = 'moon-marker';
  root.setAttribute('aria-hidden', 'true');

  const ring = document.createElement('div');
  ring.className = 'moon-marker__ring';
  const label = document.createElement('span');
  label.className = 'moon-marker__label';
  label.textContent = 'Moon';
  ring.append(label);

  const arrow = document.createElement('div');
  arrow.className = 'moon-marker__arrow';
  const arrowLabel = document.createElement('span');
  arrowLabel.className = 'moon-marker__arrow-label';
  arrowLabel.textContent = 'Moon';
  arrow.append(arrowLabel);

  root.append(ring, arrow);
  containerEl.append(root);

  const scene = viewer.scene;
  const moonPos = new Cesium.Cartesian3();
  const eyePos = new Cesium.Cartesian3();
  let visible = false;

  const place = () => {
    if (!visible) return;

    Cesium.Matrix4.getTranslation(moonPrimitive.modelMatrix, moonPos);
    if (![moonPos.x, moonPos.y, moonPos.z].every(Number.isFinite)) return;

    const cam = scene.camera;
    // Camera/eye space: +x right, +y up, -z forward.
    Cesium.Matrix4.multiplyByPoint(cam.viewMatrix, moonPos, eyePos);

    const W = containerEl.clientWidth;
    const H = containerEl.clientHeight;
    if (W <= 0 || H <= 0) return;

    const frustum = cam.frustum;
    const tanY = Math.tan((frustum.fovy ?? frustum.fov) / 2);
    const aspect = W / H;
    const inFront = eyePos.z < 0;

    let ndcX = 0;
    let ndcY = 0;
    if (inFront) {
      ndcX = eyePos.x / -eyePos.z / (tanY * aspect);
      ndcY = eyePos.y / -eyePos.z / tanY;
    }
    const onScreen = inFront && Math.abs(ndcX) <= 0.94 && Math.abs(ndcY) <= 0.94;

    if (onScreen) {
      const dist = Cesium.Cartesian3.magnitude(eyePos);
      const radiusPx = Math.max(MIN_RING_RADIUS_PX, ((moonRadiusM / dist) / tanY) * (H / 2) * RING_SCALE);
      ring.style.display = 'block';
      arrow.style.display = 'none';
      ring.style.width = ring.style.height = `${radiusPx * 2}px`;
      ring.style.left = `${(ndcX * 0.5 + 0.5) * W}px`;
      ring.style.top = `${(0.5 - ndcY * 0.5) * H}px`;
      return;
    }

    // Off-screen (or behind): point at it from the screen edge, along the direction to the Moon.
    const dx = eyePos.x;
    const dy = eyePos.y;
    const len = Math.hypot(dx, dy);
    const ux = len > 1e-9 ? dx / len : 0;
    const uy = len > 1e-9 ? dy / len : 1;
    const halfW = W / 2 - EDGE_MARGIN_PX;
    const halfH = H / 2 - EDGE_MARGIN_PX;
    // Scale the direction to just touch the inset screen rectangle.
    const t = Math.min(
      Math.abs(ux) > 1e-9 ? halfW / Math.abs(ux) : Infinity,
      Math.abs(uy) > 1e-9 ? halfH / Math.abs(uy) : Infinity
    );
    ring.style.display = 'none';
    arrow.style.display = 'block';
    arrow.style.left = `${W / 2 + ux * t}px`;
    arrow.style.top = `${H / 2 - uy * t}px`;
    // CSS rotation: 0deg points up; screen y is flipped relative to eye-space y.
    arrow.style.setProperty('--moon-arrow-rot', `${Math.atan2(ux, uy)}rad`);
    // Label sits inward of the arrow (screen axes; the label is counter-rotated upright).
    // Offset is further along the inward direction, widened sideways so it clears the tip.
    arrow.style.setProperty('--moon-label-dx', `${-ux * 40}px`);
    arrow.style.setProperty('--moon-label-dy', `${uy * 40}px`);
  };

  const unsub = scene.postRender.addEventListener(place);

  return {
    /** @returns {boolean} the new visibility */
    setVisible(on) {
      visible = !!on;
      root.classList.toggle('is-on', visible);
      if (visible) place();
      return visible;
    },
    toggle() {
      return this.setVisible(!visible);
    },
    isVisible: () => visible,
    destroy() {
      try {
        unsub?.();
      } catch (e) {}
      root.remove();
    }
  };
}
