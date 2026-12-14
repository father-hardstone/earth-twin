/**
 * Cloud layers: three spherical shells (low / mid / high), ray-marched. The march runs in its own half-resolution
 * stage (see scatteringAtmosphere.js); cloudShadow() is also used by the full-resolution atmosphere stage.
 *
 * Expects from the host shader: R, PI, raySphere(), and the uniforms declared here.
 */
export const CLOUD_GLSL = `
  uniform sampler2D u_clouds;    // RGBA tileable noise: billows, erosion, wisps, smooth
  uniform sampler2D u_vol;       // 64^3 tileable noise volume packed as an 8x8 slice atlas (66 px slices)
  uniform sampler2D u_weather;   // low / mid / high cover, lon-lat grid
  uniform float u_cloudTime;
  uniform float u_cloudAmt;

  // Envelope of each layer (km above the sea). Inside it every place has its own base height and thickness.
  const float L_BASE[3]  = float[3](0.8, 5.4, 8.6);
  const float L_THICK[3] = float[3](4.6, 2.2, 2.4);
  const float L_SIGMA[3] = float[3](2.2, 1.9, 1.0);    // extinction per km at full density
  const float L_SPIN[3]  = float[3](0.7e-5, 1.0e-5, 1.5e-5); // rad/s about the pole: slow drift, layers differ

  // How strongly small clouds are merged into larger ones at a distance. 1 = show every cloud as soon as it can be
  // resolved; higher = fewer, bigger, smoother clouds. Only the clouds close around the camera are unaffected.
  const float MERGE = 2.8;

  const mat3 ROT = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);

  vec3 cloudRot(vec3 n, float ang) {
    float c = cos(ang), s = sin(ang);
    return vec3(c * n.x - s * n.y, s * n.x + c * n.y, n.z);
  }

  // Noise sampled on the sphere by blending three planar projections (no pole pinching), at an explicit
  // mip level taken from the pixel footprint (derivatives are undefined inside the march loops).
  vec4 triLod(vec3 n, float f, float fpN) {
    vec3 w = pow(abs(n), vec3(4.0));
    w /= (w.x + w.y + w.z);
    float lod = max(0.0, log2(max(fpN * f * 512.0, 1e-4)));
    vec4 s = vec4(0.0);
    if (w.x > 0.02) s += textureLod(u_clouds, n.yz * f, lod) * w.x;
    if (w.y > 0.02) s += textureLod(u_clouds, n.zx * f + 0.37, lod) * w.y;
    if (w.z > 0.02) s += textureLod(u_clouds, n.xy * f + 0.71, lod) * w.z;
    return s / max(w.x * step(0.02, w.x) + w.y * step(0.02, w.y) + w.z * step(0.02, w.z), 1e-3);
  }

  // Local base height and thickness (km above the sea) of layer L: low-frequency noise lifts and thins or
  // thickens the deck from place to place, and wetter weather builds taller cloud.
  vec2 layerShape(int L, vec3 n, float cov) {
    float s = triLod(n, 0.9, 0.02).a;
    float t = triLod(ROT * n + 0.23, 1.7, 0.02).a;
    float base = L_BASE[L] + L_THICK[L] * 0.15 * s;
    float thick = L_THICK[L] * (0.35 + 0.65 * clamp(0.55 * t + 0.6 * cov - 0.1, 0.0, 1.0));
    return vec2(base, thick);
  }

  // Jet streams and trade winds: squeeze the noise north-south so it smears east-west in bands.
  vec3 windN(vec3 n) {
    float lat = asin(clamp(n.z, -1.0, 1.0));
    float lon = atan(n.y, n.x);
    float a = abs(lat);
    float jet = exp(-pow((a - 0.80) / 0.16, 2.0)) + 0.7 * exp(-pow((a - 0.38) / 0.14, 2.0)) + 0.4 * exp(-pow((a - 0.10) / 0.10, 2.0));
    float lp = lat * (1.0 + 0.5 * jet);
    return vec3(cos(lp) * cos(lon), cos(lp) * sin(lon), sin(lp));
  }

  // Trilinear lookup into one level of the volume atlas (64^3, 32^3, 16^3, 8^3).
  vec4 volLevel(vec3 p, int lv) {
    float n = float(64 >> lv);
    float pad = n + 2.0;
    vec2 org = lv == 0 ? vec2(0.0) : vec2(lv == 1 ? 0.0 : (lv == 2 ? 272.0 : 416.0), 528.0);
    float zf = fract(p.z) * n - 0.5;
    float i0 = floor(zf);
    float f = zf - i0;
    i0 = mod(i0 + n, n);
    float i1 = mod(i0 + 1.0, n);
    vec2 xy = org + fract(p.xy) * n + 1.0;
    vec2 o0 = vec2(mod(i0, 8.0), floor(i0 / 8.0)) * pad;
    vec2 o1 = vec2(mod(i1, 8.0), floor(i1 / 8.0)) * pad;
    const vec2 SZ = vec2(528.0, 664.0);
    return mix(textureLod(u_vol, (o0 + xy) / SZ, 0.0), textureLod(u_vol, (o1 + xy) / SZ, 0.0), f);
  }

  // p: position in km, tile: size of one noise tile in km, fp: smallest detail wanted in km. Detail finer than fp
  // comes out already averaged, so it cannot sparkle.
  vec4 vol(vec3 p, float tile, float fp) {
    p /= tile;
    float lod = clamp(log2(max(fp * 64.0 / tile, 1.0)), 0.0, 3.0);
    int l0 = int(lod);
    float f = lod - float(l0);
    vec4 v = volLevel(p, l0);
    return f > 0.02 ? mix(v, volLevel(p, l0 + 1), f) : v;
  }

  vec3 weatherAt(vec3 n) {
    float lon = atan(n.y, n.x);
    float lat = asin(clamp(n.z, -1.0, 1.0));
    return textureLod(u_weather, vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI), 0.0).rgb;
  }

  // Cloud density 0..1 for layer L at unit-sphere direction n (already drift-rotated).
  // h01: height within the layer, cov: layer cover from the weather map, fp: pixel footprint in km.

  // Set by cloudDens: how far above the 'is there cloud' threshold the last point was. High in the bulging heart of a
  // cloud, near zero in the dips and edges. Used to shade the relief of unbroken decks.
  float cloudBulk = 0.0;

  // altKm: height above the sea at this point, so the 3D detail changes with height too.
  float cloudDens(int L, vec3 n, float h01, float cov, float fp, float altKm) {
    float fpRaw = fp;
    fp *= mix(1.0, MERGE, smoothstep(0.02, 0.15, fp));
    float fpN = fp / R;
    vec3 n0 = n;
    vec3 P = n * (R + altKm) + float(L) * vec3(137.0, 59.0, 311.0);   // true 3D position, km
    // Layers see the 2D tile through different rotations so their repeats never line up.
    if (L == 1) n = ROT * n + 0.13;
    if (L == 2) n = ROT * (ROT * n) + 0.29;
    vec4 a = triLod(n, 0.53, fpN);
    vec3 warp = (a.rgb - 0.5);
    vec3 n1 = ROT * windN(n) + warp * 0.04;
    vec4 b = triLod(n1, 2.55, fpN);
    float base = (L == 2) ? (0.55 * b.b + 0.45 * a.a) : (0.40 * a.a + 0.60 * b.r);
    // Detail comes from the volume, so it differs with height: bumpy tops and sides that bulge.
    // Each size of detail appears only once it spans many pixels. Until then it stays merged into the larger
    // shapes; switched on at pixel size it would chop the soft layers into grain.
    float f1 = 1.0 - smoothstep(1.2, 5.0, fp);
    if (f1 > 0.0) {
      vec4 c = vol(ROT * P + warp * 27.0, 180.0, fp);
      base = mix(base, 0.74 * base + 0.26 * ((L == 2) ? c.b : c.r), f1);
    }
    float f2 = 1.0 - smoothstep(0.3, 1.4, fp);
    if (f2 > 0.0) {
      vec4 c2 = vol(ROT * (ROT * P) + 17.0, 55.0, fp);
      base = mix(base, 0.78 * base + 0.22 * ((L == 2) ? c2.b : c2.r), f2);
    }
    // Cloud-sized bodies: zero-mean 3D noise a few km across breaks the big flat decks into rounded cumulus
    // blobs (it changes quickly with height, so they bulge), and keeps the average cover the same.
    float fc = (1.0 - smoothstep(0.08, 0.5, fp)) * ((L == 0) ? 1.0 : ((L == 1) ? 0.55 : 0.0));
    if (fc > 0.0) {
      vec3 Pc = n0 * (R + altKm * 1.5) + float(L) * vec3(41.0, 97.0, 13.0);
      float cb = 0.45 * (vol(ROT * Pc, 22.0, fp).r - 0.5);
      float fs = 1.0 - smoothstep(0.03, 0.16, fp);   // the smallest lumps come last
      if (fs > 0.0) cb += 0.55 * fs * (vol(ROT * (ROT * Pc), 8.0, fp).g - 0.5);
      base += cb * fc;
    }
    base = (base - 0.5) * 1.5 + 0.5;
    float thr = 1.08 - cov * 1.0;
    cloudBulk = base - thr;
    // Soften the cloud edge in proportion to the pixel size: far clouds blur out (as they do in real haze)
    // instead of showing single samples that caught a speck of cloud.
    // Widened to both sides, so the cover does not thin out with distance.
    float soft = 0.05 * min(fpRaw, 20.0);
    float d = smoothstep(thr - 0.12 * soft, thr + 0.26 + 0.60 * soft, base);
    // Towers: the noise value sets how high each cloud reaches (taller where higher), with a flat base and a
    // rounded top. High layers stay thin.
    float reach = (L == 0) ? 0.55 : ((L == 1) ? 0.45 : 0.25);   // how much excess density it takes to reach full height
    float ftop = 0.08 + 0.92 * sqrt(clamp((base - thr) / reach, 0.0, 1.0));   // sqrt: a rounded dome, not a plateau
    d *= 1.0 - smoothstep(ftop - 0.22, ftop, h01);
    float f3 = 1.0 - smoothstep(0.06, 0.35, fp);
    if (f3 > 0.0) {
      vec4 c3 = vol(ROT * (ROT * (ROT * P)) + 2.9, 17.0, fp);
      d = clamp(d - (1.0 - c3.g) * 0.42 * f3 * (1.0 - 0.45 * d), 0.0, 1.0);
    }
    return d * smoothstep(0.0, 0.08, h01);
  }

  float coverOf(int L, vec3 w3) { return L == 0 ? w3.r : (L == 1 ? w3.g : w3.b); }

  float hgPhase(float mu, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
  }

  // Shadow of the cloud layers on the ground / sea at hp (sphere frame, km): follow the Sun's ray up to each
  // layer's mid height and look at the cloud there. 1 = unshadowed.
  float cloudShadow(vec3 hp, vec3 sun, float fp) {
    float sunUp = dot(normalize(hp), sun);
    float vis = smoothstep(-0.02, 0.10, sunUp);
    if (vis <= 0.0) return 1.0;
    float s = 1.0;
    for (int L = 0; L < 3; L++) {
      float rc = R + L_BASE[L] + 0.5 * L_THICK[L];
      vec2 ts = raySphere(hp, sun, rc);
      if (ts.y <= 0.0) continue;
      vec3 q = hp + sun * ts.y;
      vec3 n = normalize(q);
      float cov = coverOf(L, weatherAt(n));
      if (cov < 0.03) continue;
      vec3 nd = cloudRot(n, u_cloudTime * L_SPIN[L]);
      vec2 shp = layerShape(L, nd, cov);
      float dens = cloudDens(L, nd, 0.3, cov, max(fp * 3.0, 0.1), shp.x + 0.3 * shp.y); // blurred: one lookup stands for a whole column
      float slant = 1.0 / max(sunUp, 0.12);
      s *= exp(-L_SIGMA[L] * dens * shp.y * 0.55 * slant);
    }
    return mix(1.0, max(s, 0.35), vis);
  }

  // Returns premultiplied colour and coverage (alpha) of all layers along the view ray, up to tLim.
  // tMean: average distance of the cloud seen, weighted by how much each part contributes (for haze).
  vec4 cloudMarch(vec3 o, vec3 d, vec3 sun, float tLim, float ign, float pixAng, out float tMean) {
    tMean = 0.0;
    float segIn[6];
    float segOut[6];
    int segL[6];
    int ns = 0;
    for (int L = 0; L < 3; L++) {
      float r0 = R + L_BASE[L];
      float r1 = r0 + L_THICK[L];
      vec2 s1 = raySphere(o, d, r1);
      if (s1.y <= 0.0) continue;
      vec2 s0 = raySphere(o, d, r0);
      float a0 = max(s1.x, 0.0);
      // Segment A: from entering the shell down to the inner sphere (or all the way through).
      float hiA = min(min(s1.y, s0.x), tLim);
      if (hiA > a0 && ns < 6) { segIn[ns] = a0; segOut[ns] = hiA; segL[ns] = L; ns++; }
      // Segment B: after leaving the inner sphere (grazing / looking up from inside it).
      float loB = max(a0, s0.y);
      float hiB = min(s1.y, tLim);
      if (hiB > loB && ns < 6) { segIn[ns] = loB; segOut[ns] = hiB; segL[ns] = L; ns++; }
    }
    // Insertion sort by entry distance.
    for (int i = 1; i < 6; i++) {
      if (i >= ns) break;
      float ki = segIn[i]; float ko = segOut[i]; int kl = segL[i];
      int j = i - 1;
      for (int m = 0; m < 6; m++) {
        if (j < 0 || segIn[j] <= ki) break;
        segIn[j + 1] = segIn[j]; segOut[j + 1] = segOut[j]; segL[j + 1] = segL[j];
        j--;
      }
      segIn[j + 1] = ki; segOut[j + 1] = ko; segL[j + 1] = kl;
    }

    float T = 1.0;
    vec3 C = vec3(0.0);
    float mu = dot(d, sun);
    float phase = 0.85 + min(hgPhase(mu, 0.6) * 4.0 * PI * 0.12, 2.5);   // bright rims when looking toward the Sun

    for (int i = 0; i < 6; i++) {
      if (i >= ns) break;
      int L = segL[i];
      float tin = segIn[i];
      float tout = segOut[i];
      float len = tout - tin;
      if (len < 1e-4) continue;
      float fp = max(tin, 0.05) * pixAng;
      vec3 pm = o + d * (0.5 * (tin + tout));
      // Skip the segment only when the weather is clear at its ends and middle; each sample then reads its own
      // cover, which is smooth (the old single lookup per segment printed the grid cells).
      float covSeg = max(coverOf(L, weatherAt(normalize(pm))),
                         max(coverOf(L, weatherAt(normalize(o + d * tin))), coverOf(L, weatherAt(normalize(o + d * tout)))));
      if (covSeg < 0.02) continue;

      // Far/near follows the pixel footprint (smooth across the screen). Far: one position-only sample.
      // Near: steps that are fine close to the camera and grow with distance, but never fewer than about six
      // through the layer, so a cloud is never reduced to one flat slice. The per-pixel start offset turns what
      // error is left into fine grain, which blending over frames and the upscale average away.
      float farW = smoothstep(12.0, 50.0, fp);
      bool single = farW > 0.95;
      float stepMin = 0.12 * L_THICK[L];
      float fp0 = fp;
      float tcur = tin;
      float ds = len;
      for (int k = 0; k < 40; k++) {
        if (tcur >= tout) break;
        ds = single ? len : min(max(stepMin, min(tcur * 0.16, len * 0.17)), tout - tcur);
        // One step covering the whole segment: sample its middle (a random spot printed hatching from orbit).
        bool whole = ds >= tout - tin - 1e-4;
        float t = (single || whole) ? tin + 0.5 * len : tcur + ds * ign;
        tcur = single ? tout : tcur + ds;
        fp = max(fp0, ds / 12.0);   // detail finer than the step would only alias
        vec3 p = o + d * t;
        float r = length(p);
        vec3 up = p / r;
        vec3 n = cloudRot(up, u_cloudTime * L_SPIN[L]);
        float cov = coverOf(L, weatherAt(up));
        if (cov < 0.02) continue;
        vec2 shp = layerShape(L, n, cov);
        float h01 = (r - R - shp.x) / shp.y;
        // Far away a few samples must not depend on the view angle: judge by position, blend smoothly into
        // exact per-height sampling as the step count grows.
        float outside = max(-h01, h01 - 1.0);
        float allow = 1.0 - smoothstep(0.0, 0.02 + 0.6 * farW, outside);
        if (allow <= 0.0) continue;
        h01 = clamp(h01, 0.0, 1.0);
        float thickK = mix(1.0, shp.y / L_THICK[L], farW);
        float dens = cloudDens(L, n, h01, cov, fp, r - R) * allow;
        if (dens < 0.012) continue;
        float relief = smoothstep(0.05, 1.0, cloudBulk);

        // --- light ---
        float sEff = dot(up, sun) + sqrt(2.0 * (r - R) / R);        // the Sun stays visible longer up high
        float direct = smoothstep(-0.03, 0.14, sEff);
        vec3 sunCol = mix(vec3(1.0, 0.33, 0.09), vec3(1.0, 0.95, 0.87), smoothstep(0.0, 0.32, sEff));
        sunCol *= 0.30 + 0.70 * smoothstep(-0.03, 0.10, sEff);

        // Lighting changes smoothly with distance: self-shadowing taps up close, a single sunward tap far away.
        float wN = 1.0 - smoothstep(2.5, 14.0, fp);
        float Tn = 1.0;
        float Tf = 1.0;
        if (wN > 0.0) {
          float ld = 0.0;
          for (int j = 1; j <= 2; j++) {
            vec3 pl = p + sun * (0.7 * float(j) * float(j));
            float rl = length(pl);
            float hl = (rl - R - shp.x) / shp.y;
            if (hl > 1.0 || hl < 0.0) continue;
            ld += cloudDens(L, cloudRot(pl / rl, u_cloudTime * L_SPIN[L]), hl, cov, max(fp * 2.0, 0.15), rl - R);
          }
          Tn = 0.16 + 0.84 * exp(-L_SIGMA[L] * ld * 0.55);
        }
        if (wN < 1.0) {
          vec3 tang = sun - up * dot(sun, up);
          float tl = length(tang);
          float dN = 0.0;
          if (tl > 1e-3) {
            vec3 un = normalize(up + (tang / tl) * (max(3.0, fp * 1.6) / R));
            dN = cloudDens(L, cloudRot(un, u_cloudTime * L_SPIN[L]), h01, cov, fp, shp.x + h01 * shp.y);
          }
          Tf = (0.42 + 0.58 * exp(-1.8 * dN)) * mix(0.85, 1.0, h01);
        }
        float Tl = mix(Tf, Tn, wN);
        vec3 skyAmb = vec3(0.54, 0.63, 0.80) * mix(0.35, 1.0, h01);
        float ambK = 0.015 + 0.985 * smoothstep(-0.28, 0.12, sEff);
        vec3 lit = sunCol * Tl * direct * phase * mix(0.62, 1.10, relief) + skyAmb * ambK * 0.34;
        lit *= mix(0.86, 1.0, smoothstep(0.0, 0.5, h01));            // slightly dim cloud bellies

        float a = 1.0 - exp(-L_SIGMA[L] * dens * ds * thickK);
        C += T * a * lit;
        tMean += T * a * t;
        T *= 1.0 - a;
        if (T < 0.04) break;
      }
      if (T < 0.04) break;
    }
    tMean /= max(1.0 - T, 1e-4);
    return vec4(C, 1.0 - T);
  }
`;
