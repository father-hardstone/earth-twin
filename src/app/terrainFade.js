import * as Cesium from 'cesium';

/**
 * Fades map detail in and out. Cesium swaps a terrain or imagery tile for its sharper (or coarser) neighbour in one
 * frame, which reads as popping and flicker. For a short while after tiles change, each pixel of ground is blended with
 * what the previous frame showed at the same spot, so the change dissolves instead. It runs on the bare scene, before
 * the atmosphere and clouds, so those are never smeared; at rest it does nothing.
 */
const FADE_MS = 450; // how long after the last tile change the blending stays on
const SHARE_NEW = 0.14; // share of the new frame while blending: about a third of a second to arrive
const OFF_BELOW_M = 3000; // near the sea the waves move by themselves and would smear

const SHADER = `
  uniform sampler2D colorTexture;
  uniform sampler2D depthTexture;
  uniform sampler2D u_history;
  uniform float u_share;        // of the new frame; 1 = no blending
  uniform vec3 u_camMove;       // camera movement since the last frame, metres
  uniform mat4 u_prevViewProj;  // last frame's projection * view rotation
  in vec2 v_textureCoordinates;

  // Catmull-Rom lookup: the history is read between its pixels on every moving frame, and plain linear filtering would
  // soften it a little each time until the ground looked smeared.
  vec4 history(vec2 uv) {
    vec2 size = vec2(textureSize(u_history, 0));
    vec2 at = uv * size;
    vec2 c = floor(at - 0.5) + 0.5;
    vec2 f = at - c;
    vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    vec2 w3 = f * f * (-0.5 + 0.5 * f);
    vec2 w12 = w1 + w2;
    vec2 p0 = (c - 1.0) / size;
    vec2 p12 = (c + w2 / w12) / size;
    vec2 p3 = (c + 2.0) / size;
    vec4 sum = texture(u_history, vec2(p12.x, p0.y)) * (w12.x * w0.y)
             + texture(u_history, vec2(p0.x, p12.y)) * (w0.x * w12.y)
             + texture(u_history, vec2(p12.x, p12.y)) * (w12.x * w12.y)
             + texture(u_history, vec2(p3.x, p12.y)) * (w3.x * w12.y)
             + texture(u_history, vec2(p12.x, p3.y)) * (w12.x * w3.y);
    float total = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
    return clamp(sum / total, 0.0, 1.0);
  }

  void main() {
    vec4 now = texture(colorTexture, v_textureCoordinates);
    out_FragColor = now;
    if (u_share > 0.999) return;
    float depth = texture(depthTexture, v_textureCoordinates).r;
    if (depth > 0.99999) return; // sky
    vec4 e = czm_windowToEyeCoordinates(vec4(gl_FragCoord.xy, 0.5, 1.0));
    vec3 dir = normalize(e.xyz / e.w);
    #ifdef LOG_DEPTH
      float along = exp2(depth * czm_log2FarDepthFromNearPlusOne) - 1.0 + czm_currentFrustum.x;
      float dist = along / max(-dir.z, 1e-4);
    #else
      vec4 p = czm_windowToEyeCoordinates(vec4(gl_FragCoord.xy, depth, 1.0));
      float dist = length(p.xyz / p.w);
    #endif
    // Where this piece of ground was on screen a frame ago.
    vec3 rel = (czm_inverseView * vec4(dir * dist, 0.0)).xyz;
    vec4 clip = u_prevViewProj * vec4(rel + u_camMove, 1.0);
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (clip.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return;
    // Fast movement hides a tile swap by itself, so lean on the new frame there.
    float moved = length((uv - v_textureCoordinates) * vec2(textureSize(colorTexture, 0))); // pixels this frame
    float share = max(u_share, 0.45 * smoothstep(1.0, 12.0, moved));
    out_FragColor = mix(history(uv), now, share);
  }
`;

/** Add before the other post-process stages. */
export function addTerrainFade(viewer) {
  const scene = viewer.scene;
  const context = scene.context;
  const gl = context._gl;
  if (!gl.blitFramebuffer) return { destroy() {} };

  const prevCam = new Cesium.Cartesian3();
  const move = new Cesium.Cartesian3();
  const viewProj = Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
  let history = null;
  let readFb = null;
  let drawFb = null;
  let blank = null;
  let changedAt = -Infinity;
  let share = 1;
  let queue = 0;
  let detail = scene.globe.maximumScreenSpaceError;

  const removeProgress = scene.globe.tileLoadProgressEvent.addEventListener((length) => {
    if (length < queue) changedAt = performance.now(); // a tile arrived
    queue = length;
  });
  const removePre = scene.preRender.addEventListener(() => {
    const now = performance.now();
    // A change of wanted detail swaps tiles that are already in memory, with nothing loading.
    if (Math.abs(scene.globe.maximumScreenSpaceError - detail) > 0.08) {
      detail = scene.globe.maximumScreenSpaceError;
      changedAt = now;
    }
    const height = scene.camera.positionCartographic?.height ?? 0;
    const on = history && now - changedAt < FADE_MS && height > OFF_BELOW_M && !scene.capturingPicture;
    share = on ? SHARE_NEW : 1;
  });

  const texture = (width, height) =>
    new Cesium.Texture({
      context,
      width,
      height,
      pixelFormat: Cesium.PixelFormat.RGBA,
      pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
      sampler: new Cesium.Sampler({
        wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE,
        wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
        minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
        magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR
      })
    });

  const stage = new Cesium.PostProcessStage({
    name: 'terrain-fade',
    fragmentShader: SHADER,
    uniforms: {
      u_history: () => history || (blank ??= texture(1, 1)),
      u_share: () => share,
      u_camMove: () => Cesium.Cartesian3.subtract(scene.camera.positionWC, prevCam, move),
      u_prevViewProj: () => viewProj
    }
  });

  // Keep this frame for the next one. Right after the stage has drawn: later stages reuse its buffer.
  const execute = stage.execute;
  stage.execute = function (...args) {
    execute.apply(this, args);
    if (scene.capturingPicture) {
      history?.destroy(); // not needed for a still picture, and at 8K it is a lot of memory
      history = null;
      return;
    }
    const out = stage.outputTexture;
    if (!out) return;
    if (!history || history.width !== out.width || history.height !== out.height) {
      history?.destroy();
      history = texture(out.width, out.height);
    }
    readFb ??= gl.createFramebuffer();
    drawFb ??= gl.createFramebuffer();
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    if (scissor) gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFb);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out._texture, 0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFb);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, history._texture, 0);
    gl.blitFramebuffer(0, 0, out.width, out.height, 0, 0, out.width, out.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    context._currentFramebuffer = undefined;
    if (scissor) gl.enable(gl.SCISSOR_TEST);

    Cesium.Cartesian3.clone(scene.camera.positionWC, prevCam);
    const rotation = Cesium.Matrix4.getMatrix3(scene.camera.viewMatrix, new Cesium.Matrix3());
    Cesium.Matrix4.multiply(
      scene.camera.frustum.projectionMatrix,
      Cesium.Matrix4.fromRotationTranslation(rotation, Cesium.Cartesian3.ZERO, new Cesium.Matrix4()),
      viewProj
    );
  };

  scene.postProcessStages.add(stage);

  return {
    destroy() {
      removeProgress();
      removePre();
      scene.postProcessStages.remove(stage);
      history?.destroy();
      blank?.destroy();
      if (readFb) gl.deleteFramebuffer(readFb);
      if (drawFb) gl.deleteFramebuffer(drawFb);
    }
  };
}
