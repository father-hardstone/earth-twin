import * as Cesium from 'cesium';

/**
 * Landmark models, built from a handful of solids (cylinders, boxes, ellipsoids), in metres.
 * Every model is drawn standing on the origin, facing +y (north), z up; the layer turns it and sets it on the ground.
 * A part is { shape, ...size, colour, matrix } and becomes one instance of a primitive (landmarks.js).
 */
const UNIT_Z = Cesium.Cartesian3.UNIT_Z;
const ONE = new Cesium.Cartesian3(1, 1, 1);
const v = (x, y, z) => new Cesium.Cartesian3(x, y, z);
const css = (c) => Cesium.Color.fromCssColorString(c);
const at = (translation, quaternion = Cesium.Quaternion.IDENTITY) =>
  Cesium.Matrix4.fromTranslationQuaternionRotationScale(translation, quaternion, ONE);
const spin = (angle) => Cesium.Quaternion.fromAxisAngle(UNIT_Z, angle);

/** A cylinder standing on its axis (z), tapering from radius rb at the bottom to rt at the top, centred on `c`. */
const cyl = (c, length, rb, rt, colour, { slices = 20, turn = 0 } = {}) => ({
  shape: 'cylinder', length, rb, rt, slices, colour: css(colour), matrix: at(v(...c), spin(turn))
});
/** A four-sided one (a pyramid or obelisk) with its flat faces towards north, east, south and west. */
const square = (c, length, rb, rt, colour) => cyl(c, length, rb, rt, colour, { slices: 4, turn: Math.PI / 4 });
const box = (c, dims, colour, turn = 0) => ({
  shape: 'box', dims: v(...dims), colour: css(colour), matrix: at(v(...c), spin(turn))
});
const ball = (c, radii, colour) => ({ shape: 'ellipsoid', radii: v(...radii), colour: css(colour), matrix: at(v(...c)) });
/** A cylinder running from point a to point b. */
function between(a, b, rb, rt, colour, slices = 12) {
  const A = v(...a);
  const B = v(...b);
  const d = Cesium.Cartesian3.subtract(B, A, new Cesium.Cartesian3());
  const length = Cesium.Cartesian3.magnitude(d);
  Cesium.Cartesian3.normalize(d, d);
  let q;
  if (d.z > 0.999999) q = Cesium.Quaternion.IDENTITY;
  else if (d.z < -0.999999) q = Cesium.Quaternion.fromAxisAngle(Cesium.Cartesian3.UNIT_X, Math.PI);
  else {
    const axis = Cesium.Cartesian3.normalize(Cesium.Cartesian3.cross(UNIT_Z, d, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    q = Cesium.Quaternion.fromAxisAngle(axis, Math.acos(d.z));
  }
  const mid = Cesium.Cartesian3.midpoint(A, B, new Cesium.Cartesian3());
  return { shape: 'cylinder', length, rb, rt, slices, colour: css(colour), matrix: at(mid, q) };
}
/** A box tipped about the east axis (like a tablet held leaning back). */
const tipped = (c, dims, colour, angle) => ({
  shape: 'box', dims: v(...dims), colour: css(colour),
  matrix: at(v(...c), Cesium.Quaternion.fromAxisAngle(Cesium.Cartesian3.UNIT_X, angle))
});

// ------------------------------------------------------------------------------------------ the heroes

/** The Statue of Liberty: 46 m from heel to torch. Her pedestal is already there (the buildings layer). */
function libertyStatue() {
  const patina = '#6aa595';
  const dark = '#5a8f82';
  const gold = '#e9c34e';
  const p = [];
  p.push(cyl([0, 0, 0.6], 1.2, 6.4, 6.2, dark)); // the base of her robe
  p.push(cyl([0, 0, 12.8], 24.6, 5.9, 3.3, patina)); // robe
  p.push(cyl([0, 0, 27.4], 6, 3.4, 2.9, patina)); // chest and shoulders
  p.push(cyl([0, 0, 30.4], 1.8, 1, 0.9, patina)); // neck
  p.push(ball([0, 0, 32.4], [2, 2.1, 2.5], patina)); // head
  p.push(cyl([0, 0, 34], 0.8, 2.3, 2.3, dark)); // crown band
  for (let k = 0; k < 7; k++) {
    const f = (-75 + 25 * k) * (Math.PI / 180); // rays fan out over the front and sides
    const at3 = (r, z) => [r * Math.sin(f), r * Math.cos(f) * 0.9, z];
    p.push(between(at3(1.5, 34.2), at3(3.9, 36.6), 0.28, 0.07, patina, 6));
  }
  // right arm, straight up with the torch
  p.push(between([3.2, 0.3, 28.6], [5, 0.6, 41.6], 1.25, 0.95, patina));
  p.push(cyl([5, 0.6, 43.2], 1.6, 0.7, 1.5, gold)); // the torch's cup
  p.push(ball([5, 0.6, 45], [0.95, 0.95, 1.5], gold)); // the flame
  // left arm, bent, holding the tablet
  p.push(between([-3.1, 0.4, 28.2], [-4.3, 1.5, 24.4], 1.05, 0.95, patina));
  p.push(between([-4.3, 1.5, 24.4], [-3.4, 2.7, 25.8], 0.95, 0.85, patina));
  p.push(tipped([-4.1, 2.6, 26.4], [3.3, 0.9, 4.5], dark, -0.26));
  return p;
}

/** The Eiffel Tower: 324 m, four legs that lean together, three platforms, the spire. */
function eiffelTower() {
  const iron = '#7b6a58';
  const p = [];
  const corner = (s, x, z) => [s[0] * x, s[1] * x, z];
  for (const s of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    p.push(between(corner(s, 64, 0), corner(s, 33, 57), 4.6, 3.3, iron, 8)); // the splayed legs
    p.push(between(corner(s, 33, 57), corner(s, 19, 115), 3.3, 2.4, iron, 8));
    p.push(between(corner(s, 19, 115), corner(s, 6.5, 276), 2.4, 1.2, iron, 8)); // the long taper
  }
  p.push(box([0, 0, 57], [68, 68, 5], iron)); // first platform
  p.push(box([0, 0, 115], [42, 42, 4], iron)); // second
  p.push(box([0, 0, 276], [17, 17, 4], iron)); // third, the top one
  p.push(square([0, 0, 289], 22, 8.5, 1.6, iron)); // the cap above it
  p.push(cyl([0, 0, 312], 24, 0.7, 0.35, iron, { slices: 8 })); // the spire
  return p;
}

/** The three great pyramids of Giza, a pyramid each (base, height); this one is centred on the first. */
function pyramid(baseM, heightM) {
  const sand = '#d6bf8a';
  const r = (baseM / 2) * Math.SQRT2; // distance from the middle to a corner
  return [square([0, 0, heightM / 2], heightM, r, 0, sand)];
}

/** Christ the Redeemer: 30 m of statue on an 8 m pedestal, arms stretched 28 m across. */
function christRedeemer() {
  const stone = '#e8e6de';
  const p = [];
  p.push(box([0, 0, 4], [7.5, 7.5, 8], '#cfcac0')); // pedestal
  p.push(cyl([0, 0, 17.4], 18.8, 2.7, 1.2, stone, { slices: 16 })); // the robe
  p.push(between([-14, 0, 24.6], [14, 0, 24.6], 0.8, 0.8, stone, 10)); // arms
  p.push(between([-14, 0, 24.6], [-14.6, 0, 22.6], 0.8, 0.6, stone, 10)); // hands
  p.push(between([14, 0, 24.6], [14.6, 0, 22.6], 0.8, 0.6, stone, 10));
  p.push(ball([0, 0, 25.4], [2.6, 1.4, 1.8], stone)); // shoulders
  p.push(ball([0, 0, 29, ], [1.4, 1.5, 1.9], stone)); // head
  return p;
}

// ------------------------------------------------------------------------------------- the generic types

/** A radio, observation or bell tower: a tapering shaft, a pod near the top for the observation kind, a spire. */
export function tower(h) {
  const concrete = '#bdb8ae';
  const r = Math.max(1.6, h * 0.035);
  const p = [cyl([0, 0, h * 0.42], h * 0.84, r, r * 0.55, concrete, { slices: 12 })];
  p.push(cyl([0, 0, h * 0.84 + h * 0.06], h * 0.12, r * 1.05, r * 0.7, '#a8a399', { slices: 12 }));
  p.push(cyl([0, 0, h * 0.95], h * 0.1, r * 0.35, r * 0.1, '#a8a399', { slices: 8 }));
  if (h > 60) p.push(ball([0, 0, h * 0.74], [r * 2.4, r * 2.4, r * 0.9], '#cfcac0')); // an observation deck
  p.push(cyl([0, 0, h * 0.04], h * 0.08, r * 1.7, r * 1.3, '#9f9a90', { slices: 12 })); // the foot
  return p;
}

/** An obelisk: a square shaft narrowing to a small pyramid on top. */
export function obelisk(h) {
  const stone = '#e6e2d6';
  const w = Math.max(1.2, h * 0.05); // half the diagonal at the bottom
  const shaft = h * 0.9;
  return [
    box([0, 0, h * 0.02], [w * 2.2, w * 2.2, h * 0.04], '#cfcabb'),
    square([0, 0, h * 0.04 + (shaft - h * 0.04) / 2], shaft - h * 0.04, w * 1.1, w * 0.7, stone),
    square([0, 0, shaft + (h * 0.1) / 2], h * 0.1, w * 0.7, 0, stone)
  ];
}

/** A lighthouse: banded tower, a gallery, the glass lantern, a small roof. */
export function lighthouse(h) {
  const rb = Math.max(2.2, h * 0.13);
  const rt = rb * 0.64;
  const towerH = h * 0.78;
  const bands = 4;
  const p = [];
  for (let i = 0; i < bands; i++) {
    const z0 = (towerH * i) / bands;
    const z1 = (towerH * (i + 1)) / bands;
    const r0 = rb + (rt - rb) * (i / bands);
    const r1 = rb + (rt - rb) * ((i + 1) / bands);
    p.push(cyl([0, 0, (z0 + z1) / 2], z1 - z0, r0, r1, i % 2 ? '#c8402f' : '#f1efe8', { slices: 16 }));
  }
  p.push(cyl([0, 0, towerH + h * 0.015], h * 0.03, rt * 1.45, rt * 1.45, '#3b3b3b', { slices: 16 })); // gallery
  p.push(cyl([0, 0, towerH + h * 0.11], h * 0.19, rt * 0.7, rt * 0.7, '#cfe9f0', { slices: 12 })); // lantern
  p.push(cyl([0, 0, towerH + h * 0.2], h * 0.04, rt * 0.85, 0.05, '#3b3b3b', { slices: 12 })); // roof
  return p;
}

/** A statue or memorial figure on a plinth. */
export function statue(h) {
  const bronze = '#7d8a7a';
  const plinth = h * 0.42;
  const f = h - plinth; // the figure's own height
  const w = Math.max(1.2, h * 0.14);
  const p = [box([0, 0, plinth / 2], [w * 2.4, w * 2.4, plinth], '#bfb9ad')];
  p.push(cyl([0, 0, plinth + f * 0.36], f * 0.72, w * 0.55, w * 0.32, bronze, { slices: 10 }));
  p.push(ball([0, 0, plinth + f * 0.84], [w * 0.28, w * 0.28, w * 0.34], bronze));
  p.push(between([w * 0.3, 0, plinth + f * 0.66], [w * 0.65, 0, plinth + f * 0.95], w * 0.11, w * 0.08, bronze, 6));
  return p;
}

/** A tall column. */
export function column(h) {
  const stone = '#d8d3c6';
  const r = Math.max(0.8, h * 0.045);
  return [
    box([0, 0, h * 0.04], [r * 3.4, r * 3.4, h * 0.08], '#bfb9ad'),
    cyl([0, 0, h * 0.5], h * 0.84, r, r * 0.85, stone, { slices: 16 }),
    ball([0, 0, h * 0.95], [r * 1.1, r * 1.1, r * 1.3], '#bba24a')
  ];
}

/** Hand-built landmarks, at their real places. `up` lifts the model onto something that is already there. */
export const HEROES = [
  { id: 'statue-of-liberty', name: 'Statue of Liberty', lon: -74.044502, lat: 40.689247, up: 46.9, heading: 135, parts: libertyStatue },
  { id: 'eiffel-tower', name: 'Eiffel Tower', lon: 2.294481, lat: 48.858370, up: 0, heading: 0, parts: eiffelTower },
  { id: 'giza-khufu', name: 'Great Pyramid of Giza', lon: 31.134658, lat: 29.979235, up: 0, heading: 0, parts: () => pyramid(230.3, 138.8) },
  { id: 'giza-khafre', name: 'Pyramid of Khafre', lon: 31.130903, lat: 29.975312, up: 0, heading: 0, parts: () => pyramid(215.3, 136.4) },
  { id: 'giza-menkaure', name: 'Pyramid of Menkaure', lon: 31.128, lat: 29.972, up: 0, heading: 0, parts: () => pyramid(102.2, 65.5) },
  { id: 'christ-the-redeemer', name: 'Christ the Redeemer', lon: -43.210487, lat: -22.951916, up: 0, heading: 0, parts: christRedeemer }
];

/** Make Cesium instances (geometry, colour, place) from a model's parts. `frame` puts the model on the ground. */
export function toInstances(parts, frame) {
  const format = Cesium.PerInstanceColorAppearance.VERTEX_FORMAT;
  return parts.map((part) => {
    let geometry;
    if (part.shape === 'cylinder') {
      geometry = new Cesium.CylinderGeometry({
        length: part.length, topRadius: part.rt, bottomRadius: part.rb, slices: part.slices, vertexFormat: format
      });
    } else if (part.shape === 'box') {
      geometry = Cesium.BoxGeometry.fromDimensions({ dimensions: part.dims, vertexFormat: format });
    } else {
      geometry = new Cesium.EllipsoidGeometry({ radii: part.radii, stackPartitions: 14, slicePartitions: 18, vertexFormat: format });
    }
    return new Cesium.GeometryInstance({
      geometry,
      modelMatrix: Cesium.Matrix4.multiply(frame, part.matrix, new Cesium.Matrix4()),
      attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(part.colour) }
    });
  });
}
