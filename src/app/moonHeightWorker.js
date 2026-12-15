/**
 * Background thread for moonBody.js: unpacks the Moon's height map (two bytes per point in a PNG) into metres, so the
 * main thread does not stall for a second or two on the way to the Moon.
 */
self.onmessage = async ({ data }) => {
  try {
    const { url, width, height } = data;
    const img = await fetch(url).then((r) => r.blob()).then((b) => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }));
    const c = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    c.drawImage(img, 0, 0);
    const px = c.getImageData(0, 0, width, height).data;
    const h = new Float32Array(width * height);
    for (let i = 0; i < h.length; i++) h[i] = (px[i * 4] * 256 + px[i * 4 + 1]) * 0.5 - 10000;
    self.postMessage({ heights: h }, [h.buffer]);
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
