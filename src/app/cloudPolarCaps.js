import * as Cesium from 'cesium';

const CAP_EDGE_LAT = 82;
const CAP_SEGMENTS = 72;
const CAP_OFFSET_M = 4_000;

function polarStereoUv(lonDeg, latDeg, north) {
  const lon = Cesium.Math.toRadians(lonDeg);
  const lat = Cesium.Math.toRadians(latDeg);
  const r = north
    ? Math.tan(Math.PI / 4 - lat / 2)
    : Math.tan(Math.PI / 4 + lat / 2);
  const latEdgeRad = Cesium.Math.toRadians(CAP_EDGE_LAT);
  const rEdge = Math.tan(Math.PI / 4 - latEdgeRad / 2);
  const rn = r / Math.max(1e-6, rEdge);
  return new Cesium.Cartesian2(0.5 + 0.5 * rn * Math.sin(lon), 0.5 - 0.5 * rn * Math.cos(lon));
}

function buildCapGeometry(ellipsoid, north) {
  const poleLat = north ? 90 : -90;
  const edgeLat = north ? CAP_EDGE_LAT : -CAP_EDGE_LAT;
  const offset = CAP_OFFSET_M;
  const positions = [];
  const sts = [];
  const indices = [];

  const pole = Cesium.Cartographic.toCartesian(
    new Cesium.Cartographic(0, Cesium.Math.toRadians(poleLat), offset),
    ellipsoid
  );
  positions.push(pole.x, pole.y, pole.z);
  sts.push(0.5, 0.5);

  for (let i = 0; i <= CAP_SEGMENTS; i++) {
    const lon = (i / CAP_SEGMENTS) * 360 - 180;
    const carto = new Cesium.Cartographic(
      Cesium.Math.toRadians(lon),
      Cesium.Math.toRadians(edgeLat),
      offset
    );
    const p = Cesium.Cartographic.toCartesian(carto, ellipsoid);
    const uv = polarStereoUv(lon, edgeLat, north);
    positions.push(p.x, p.y, p.z);
    sts.push(uv.x, uv.y);
  }

  for (let i = 0; i < CAP_SEGMENTS; i++) {
    indices.push(0, i + 1, i + 2);
  }

  return new Cesium.Geometry({
    attributes: {
      position: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values: new Float64Array(positions)
      }),
      st: new Cesium.GeometryAttribute({
        componentDatatype: Cesium.ComponentDatatype.FLOAT,
        componentsPerAttribute: 2,
        values: new Float32Array(sts)
      })
    },
    indices: new Uint16Array(indices),
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    boundingSphere: Cesium.BoundingSphere.fromVertices(positions)
  });
}

function createCapMaterial(north, opacity, seed) {
  const fabric = {
    type: `PolarCloudCap_${north ? 'N' : 'S'}_${seed}`,
    uniforms: { u_opacity: opacity, u_seed: seed },
    source: `
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.55;
        for (int i = 0; i < 5; i++) {
          v += a * noise(p);
          p *= 2.05;
          a *= 0.5;
        }
        return v;
      }
      czm_material czm_getMaterial(czm_materialInput materialInput) {
        vec2 st = materialInput.st * 3.2 + vec2(u_seed * 0.17, u_seed * 0.09);
        float r = length(st - 0.5) * 1.35;
        float edge = smoothstep(1.05, 0.35, r);
        float n = fbm(st * 4.0);
        float cloud = smoothstep(0.38, 0.72, n) * edge;
        czm_material m = czm_getDefaultMaterial(materialInput);
        m.diffuse = vec3(0.96, 0.98, 1.0);
        m.alpha = cloud * u_opacity;
        return m;
      }
    `
  };
  return new Cesium.Material({ fabric });
}

/**
 * Fixed procedural cloud caps for latitudes Web Mercator tiles cannot reach.
 */
export function addPolarCloudCaps(viewer, opts = {}) {
  const scene = viewer.scene;
  const ellipsoid = scene.globe.ellipsoid;
  const opacity = opts.opacity ?? 0.82;

  function makeCap(north) {
    const geometry = buildCapGeometry(ellipsoid, north);
    const material = createCapMaterial(north, opacity, north ? 1.7 : 4.2);
    const appearance = new Cesium.MaterialAppearance({
      material,
      translucent: true,
      flat: true,
      faceForward: true
    });
    const prim = new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry }),
      appearance,
      asynchronous: false,
      allowPicking: false
    });
    scene.primitives.add(prim);
    return { prim, material };
  }

  const north = makeCap(true);
  const south = makeCap(false);

  return {
    setOpacity(value) {
      const a = Math.max(0, Math.min(1, value));
      if (north.material?.uniforms) north.material.uniforms.u_opacity = a;
      if (south.material?.uniforms) south.material.uniforms.u_opacity = a;
    },
    setVisible(visible) {
      north.prim.show = visible;
      south.prim.show = visible;
    },
    destroy() {
      try { scene.primitives.remove(north.prim); } catch {}
      try { scene.primitives.remove(south.prim); } catch {}
    }
  };
}
