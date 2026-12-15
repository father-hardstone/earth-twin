const BRIGHTNESS_THRESHOLD = 34;
const CLOUD_ALPHA_SCALE = 0.85;
const CLOUD_ALPHA_GAMMA = 1.4;
const DILATE_RADIUS = 14;
const FEATHER_RADIUS = 10;
const BLANK_TILE_CUTOFF = 0.03;

export function buildGibsCloudTileUrl(z, y, x, time) {
  const maxZ = 9;
  const zClamped = Math.max(0, Math.min(maxZ, z));
  const dz = z - zClamped;
  const scale = dz > 0 ? 2 ** dz : 1;
  const xScaled = Math.floor(x / scale);
  const yScaled = Math.floor(y / scale);
  const n = 2 ** zClamped;
  const col = ((xScaled % n) + n) % n;
  const row = Math.max(0, Math.min(n - 1, yScaled));
  const t =
    time ||
    (() => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() - 1);
      return d.toISOString().slice(0, 10);
    })();
  return (
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/wmts.cgi?' +
    'SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
    '&LAYER=MODIS_Terra_CorrectedReflectance_TrueColor' +
    '&STYLE=default&TILEMATRIXSET=GoogleMapsCompatible_Level9' +
    `&TILEMATRIX=${zClamped}&TILEROW=${row}&TILECOL=${col}` +
    '&FORMAT=image/jpeg' +
    `&TIME=${t}`
  );
}

function cloudAlphaFromBrightness(brightness) {
  const t = (brightness - BRIGHTNESS_THRESHOLD) / (255 - BRIGHTNESS_THRESHOLD);
  const a = Math.max(0, Math.min(1, t));
  return Math.max(0, Math.min(1, CLOUD_ALPHA_SCALE * (a ** CLOUD_ALPHA_GAMMA)));
}

/**
 * Convert a GIBS true-color tile into a dilated cloud-mask PNG canvas.
 */
export function processCloudMaskTile(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx2d = canvas.getContext('2d');
  ctx2d.drawImage(img, 0, 0);
  const imageData = ctx2d.getImageData(0, 0, w, h);
  const src = imageData.data;

  const mask = new Uint8Array(w * h);
  let realCount = 0;
  for (let j = 0; j < w * h; j++) {
    const i = j * 4;
    const brightness = src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114;
    if (brightness >= BRIGHTNESS_THRESHOLD) {
      mask[j] = 1;
      realCount++;
    }
  }

  if (realCount < w * h * BLANK_TILE_CUTOFF) {
    ctx2d.clearRect(0, 0, w, h);
    return canvas;
  }
  if (realCount === w * h) return canvas;

  const totalR = DILATE_RADIUS + FEATHER_RADIUS;
  const dist = new Float32Array(w * h);
  dist.fill(totalR + 1);
  for (let j = 0; j < w * h; j++) {
    if (mask[j]) dist[j] = 0;
  }
  for (let y = 0; y < h; y++) {
    const off = y * w;
    let d = totalR + 1;
    for (let x = 0; x < w; x++) {
      d = dist[off + x] === 0 ? 0 : d + 1;
      dist[off + x] = Math.min(dist[off + x], d);
    }
    d = totalR + 1;
    for (let x = w - 1; x >= 0; x--) {
      d = dist[off + x] === 0 ? 0 : d + 1;
      dist[off + x] = Math.min(dist[off + x], d);
    }
  }
  for (let x = 0; x < w; x++) {
    let d = totalR + 1;
    for (let y = 0; y < h; y++) {
      d = dist[y * w + x] === 0 ? 0 : d + 1;
      dist[y * w + x] = Math.min(dist[y * w + x], d);
    }
    d = totalR + 1;
    for (let y = h - 1; y >= 0; y--) {
      d = dist[y * w + x] === 0 ? 0 : d + 1;
      dist[y * w + x] = Math.min(dist[y * w + x], d);
    }
  }

  const out = ctx2d.createImageData(w, h);
  const od = out.data;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const j = y * w + x;
      const i = j * 4;

      if (mask[j]) {
        const brightness = src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114;
        const a = cloudAlphaFromBrightness(brightness);
        od[i] = 255;
        od[i + 1] = 255;
        od[i + 2] = 255;
        od[i + 3] = Math.round(a * 255);
        continue;
      }

      const d = dist[j];
      if (d > totalR) {
        od[i] = od[i + 1] = od[i + 2] = od[i + 3] = 0;
        continue;
      }

      const searchR = Math.ceil(d) + 1;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let count = 0;
      const x0 = Math.max(0, x - searchR);
      const x1 = Math.min(w - 1, x + searchR);
      const y0 = Math.max(0, y - searchR);
      const y1 = Math.min(h - 1, y + searchR);
      for (let sy = y0; sy <= y1; sy += 2) {
        for (let sx = x0; sx <= x1; sx += 2) {
          if (mask[sy * w + sx]) {
            const si = (sy * w + sx) * 4;
            sr += src[si];
            sg += src[si + 1];
            sb += src[si + 2];
            count++;
          }
        }
      }

      if (count === 0) {
        od[i] = od[i + 1] = od[i + 2] = od[i + 3] = 0;
        continue;
      }

      sr = Math.round(sr / count);
      sg = Math.round(sg / count);
      sb = Math.round(sb / count);

      let alpha = 1;
      if (d > DILATE_RADIUS) {
        alpha = 1 - (d - DILATE_RADIUS) / FEATHER_RADIUS;
      }

      const brightness = sr * 0.299 + sg * 0.587 + sb * 0.114;
      const a = cloudAlphaFromBrightness(brightness) * Math.max(0, Math.min(1, alpha));
      od[i] = 255;
      od[i + 1] = 255;
      od[i + 2] = 255;
      od[i + 3] = Math.round(a * 255);
    }
  }

  ctx2d.putImageData(out, 0, 0);
  return canvas;
}
