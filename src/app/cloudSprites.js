// Custom cloud sprite textures, drawn procedurally on canvases.
// These replace Cesium's built-in CumulusCloud rendering, which produces
// ring artifacts at large scales.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Lumpy cumulus puff: overlapping radial gradients form a cauliflower head,
 * with a shaded, flattened base.
 */
export function makePuffTexture(seed, size = 256) {
  const rng = mulberry32(seed);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');

  const blobs = 10 + Math.floor(rng() * 7);
  for (let i = 0; i < blobs; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = rng() * size * 0.2;
    const cx = size * 0.5 + Math.cos(ang) * dist;
    // Bias blobs upward so the head is lumpy and the base stays denser.
    const cy = size * 0.54 + Math.sin(ang) * dist * 0.62 - rng() * size * 0.06;
    const r = size * (0.13 + rng() * 0.17);
    const core = 0.5 + rng() * 0.34;
    const g = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
    g.addColorStop(0, `rgba(255,255,255,${core})`);
    g.addColorStop(0.62, `rgba(251,252,255,${core * 0.45})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }

  // Subtle cool shading on the underside.
  ctx.globalCompositeOperation = 'source-atop';
  const shade = ctx.createLinearGradient(0, size * 0.45, 0, size);
  shade.addColorStop(0, 'rgba(255,255,255,0)');
  shade.addColorStop(1, 'rgba(164,178,198,0.5)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, size, size);

  // Soft-erase the very bottom: cumulus bases are flat-ish.
  ctx.globalCompositeOperation = 'destination-out';
  const cut = ctx.createLinearGradient(0, size * 0.8, 0, size);
  cut.addColorStop(0, 'rgba(0,0,0,0)');
  cut.addColorStop(1, 'rgba(0,0,0,0.85)');
  ctx.fillStyle = cut;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';

  return c;
}

/** Wide, soft stratus slab — low contrast, horizontally stretched. */
export function makeStratusTexture(seed, size = 256) {
  const rng = mulberry32(seed);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');

  const layers = 6 + Math.floor(rng() * 4);
  for (let i = 0; i < layers; i++) {
    const cx = size * (0.25 + rng() * 0.5);
    const cy = size * (0.4 + rng() * 0.22);
    const rx = size * (0.28 + rng() * 0.2);
    const ry = rx * (0.22 + rng() * 0.12);
    const a = 0.22 + rng() * 0.2;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
    g.addColorStop(0, `rgba(255,255,255,${a})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    ctx.translate(-cx, -cy);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();
  }

  const out = document.createElement('canvas');
  out.width = out.height = size;
  const octx = out.getContext('2d');
  octx.filter = 'blur(5px)';
  octx.drawImage(c, 0, 0);
  return out;
}

/** Thin streaky cirrus wisps. */
export function makeWispTexture(seed, size = 256) {
  const rng = mulberry32(seed);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');

  const streaks = 5 + Math.floor(rng() * 5);
  for (let i = 0; i < streaks; i++) {
    const y = size * (0.28 + rng() * 0.44);
    const x0 = size * rng() * 0.25;
    const len = size * (0.5 + rng() * 0.5);
    const h = size * (0.025 + rng() * 0.05);
    ctx.save();
    ctx.translate(x0 + len / 2, y);
    ctx.rotate((rng() - 0.5) * 0.25);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, len / 2);
    g.addColorStop(0, `rgba(255,255,255,${0.2 + rng() * 0.2})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.scale(1, (h * 2) / len);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, len / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const out = document.createElement('canvas');
  out.width = out.height = size;
  const octx = out.getContext('2d');
  octx.filter = 'blur(7px)';
  octx.drawImage(c, 0, 0);
  return out;
}

/** Build the shared texture set once per session. */
export function createCloudTextureSet() {
  return {
    puffs: [makePuffTexture(11), makePuffTexture(23), makePuffTexture(47), makePuffTexture(83)],
    stratus: [makeStratusTexture(31), makeStratusTexture(59)],
    wisps: [makeWispTexture(17), makeWispTexture(71)]
  };
}
