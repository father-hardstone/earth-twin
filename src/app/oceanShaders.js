/**
 * GLSL shared by the flat sea (globe material, oceanSurface.js) and the near-camera 3D wave patch
 * (oceanPatch.js), so both draw exactly the same waves and lighting and hand over seamlessly.
 *
 * Wave coordinates are camera-relative (float precision), plus the camera position wrapped modulo the
 * noise period (computed on the CPU in double precision), so waves stay put on the ground as you move.
 * Notes for the globe material: Cesium scans the material text for certain names and silently drops the
 * whole material, so keep that word list out of comments and variable names.
 */
export const PERIOD_M = 4096; // the noise repeats every 4096 m (all octave cell sizes divide it)

export const OCEAN_COMMON = `
  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  // 3D value noise (quintic) with analytic gradient. xyz = gradient, w = value. Wraps at 'cells'.
  vec4 noised(vec3 x, float cells) {
    vec3 i = floor(x);
    vec3 w = fract(x);
    vec3 u = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
    vec3 du = 30.0 * w * w * (w * (w - 2.0) + 1.0);
    float a = hash3(mod(i + vec3(0.0, 0.0, 0.0), cells));
    float b = hash3(mod(i + vec3(1.0, 0.0, 0.0), cells));
    float c = hash3(mod(i + vec3(0.0, 1.0, 0.0), cells));
    float d = hash3(mod(i + vec3(1.0, 1.0, 0.0), cells));
    float e = hash3(mod(i + vec3(0.0, 0.0, 1.0), cells));
    float f = hash3(mod(i + vec3(1.0, 0.0, 1.0), cells));
    float g = hash3(mod(i + vec3(0.0, 1.0, 1.0), cells));
    float h = hash3(mod(i + vec3(1.0, 1.0, 1.0), cells));
    float k0 = a, k1 = b - a, k2 = c - a, k3 = e - a;
    float k4 = a - b - c + d, k5 = a - c - e + g, k6 = a - b - e + f;
    float k7 = -a + b + c - d + e - f - g + h;
    return vec4(
      du * vec3(k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z,
                k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x,
                k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y),
      k0 + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x + k7 * u.x * u.y * u.z);
  }

  // Five wave layers: cell size (m), tilt amplitude, drift speed (m/s, ~1.6x the deep-water wave speed
  // 1.25*sqrt(cell size): big waves run fastest), and crest height (m) used by the 3D patch.
  const float OC_CELL[5]  = float[5](512.0, 128.0, 32.0, 8.0, 2.0);
  const float OC_TILT[5]  = float[5](0.10, 0.14, 0.12, 0.09, 0.06);
  const float OC_SPEED[5] = float[5](45.0, 23.0, 11.0, 5.7, 2.8);
  const float OC_AMP[5]   = float[5](0.45, 0.55, 0.50, 0.28, 0.10);

  vec3 oceanDrift(int k, float time, float waveSpeed) {
    float ang = 0.7 + float(k) * 1.1;
    return vec3(cos(ang), sin(ang), 0.35 * sin(ang * 1.7)) * (OC_SPEED[k] * time * waveSpeed);
  }

  // Sparse, sharp-crested tall waves for the near field only (see oceanPatch.js). Ridged noise (creased
  // crests, rounded troughs) at two scales, switched on in patches by a slow random mask so they come and
  // go. Returns (gradient per metre, height in metres) at unit amplitude; 'cell' is the mesh spacing here,
  // used to drop a scale the mesh is too coarse to show.
  vec4 oceanChop(vec3 q, float time, float waveSpeed, float cell) {
    vec4 total = vec4(0.0);
    // Close up only (mesh spacing under ~3 m): bend the pattern with a slow warp so crests stop following
    // the noise grid, and round the crest tips a little. From a distance both are zero: the look is unchanged.
    float near = 1.0 - smoothstep(0.4, 2.8, cell);
    vec4 wn = noised((q + oceanDrift(0, time, waveSpeed)) / 24.0, ${PERIOD_M}.0 / 24.0);
    vec3 qw = q + wn.xyz * (5.0 * near);
    float eps = 0.02 * near;
    for (int k = 0; k < 2; k++) {
      float C = k == 0 ? 32.0 : 16.0;
      float amp = k == 0 ? 1.0 : 0.5;
      float vis = 1.0 - smoothstep(0.25 * C, 0.7 * C, cell);
      if (vis < 0.004) continue;
      vec3 p = (qw + oceanDrift(k + 2, time, waveSpeed) + vec3(37.0, 11.0, 5.0)) / C;
      vec4 n = noised(p, ${PERIOD_M}.0 / C);
      float s = 2.0 * n.w - 1.0;
      float a = sqrt(s * s + eps);
      float ridge = max(1.0 - a + sqrt(eps), 0.0);
      total += vec4(-(s / a) * 4.0 * ridge * n.xyz / C, ridge * ridge) * (amp * vis);
    }
    vec4 m = noised((q + oceanDrift(1, time, waveSpeed)) / 128.0, ${PERIOD_M}.0 / 128.0);
    float mask = smoothstep(0.45, 0.8, m.w);
    return total * mask;
  }

  // Rare, very tall, rounded swells (rogue-wave-like mounds, ~100 m across) for the wide near field.
  // Returns (gradient per metre, height in metres) at unit amplitude.
  vec4 oceanRogue(vec3 q, float time, float waveSpeed, float cell) {
    float vis = 1.0 - smoothstep(0.25 * 128.0, 0.7 * 128.0, cell);
    if (vis < 0.004) return vec4(0.0);
    vec4 n = noised((q + oceanDrift(0, time, waveSpeed) * 0.6 + vec3(101.0, 53.0, 7.0)) / 128.0, ${PERIOD_M}.0 / 128.0);
    float t = clamp((n.w - 0.62) / 0.3, 0.0, 1.0);
    float h = t * t * (3.0 - 2.0 * t);
    vec3 g = (t > 0.0 && t < 1.0) ? n.xyz * (6.0 * t * (1.0 - t) / 0.3 / 128.0) : vec3(0.0);
    vec4 m = noised((q + oceanDrift(0, time, waveSpeed) * 0.3) / 512.0, ${PERIOD_M}.0 / 512.0);
    float mask = smoothstep(0.5, 0.78, m.w);       // only in a few places
    return vec4(g, h) * (mask * vis);
  }

  // Colour of the sea at one point. extraTilt: extra surface gradient (world space). q: wave coordinates, up: world-space surface up, relEC: eye-space
  // vector from the camera to the point. Returns (rgb to add, coverage): add + (1 - coverage) * what is below.
  vec4 oceanShade(vec3 q, vec3 up, vec3 relEC, float time, float waveSpeed, vec3 extraTilt) {
    float dist = length(relEC);
    vec3 V = -relEC / max(dist, 1e-3);
    mat3 toEye = mat3(czm_view);
    vec3 Ngeo = normalize(toEye * up);

    float pxFootprint = dist * 0.0009;                     // metres covered by one pixel (rough)
    vec3 tilt = vec3(0.0);
    for (int k = 0; k < 5; k++) {
      float vis = 1.0 - smoothstep(0.4 * OC_CELL[k], 1.6 * OC_CELL[k], pxFootprint * 2.0); // finer than a pixel => off
      if (vis < 0.004) continue;
      vec4 n = noised((q + oceanDrift(k, time, waveSpeed)) / OC_CELL[k], ${PERIOD_M}.0 / OC_CELL[k]);
      tilt += n.xyz * (OC_TILT[k] * vis);
    }
    tilt += extraTilt;
    tilt -= up * dot(tilt, up);                          // keep only the tangent part
    vec3 N = toEye * normalize(up - tilt);

    // ---- lighting ----
    vec3 L = normalize(czm_sunDirectionEC);
    float sunUp = dot(L, Ngeo);                            // sine of the Sun's elevation here
    float day = smoothstep(-0.12, 0.25, sunUp);
    float cosV = max(dot(N, V), 0.0);
    float F = 0.02 + 0.98 * pow(1.0 - max(dot(Ngeo, V), 0.0), 5.0);   // Fresnel on the true surface
    F = mix(F, 0.02 + 0.98 * pow(1.0 - cosV, 5.0), 0.6);

    // Reflected sky: blue by day, warm near the horizon at sunset, near black at night.
    vec3 R = reflect(-V, N);
    float rUp = clamp(dot(R, Ngeo), 0.0, 1.0);
    vec3 horizonDay = vec3(0.62, 0.76, 0.92);
    vec3 zenithDay = vec3(0.13, 0.29, 0.62);
    float twi = smoothstep(0.0, 0.18, sunUp) * (1.0 - smoothstep(0.18, 0.45, sunUp));
    vec3 horizon = mix(horizonDay, vec3(1.0, 0.55, 0.28), twi * 0.8);
    vec3 sky = mix(horizon, zenithDay, pow(rUp, 0.45));
    sky = mix(vec3(0.004, 0.008, 0.02), sky, day);

    // Sun glint (GGX), rougher with distance.
    vec3 H = normalize(L + V);
    float roughness = mix(0.035, 0.17, smoothstep(1500.0, 60000.0, dist));
    float a2 = roughness * roughness;
    float nh = max(dot(N, H), 0.0);
    float dd = nh * nh * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159265 * dd * dd);
    float sunVisible = smoothstep(-0.02, 0.06, sunUp);
    vec3 sunCol = mix(vec3(1.0, 0.50, 0.22), vec3(1.0, 0.97, 0.90), smoothstep(0.0, 0.35, sunUp));
    float glint = D * F / max(4.0 * max(dot(Ngeo, V), 0.04), 0.05) * sunVisible;
    glint = min(glint * 2.2, 6.0);

    // Water body: sunlit deep blue scattered back out of the sea (brighter where a wave faces the Sun).
    float diff = max(dot(N, L), 0.0);
    vec3 body = vec3(0.03, 0.21, 0.37) * (0.30 + 0.70 * diff) * day + vec3(0.002, 0.008, 0.022) * (1.0 - day);
    float bodyW = 0.5 * (1.0 - F);

    // Warm light on wave faces: near sunset the sky around the Sun is orange, so every slope that leans
    // toward it is lit with that colour (diffuse, soft), while slopes leaning away stay in the cool shade.
    float lean = dot(N, L) - sunUp;                         // > 0 where the wave face tilts toward the Sun
    float twiWarm = smoothstep(-0.12, 0.0, sunUp) * (1.0 - smoothstep(0.12, 0.42, sunUp));
    float faceWarm = twiWarm * smoothstep(-0.01, 0.10, lean);
    vec3 warmCol = mix(vec3(1.0, 0.36, 0.12), vec3(1.0, 0.62, 0.30), smoothstep(-0.05, 0.25, sunUp));
    vec3 warm = warmCol * faceWarm * 0.30 * (1.0 - 0.5 * F);

    float alpha = clamp(F + glint + bodyW + faceWarm * 0.30, 0.0, 1.0);
    vec3 add = sky * F + sunCol * glint + body * bodyW + warm;
    return vec4(add, alpha);
  }
`;
