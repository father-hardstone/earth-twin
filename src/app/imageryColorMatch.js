/**
 * Makes close-up satellite tiles agree with the wider ones.
 *
 * Esri's World Imagery is two different sets of photos: up to level 11 one consistent mosaic, from level 12 on other
 * pictures, often from another season and with the Sun elsewhere. A tilted view shows both at once, as patches and
 * strips. So each close-up tile is rebuilt from the level 11 picture of the same ground (colour and shading, which has
 * no joins of its own) with only the fine detail taken from the close-up photo: level 11 x (photo / blurred photo).
 */
const REF_LEVEL = 11;
const SIZE = 256;
const MAX_BLUR = 48; // pixels; detail finer than this comes from the close-up photo
const CACHE_TILES = 64; // reference tiles kept decoded (256 KB each)

// How much of the result is rebuilt this way. Eased off at street scale, where the close photos are the better ones.
const strength = (level) => (level <= 14 ? 1 : Math.max(0.35, 1 - (level - 14) * 0.22));

const canvas = () => {
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(SIZE, SIZE) : document.createElement('canvas');
  c.width = c.height = SIZE;
  return c;
};

/** Mean of each pixel's neighbourhood (side 2 * radius + 1, clipped at the tile's edges), one channel at a time. */
function blur(px, radius) {
  const out = new Float32Array(SIZE * SIZE * 3);
  const row = new Float32Array(SIZE * SIZE * 3);
  // Along rows (source is RGBA), then down columns (RGB).
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < SIZE; y++) {
      let sum = 0;
      let n = 0;
      for (let x = 0; x < radius; x++, n++) sum += px[(y * SIZE + x) * 4 + c];
      for (let x = 0; x < SIZE; x++) {
        if (x + radius < SIZE) { sum += px[(y * SIZE + x + radius) * 4 + c]; n++; }
        if (x - radius - 1 >= 0) { sum -= px[(y * SIZE + x - radius - 1) * 4 + c]; n--; }
        row[(y * SIZE + x) * 3 + c] = sum / n;
      }
    }
    for (let x = 0; x < SIZE; x++) {
      let sum = 0;
      let n = 0;
      for (let y = 0; y < radius; y++, n++) sum += row[(y * SIZE + x) * 3 + c];
      for (let y = 0; y < SIZE; y++) {
        if (y + radius < SIZE) { sum += row[((y + radius) * SIZE + x) * 3 + c]; n++; }
        if (y - radius - 1 >= 0) { sum -= row[((y - radius - 1) * SIZE + x) * 3 + c]; n--; }
        out[(y * SIZE + x) * 3 + c] = sum / n;
      }
    }
  }
  return out;
}

/**
 * @param {Cesium.UrlTemplateImageryProvider} provider  changed in place and returned
 * @param {string} template  tile address with {z}, {x}, {y}
 * @param {{ shouldDiscardImage(image: any): boolean, isReady(): boolean }} [noData]  recognises "no picture" tiles
 */
export function matchImageryColour(provider, template, noData) {
  const source = canvas().getContext('2d', { willReadFrequently: true });
  const target = canvas();
  const paint = target.getContext('2d', { willReadFrequently: true });
  const references = new Map(); // "x/y" -> Promise of the picture (or null); insertion order = age
  const under = canvas().getContext('2d', { willReadFrequently: true });

  const pixels = (image, flipped) => {
    source.setTransform(1, 0, 0, flipped ? -1 : 1, 0, flipped ? SIZE : 0);
    source.drawImage(image, 0, 0, SIZE, SIZE);
    return source.getImageData(0, 0, SIZE, SIZE);
  };

  const reference = (x, y) => {
    const key = `${x}/${y}`;
    let ref = references.get(key);
    if (!ref) {
      const url = template.replace('{z}', REF_LEVEL).replace('{x}', x).replace('{y}', y);
      ref = fetch(url, { signal: AbortSignal.timeout(20000) })
        .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(res.status))))
        .then(createImageBitmap)
        .catch(() => {
          references.delete(key); // try again next time
          return null;
        });
      references.set(key, ref);
      if (references.size > CACHE_TILES) references.delete(references.keys().next().value); // left to the collector
    }
    return ref;
  };

  const recolour = (image, ref, x, y, level) => {
    // Cesium hands bitmaps over upside down (ready for the graphics card), and expects them back that way.
    const flipped = typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap;
    const fine = pixels(image, flipped);
    const data = fine.data;
    const span = 2 ** (level - REF_LEVEL);
    const side = SIZE / span;
    // The same ground in the level 11 picture, enlarged to this tile's size.
    under.imageSmoothingQuality = 'high';
    under.drawImage(ref, (x % span) * side, (y % span) * side, side, side, 0, 0, SIZE, SIZE);
    const base = under.getImageData(0, 0, SIZE, SIZE).data;
    const soft = blur(data, Math.min(MAX_BLUR, Math.max(2, span)));

    const amount = strength(level);
    for (let p = 0, q = 0; p < data.length; p += 4, q += 3) {
      for (let c = 0; c < 3; c++) {
        const detail = Math.min(1.8, Math.max(0.55, (data[p + c] + 8) / (soft[q + c] + 8)));
        data[p + c] += (base[p + c] * detail - data[p + c]) * amount;
      }
    }
    paint.putImageData(fine, 0, 0);
    return flipped ? createImageBitmap(target, { imageOrientation: 'flipY' }) : copy();
  };

  const copy = () => {
    const c = canvas();
    c.getContext('2d').drawImage(target, 0, 0);
    return c;
  };

  // The pixel work runs on a background thread for the usual case (tiles that arrive as bitmaps): done here it cost
  // the main thread a few milliseconds a tile, and close to the ground dozens of tiles arrive at once.
  let worker = null;
  try {
    worker = new Worker(new URL('./imageryColorWorker.js', import.meta.url), { type: 'module' });
  } catch {}
  const waiting = new Map();
  let nextId = 0;
  if (worker) {
    worker.onmessage = ({ data }) => {
      noData?.remember?.(data.image, false);
      waiting.get(data.id)?.(data.image);
      waiting.delete(data.id);
    };
  }
  const recolourElsewhere = (image, x, y, level) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      const span = 2 ** (level - REF_LEVEL);
      const refUrl = template.replace('{z}', REF_LEVEL).replace('{x}', Math.floor(x / span)).replace('{y}', Math.floor(y / span));
      worker.postMessage({ id, image, x, y, level, refUrl }, [image]);
    });

  const request = provider.requestImage.bind(provider);
  provider.requestImage = (x, y, level, cesiumRequest) => {
    const fine = request(x, y, level, cesiumRequest);
    if (!fine || level <= REF_LEVEL) return fine; // not asked for yet (too busy), or part of the reference mosaic
    if (worker) {
      return Promise.resolve(fine).then((image) => {
        // "No picture here" tiles must stay as they are, so that they are still recognised and dropped.
        if (!image || !(image instanceof ImageBitmap) || (noData?.isReady() && noData.shouldDiscardImage(image))) return image;
        return recolourElsewhere(image, x, y, level);
      });
    }
    const span = 2 ** (level - REF_LEVEL);
    return Promise.all([fine, reference(Math.floor(x / span), Math.floor(y / span))]).then(([image, ref]) => {
      // "No picture here" tiles must stay as they are, so that they are still recognised and dropped.
      if (!image || !ref || (noData?.isReady() && noData.shouldDiscardImage(image))) return image;
      try {
        return recolour(image, ref, x, y, level);
      } catch (e) {
        return image;
      }
    });
  };
  return provider;
}
