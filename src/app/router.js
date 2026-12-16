export function initRouter(ctx) {
  const { elements } = ctx;

  const routes = {
    '/landing': () => {
      elements.landingPage.classList.remove('fade-out');
    },
    '/map': () => {
      const fromLanding = !elements.landingPage.classList.contains('fade-out');
      elements.landingPage.classList.add('fade-out');
      if (fromLanding && entered) arrive();
    }
  };

  // Coming from the landing page: the camera eases in from a little farther out while the picture dissolves, so the
  // map is arrived at rather than switched to. (Only when it has not been moved yet; a direct /map load has no landing.)
  let entered = false;
  let arrived = false;
  const arrive = () => {
    const viewer = ctx.viewer;
    if (arrived || !viewer) return;
    arrived = true;
    const camera = viewer.camera;
    const target = camera.positionWC.clone();
    const direction = camera.direction.clone();
    const up = camera.up.clone();
    const len = Math.hypot(target.x, target.y, target.z);
    const scale = (len + Math.max(2_000_000, (len - 6_371_000) * 0.35)) / len;
    const Vec = target.constructor; // Cesium's Cartesian3 (this file does not import Cesium)
    const back = Vec.multiplyByScalar(target, scale, new Vec());
    camera.setView({ destination: back, orientation: { direction, up } });
    camera.flyTo({ destination: target, orientation: { direction, up }, duration: 1.8 });
  };

  const handleRoute = () => {
    const path = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
    if (routes[path]) {
      routes[path]();
    } else {
      // Default to landing if path not recognized or "/"
      window.history.replaceState({}, '', `/landing${window.location.search}${window.location.hash}`);
      routes['/landing']();
    }
  };

  window.addEventListener('popstate', handleRoute);

  // Initial routing
  handleRoute();
  entered = true;

  return {
    navigate: (path) => {
      window.history.pushState({}, '', path);
      handleRoute();
    }
  };
}
