/**
 * Background thread for imageryColorMatch.js: rebuilds a close-up satellite tile from the level 11 picture of the same
 * ground (its colour and shading) and the close-up's own fine detail. Fetches and keeps the level 11 pictures itself.
 */
const REF_LEVEL = 11;
const SIZE = 256;
const MAX_BLUR = 48;
const CACHE_TILES = 64;

const strength = (level) => (level <= 14 ? 1 : Math.max(0.35, 1 - (level - 14) * 0.22));

const source = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true });
const under = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true });
const target = new OffscreenCanvas(SIZE, SIZE);
const paint = target.getContext('2d');
const references = new Map();

function blur(px, radius) {
  const out = new Float32Array(SIZE * SIZE * 3);
  const row = new Float32Array(SIZE * SIZE * 3);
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

const reference = (url) => {
  let ref = references.get(url);
  if (!ref) {
    ref = fetch(url)
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(res.status))))
      .then((b) => createImageBitmap(b))
      .catch(() => {
        references.delete(url);
        return null;
      });
    references.set(url, ref);
    if (references.size > CACHE_TILES) {
      const oldest = references.keys().next().value;
      references.get(oldest)?.then((bmp) => bmp?.close());
      references.delete(oldest);
    }
  }
  return ref;
};

self.onmessage = async ({ data }) => {
  const { id, image, x, y, level, refUrl } = data;
  try {
    const ref = await reference(refUrl);
    if (!ref) throw new Error('no reference');
    // Tiles arrive upside down (ready for the graphics card) and go back that way.
    source.setTransform(1, 0, 0, -1, 0, SIZE);
    source.drawImage(image, 0, 0, SIZE, SIZE);
    const fine = source.getImageData(0, 0, SIZE, SIZE);
    const px = fine.data;
    const span = 2 ** (level - REF_LEVEL);
    const side = SIZE / span;
    under.imageSmoothingQuality = 'high';
    under.drawImage(ref, (x % span) * side, (y % span) * side, side, side, 0, 0, SIZE, SIZE);
    const base = under.getImageData(0, 0, SIZE, SIZE).data;
    const soft = blur(px, Math.min(MAX_BLUR, Math.max(2, span)));
    const amount = strength(level);
    for (let p = 0, q = 0; p < px.length; p += 4, q += 3) {
      for (let c = 0; c < 3; c++) {
        const detail = Math.min(1.8, Math.max(0.55, (px[p + c] + 8) / (soft[q + c] + 8)));
        px[p + c] += (base[p + c] * detail - px[p + c]) * amount;
      }
    }
    paint.putImageData(fine, 0, 0);
    const out = await createImageBitmap(target, { imageOrientation: 'flipY' });
    image.close();
    self.postMessage({ id, image: out }, [out]);
  } catch (e) {
    self.postMessage({ id, image }, [image]); // unchanged
  }
};
