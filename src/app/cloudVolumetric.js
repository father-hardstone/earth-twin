import * as Cesium from 'cesium';

const METERS_PER_DEG_LAT = 110_540;

function rngInRange(rng, min, max) {
  return min + rng() * (max - min);
}

/** Skewed random — wider spread toward large values when power < 1. */
function rngSkewed(rng, min, max, power = 0.55) {
  const t = Math.pow(rng(), power);
  return min + t * (max - min);
}

function offsetDegrees(cellLat, cellLon, eastM, northM) {
  const metersPerDegLon = 111_320 * Math.max(0.2, Math.cos((cellLat * Math.PI) / 180));
  return {
    lon: cellLon + eastM / metersPerDegLon,
    lat: cellLat + northM / METERS_PER_DEG_LAT
  };
}

/** Uniform random point in a disk (organic, not grid-aligned). */
function randomDiskOffset(rng, centerLat, centerLon, radiusM) {
  const angle = rng() * Math.PI * 2;
  const r = Math.sqrt(rng()) * radiusM;
  return offsetDegrees(centerLat, centerLon, Math.cos(angle) * r, Math.sin(angle) * r);
}

function pickCloudType(rng, altitude) {
  if (altitude > 3_200 && rng() < 0.22) return Cesium.CloudType.CIRRUS;
  return Cesium.CloudType.CUMULUS;
}

function buildCloudShape(rng, sizeMul, layer = 'mid') {
  const scaleX = rngSkewed(rng, 280, 7_200, 0.48) * sizeMul;
  const aspectY = rngInRange(rng, 0.42, 0.92);
  const scaleY = scaleX * aspectY;
  const height = rngSkewed(rng, 14, 48, 0.6);
  const width = height * rngInRange(rng, 0.75, 2.4);
  const depth = rngSkewed(rng, 12, 40, 0.55);

  if (layer === 'wisp') {
    return {
      scale: new Cesium.Cartesian2(scaleX * 0.55, scaleY * 0.65),
      maximumSize: new Cesium.Cartesian3(width * 0.7, height * 0.85, depth * 0.75),
      slice: rngInRange(rng, 0.18, 0.48)
    };
  }

  return {
    scale: new Cesium.Cartesian2(scaleX, scaleY),
    maximumSize: new Cesium.Cartesian3(width, height, depth),
    slice: rngInRange(rng, 0.2, 0.72)
  };
}

/**
 * Mid-altitude GIBS-weighted clusters (coarse grid).
 *
 * @param {number} intensity — regional 0–1 strength
 * @returns {object[]} cloud instances added to the collection
 */
export function spawnVolumetricCluster(
  cloudCollection,
  cellLat,
  cellLon,
  density,
  seed,
  budget,
  intensity = 1
) {
  Cesium.Math.setRandomNumberSeed(seed);
  const rng = () => Cesium.Math.nextRandomNumber();
  const clouds = [];
  let used = 0;
  const strength = Math.max(0.15, Math.min(1, density * intensity));

  const push = (opts) => {
    if (used >= budget) return;
    const alt = opts._alt ?? 2_500;
    const { _alt, ...rest } = opts;
    const cloud = cloudCollection.add({
      cloudType: pickCloudType(rng, alt),
      ...rest
    });
    cloud.brightness = 0.78 + strength * 0.2 + rng() * 0.06;
    clouds.push(cloud);
    used++;
  };

  const cellSpanM = 0.35 * METERS_PER_DEG_LAT * (0.35 + strength * 0.35);
  const origin = randomDiskOffset(rng, cellLat, cellLon, cellSpanM * 0.35);
  const baseAlt = 2_000 + strength * 2_800 + rngInRange(rng, -200, 400);
  const sizeMul = 0.85 + strength * 0.55;
  const total = Math.max(3, Math.floor((5 + strength * 14) * (0.5 + rng() * 0.9)));

  for (let i = 0; i < total && used < budget; i++) {
    const layerRoll = rng();
    const layer = layerRoll < 0.2 ? 'wisp' : 'mid';
    const off = randomDiskOffset(rng, origin.lat, origin.lon, cellSpanM);
    const shape = buildCloudShape(rng, sizeMul, layer);
    const altJitter = rngInRange(rng, -280, 520) * (layer === 'wisp' ? 0.5 : 1);
    push({
      _alt: baseAlt + altJitter,
      position: Cesium.Cartesian3.fromDegrees(off.lon, off.lat, baseAlt + altJitter),
      ...shape
    });
  }

  return clouds;
}

/**
 * Street-zoom organic clusters — irregular sizes, puffier vertical form, disk scatter.
 *
 * @param {number} viewRangeM — stable camera range (meters)
 * @param {number} intensity — regional 0–1 (drives count + size)
 * @returns {object[]} cloud instances added to the collection
 */
export function spawnZoomCluster(
  cloudCollection,
  cellLat,
  cellLon,
  viewRangeM,
  seed,
  budget,
  intensity = 1
) {
  Cesium.Math.setRandomNumberSeed(seed);
  const rng = () => Cesium.Math.nextRandomNumber();
  const clouds = [];
  let used = 0;
  const view = Math.max(120, Math.min(viewRangeM, 5_500));
  const sizeMul = Math.max(0.65, view / 1_100) * (0.7 + intensity * 0.65);
  const strength = Math.max(0.12, Math.min(1, intensity));

  const push = (opts, brightness = 0.9) => {
    if (used >= budget) return;
    const alt = opts._alt ?? 400;
    const { _alt, ...rest } = opts;
    const cloud = cloudCollection.add({
      cloudType: pickCloudType(rng, alt),
      ...rest
    });
    cloud.brightness = brightness;
    clouds.push(cloud);
    used++;
  };

  const clusterSpanM = Math.max(view * (0.45 + strength * 0.35), 140);
  const origin = randomDiskOffset(
    rng,
    cellLat,
    cellLon,
    clusterSpanM * rngInRange(rng, 0.15, 0.55)
  );
  const baseAlt = Math.max(view * 0.28, 140) + rngInRange(rng, 40, 220) + strength * 120;

  const totalClouds = Math.max(
    4,
    Math.floor((8 + strength * 28) * rngInRange(rng, 0.65, 1.35))
  );
  const target = Math.min(budget, totalClouds);

  for (let i = 0; i < target; i++) {
    const layerRoll = rng();
    const layer =
      layerRoll < 0.15 ? 'wisp' : layerRoll < 0.75 ? 'mid' : 'mid';
    const off = randomDiskOffset(rng, origin.lat, origin.lon, clusterSpanM);
    const shape = buildCloudShape(rng, sizeMul, layer);
    const alt =
      baseAlt +
      rngInRange(rng, -view * 0.18, view * 0.42) +
      (layer === 'wisp' ? -view * 0.1 : 0);
    push({
      _alt: alt,
      position: Cesium.Cartesian3.fromDegrees(off.lon, off.lat, alt),
      ...shape
    }, 0.8 + strength * 0.16 + rng() * 0.08);
  }

  return clouds;
}

export function destroyCloudCollection(scene, collection) {
  if (!collection) return;
  try {
    scene.primitives.remove(collection);
  } catch {}
}

export function setCloudBrightness(clouds, multiplier) {
  for (const cloud of clouds) {
    const base = cloud._baseBrightness ?? cloud.brightness ?? 0.9;
    if (cloud._baseBrightness == null) cloud._baseBrightness = base;
    cloud.brightness = base * multiplier;
  }
}
