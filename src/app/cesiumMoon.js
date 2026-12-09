import * as Cesium from 'cesium';

/**
 * Creates a moon with custom scaling and distance adjustment.
 * @param {number} scale - Radius scale factor
 * @param {number} distanceScale - Orbit distance scale factor
 * @param {string} textureUrl - Moon surface texture
 */
const EARTHSHINE_STRENGTH = 0.07;
const icrfToFixed = new Cesium.Matrix3();
const rotationScratch = new Cesium.Matrix3();
const translationScratch = new Cesium.Cartesian3();

export function createScaledMoon(scale, distanceScale, textureUrl) {
  const moonRadii = Cesium.Ellipsoid.MOON.radii;
  const scaledRadii = new Cesium.Cartesian3(
    moonRadii.x * scale,
    moonRadii.y * scale,
    moonRadii.z * scale
  );

  // Sun-lit surface plus a faint cool 'Earthshine' emission, so the dark side (and a new Moon)
  // is never pure black: sunlight bounced off the Earth gently lights the night side.
  const moonMaterial = new Cesium.Material({
    fabric: {
      type: 'MoonEarthshine',
      uniforms: {
        image: textureUrl,
        earthshine: EARTHSHINE_STRENGTH
      },
      // Lit in the material itself (emission only) so the phase/terminator is exact and the dark
      // side keeps a faint cool Earthshine. czm_sunDirectionEC points at the sun in eye space.
      components: {
        diffuse: 'vec3(0.0)',
        emission:
          'texture(image, materialInput.st).rgb * (' +
          'smoothstep(0.0, 0.22, dot(normalize(materialInput.normalEC), normalize(czm_sunDirectionEC))) * 1.1' +
          ' + earthshine * vec3(0.55, 0.72, 1.0))'
      }
    },
    translucent: false
  });

  // NOTE: Cesium's EllipsoidPrimitive draws nothing when the logarithmic depth buffer is on
  // (which this app needs for orbit-to-street zoom), so the Moon is a regular geometry primitive.
  // MaterialAppearance is lit by the scene's sun light, which gives the correct phase.
  const moonPrimitive = new Cesium.Primitive({
    geometryInstances: new Cesium.GeometryInstance({
      geometry: new Cesium.EllipsoidGeometry({
        radii: scaledRadii,
        stackPartitions: 64,
        slicePartitions: 128,
        vertexFormat: Cesium.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat
      })
    }),
    appearance: new Cesium.MaterialAppearance({
      material: moonMaterial,
      materialSupport: Cesium.MaterialAppearance.MaterialSupport.TEXTURED,
      translucent: false,
      closed: true,
      faceForward: false
    }),
    releaseGeometryInstances: false,
    asynchronous: false,
    allowPicking: false
  });
  // Use a writable model matrix instance (Matrix4.IDENTITY is a frozen constant)
  moonPrimitive.modelMatrix = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);

  const moon = {
    show: true,
    textureUrl,
    onlySunLighting: true,
    primitive: moonPrimitive,
    _axes: new Cesium.IauOrientationAxes(),
    _updateModelMatrix(timeOrFrameState) {
      // Accept either a JulianDate or a frameState-like object with `.time`.
      const date = timeOrFrameState?.time ?? timeOrFrameState;

      // Guard against invalid dates or transient frame states.
      if (!date) return;

      try {
        // Compute ICRF->fixed; fall back if unavailable.
        if (!Cesium.Transforms.computeIcrfToFixedMatrix(date, icrfToFixed)) {
          Cesium.Transforms.computeTemeToPseudoFixedMatrix(date, icrfToFixed);
        }

        const rotation = this._axes.evaluate(date, rotationScratch);
        if (!rotation) return;
        Cesium.Matrix3.transpose(rotation, rotation);
        Cesium.Matrix3.multiply(icrfToFixed, rotation, rotation);

        const translation = Cesium.Simon1994PlanetaryPositions.computeMoonPositionInEarthInertialFrame(
          date,
          translationScratch
        );

        // Validate translation vector
        if (!translation || !Number.isFinite(translation.x) || !Number.isFinite(translation.y) || !Number.isFinite(translation.z)) {
          return;
        }

        Cesium.Matrix3.multiplyByVector(icrfToFixed, translation, translation);

        // Validate rotation and translation before creating the matrix
        // to avoid NaNs causing normalized-result errors inside Cesium.
        if (!Number.isFinite(translation.x) || !Number.isFinite(translation.y) || !Number.isFinite(translation.z)) {
          return;
        }

        Cesium.Matrix4.fromRotationTranslation(rotation, translation, this.primitive.modelMatrix);

        if (Math.abs(distanceScale - 1.0) > 1e-6) {
          const scaledTranslation = Cesium.Matrix4.getTranslation(this.primitive.modelMatrix, new Cesium.Cartesian3());
          Cesium.Cartesian3.multiplyByScalar(scaledTranslation, distanceScale, scaledTranslation);
          Cesium.Matrix4.setTranslation(this.primitive.modelMatrix, scaledTranslation, this.primitive.modelMatrix);
        }
      } catch (e) {
        // Swallow transient numerical errors; skip this frame update.
        return;
      }
    },

    // Provide a public update method compatible with Cesium's expectations.
    update(frameState) {
      try {
        this._updateModelMatrix(frameState?.time ?? frameState);
        // Let the underlying primitive update as well.
        if (typeof this.primitive.update === 'function') {
          return this.primitive.update(frameState);
        }
      } catch (e) {
        return undefined;
      }
    },
    destroy() {
      this.primitive.destroy();
      return undefined;
    }
  };

  return moon;
}
