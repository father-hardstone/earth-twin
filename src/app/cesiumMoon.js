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

// --- Seeing the Moon through the atmosphere -------------------------------------------------
// The Moon is drawn additively: its light is ADDED to whatever is behind it, never painted over
// it. In space that is the same as an opaque Moon (black behind). Inside the atmosphere the sky
// is in front of the Moon, so its unlit side adds nothing and simply vanishes into the sky, its
// lit side looks pale against the sky, and the long path near the horizon dims and reddens it.
const MOON_LIGHT_GLSL =
  '(texture(image, materialInput.st).rgb * (' +
  'smoothstep(0.0, 0.22, dot(normalize(materialInput.positionToEyeEC - centerEC), sunEC)) * 1.1' +
  ' + earthshine * vec3(0.55, 0.72, 1.0)) * transmit)';
const ATMOSPHERE_SCALE_HEIGHT_M = 8500;
const EXTINCTION_PER_AIRMASS = [0.07, 0.12, 0.22]; // red, green, blue (Rayleigh-like)
const MAX_AIRMASS = 38;
const EARTH_MEAN_RADIUS_M = 6371000;
const camUp = new Cesium.Cartesian3();
const moonDir = new Cesium.Cartesian3();
const moonPosScratch = new Cesium.Cartesian3();
const sunDirScratch = new Cesium.Cartesian3();
const viewRot3 = new Cesium.Matrix3();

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
        earthshine: EARTHSHINE_STRENGTH,
        transmit: new Cesium.Cartesian3(1, 1, 1),
        sunEC: new Cesium.Cartesian3(0, 0, 1),
        centerEC: new Cesium.Cartesian3(0, 0, -1)
      },
      // Lit in the material itself (emission only) so the phase/terminator is exact and the dark
      // side keeps a faint cool Earthshine. czm_sunDirectionEC points at the sun in eye space.
      // alpha follows the brightness, so even if the translucent pass composites with alpha
      // (order-independent translucency) an unlit Moon is transparent rather than a black disc.
      components: {
        diffuse: 'vec3(0.0)',
        emission: MOON_LIGHT_GLSL,
        alpha: 'clamp(max(max(' + MOON_LIGHT_GLSL + '.r, ' + MOON_LIGHT_GLSL + '.g), ' + MOON_LIGHT_GLSL + '.b) * 3.0, 0.0, 1.0)'
      }
    },
    translucent: true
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
      translucent: true,
      closed: true,
      faceForward: false,
      renderState: {
        depthTest: { enabled: true },
        depthMask: false,
        cull: { enabled: true, face: Cesium.CullFace.BACK },
        blending: {
          enabled: true,
          equationRgb: Cesium.BlendEquation.ADD,
          equationAlpha: Cesium.BlendEquation.ADD,
          functionSourceRgb: Cesium.BlendFunction.ONE,
          functionDestinationRgb: Cesium.BlendFunction.ONE,
          functionSourceAlpha: Cesium.BlendFunction.ZERO,
          functionDestinationAlpha: Cesium.BlendFunction.ONE
        }
      }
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
    // Dim/redden the Moon and fade Earthshine according to the air between camera and Moon.
    _updateAtmosphere(frameState) {
      const cam = frameState?.camera;
      if (!cam) return;
      const transmit = this.primitive.appearance.material.uniforms.transmit;
      // Direction from the Moon to the Sun, in eye space (Cesium's built-in sun direction is
      // unreliable for this translucent, camera-relative draw).
      {
        const sp = frameState.context.uniformState.sunPositionWC;
        Cesium.Matrix4.getTranslation(this.primitive.modelMatrix, moonPosScratch);
        Cesium.Cartesian3.subtract(sp, moonPosScratch, sunDirScratch);
        if (Cesium.Cartesian3.magnitude(sunDirScratch) > 1) {
          Cesium.Cartesian3.normalize(sunDirScratch, sunDirScratch);
          Cesium.Matrix3.multiplyByVector(
            Cesium.Matrix4.getMatrix3(cam.viewMatrix, viewRot3),
            sunDirScratch,
            this.primitive.appearance.material.uniforms.sunEC
          );
        }
        // Moon centre in eye space: the sphere's surface normal is (point - centre), which is
        // more reliable than the interpolated geometry normal here.
        Cesium.Matrix4.multiplyByPoint(
          cam.viewMatrix,
          moonPosScratch,
          this.primitive.appearance.material.uniforms.centerEC
        );
      }
      const p = cam.positionWC;
      const r = Cesium.Cartesian3.magnitude(p);
      if (!(r > 1)) return;
      const height = Math.max(0, r - EARTH_MEAN_RADIUS_M);
      const density = Math.exp(-height / ATMOSPHERE_SCALE_HEIGHT_M);
      Cesium.Cartesian3.divideByScalar(p, r, camUp);

      Cesium.Matrix4.getTranslation(this.primitive.modelMatrix, moonPosScratch);
      Cesium.Cartesian3.subtract(moonPosScratch, p, moonDir);
      if (Cesium.Cartesian3.magnitude(moonDir) < 1) return;
      Cesium.Cartesian3.normalize(moonDir, moonDir);

      // Airmass along the line of sight (Kasten-Young), thinned out with camera altitude.
      const sinEl = Cesium.Math.clamp(Cesium.Cartesian3.dot(camUp, moonDir), -0.2, 1);
      const elDeg = (Math.asin(sinEl) * 180) / Math.PI;
      let airmass = 1 / (sinEl + 0.50572 * Math.pow(Math.max(elDeg, -4) + 6.07995, -1.6364));
      airmass = Cesium.Math.clamp(airmass, 1, MAX_AIRMASS) * density;
      for (let i = 0; i < 3; i++) {
        const t = Math.exp(-EXTINCTION_PER_AIRMASS[i] * airmass);
        if (i === 0) transmit.x = t;
        else if (i === 1) transmit.y = t;
        else transmit.z = t;
      }

      // Earthshine is far fainter than a daytime sky: fade it out when looking through daylit air.
      const sunPos = frameState.context.uniformState.sunPositionWC;
      let dayness = 0;
      if (Cesium.Cartesian3.magnitude(sunPos) > 1) {
        const sun = Cesium.Cartesian3.normalize(sunPos, sunDirScratch);
        dayness = Cesium.Math.clamp(Cesium.Cartesian3.dot(camUp, sun) * 3 + 0.5, 0, 1);
      }
      this.primitive.appearance.material.uniforms.earthshine = EARTHSHINE_STRENGTH * (1 - density * dayness);
    },

    update(frameState) {
      try {
        this._updateModelMatrix(frameState?.time ?? frameState);
        this._updateAtmosphere(frameState);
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
