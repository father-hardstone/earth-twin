/**
 * Duplicate cloud-mask layer: mirrors northern-hemisphere coverage onto the
 * southern hemisphere without modifying the original mask.
 *
 * For each southern pixel at latitude L (< 0), samples the northern mirror
 * at latitude -L. Equator band is feathered so the duplicate blends in smoothly.
 */

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function buildSouthPoleMirrorMask(sourceMask, opts = {}) {
  const equatorFeatherDeg = opts.equatorFeatherDeg ?? 14;
  const w = sourceMask.width;
  const h = sourceMask.height;
  const src = sourceMask.getContext('2d').getImageData(0, 0, w, h).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const out = outCanvas.getContext('2d').createImageData(w, h);
  const od = out.data;

  for (let y = 0; y < h; y++) {
    const lat = 90 - (y / h) * 180;
    if (lat >= 0) continue;

    const mirrorLat = -lat;
    const srcY = Math.min(h - 1, Math.max(0, Math.floor(((90 - mirrorLat) / 180) * h)));
    const southWeight = smoothstep(0, equatorFeatherDeg, -lat);

    for (let x = 0; x < w; x++) {
      const si = (srcY * w + x) * 4;
      const alpha = (src[si + 3] / 255) * southWeight;
      if (alpha < 0.02) continue;

      const oi = (y * w + x) * 4;
      od[oi] = 255;
      od[oi + 1] = 255;
      od[oi + 2] = 255;
      od[oi + 3] = Math.round(alpha * 255);
    }
  }

  outCanvas.getContext('2d').putImageData(out, 0, 0);
  return outCanvas;
}

export function makeCombinedDensitySampler(primaryMask, mirrorMask) {
  const w = primaryMask.width;
  const h = primaryMask.height;
  const primary = primaryMask.getContext('2d').getImageData(0, 0, w, h).data;
  const mirror = mirrorMask.getContext('2d').getImageData(0, 0, w, h).data;

  return (lon, lat) => {
    const x = Math.max(0, Math.min(w - 1, Math.floor(((lon + 180) / 360) * w)));
    const y = Math.max(0, Math.min(h - 1, Math.floor(((90 - lat) / 180) * h)));
    const i = (y * w + x) * 4 + 3;
    return Math.max(primary[i], mirror[i]) / 255;
  };
}
