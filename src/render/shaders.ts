const POSITION_CHUNK = `
layout(location = 0) in vec3 aPosHi;
layout(location = 1) in vec3 aPosLo;
uniform mat3 uViewRotHi;
uniform mat3 uViewRotLo;
uniform vec3 uTransHi;
uniform vec3 uTransLo;
uniform mat4 uProj;

vec2 dsTwoSum(float a, float b) {
  float s = a + b;
  float bb = s - a;
  float e = (a - (s - bb)) + (b - bb);
  return vec2(s, e);
}
vec2 dsSplit(float a) {
  float c = 4097.0 * a;
  float hi = c - (c - a);
  return vec2(hi, a - hi);
}
vec2 dsTwoProd(float a, float b) {
  float p = a * b;
  vec2 as = dsSplit(a);
  vec2 bs = dsSplit(b);
  float e = ((as.x * bs.x - p) + as.x * bs.y + as.y * bs.x) + as.y * bs.y;
  return vec2(p, e);
}
void dsAddProduct(inout vec2 acc, float a, float b) {
  vec2 p = dsTwoProd(a, b);
  vec2 s = dsTwoSum(acc.x, p.x);
  acc = vec2(s.x, s.y + p.y + acc.y);
}
void dsAddColumn(inout vec2 x, inout vec2 y, inout vec2 z, vec3 rh, vec3 rl, float ph, float pl) {
  dsAddProduct(x, rh.x, ph); dsAddProduct(y, rh.y, ph); dsAddProduct(z, rh.z, ph);
  dsAddProduct(x, rl.x, ph); dsAddProduct(y, rl.y, ph); dsAddProduct(z, rl.z, ph);
  dsAddProduct(x, rh.x, pl); dsAddProduct(y, rh.y, pl); dsAddProduct(z, rh.z, pl);
}
vec3 transformPosition(vec3 hi, vec3 lo) {
  // Matrix * (position high + position low) + (translation high + translation low), evaluated
  // in float-float (double-single) arithmetic with Dekker products before the final rounding.
  // A plain "rot * hi + translation" loses ~1e-7 relative bits during cancellation and becomes
  // visible as a multi-pixel drift once the camera zooms into a 1e-8 layer.
  vec2 ax = vec2(uTransHi.x, uTransLo.x);
  vec2 ay = vec2(uTransHi.y, uTransLo.y);
  vec2 az = vec2(uTransHi.z, uTransLo.z);
  dsAddColumn(ax, ay, az, uViewRotHi[0], uViewRotLo[0], hi.x, lo.x);
  dsAddColumn(ax, ay, az, uViewRotHi[1], uViewRotLo[1], hi.y, lo.y);
  dsAddColumn(ax, ay, az, uViewRotHi[2], uViewRotLo[2], hi.z, lo.z);
  return vec3(ax.x + ax.y, ay.x + ay.y, az.x + az.y);
}
vec3 viewPosition() { return transformPosition(aPosHi, aPosLo); }
`;

export const BACKGROUND_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const BACKGROUND_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uBgCenter;
uniform vec3 uBgMid;
uniform vec3 uBgEdge;
out vec4 fragColor;
void main() {
  vec2 q = (vUv - vec2(0.5, 0.46)) * vec2(1.0, 0.92);
  float r = length(q) * 1.38;
  vec3 c = mix(uBgCenter, uBgMid, smoothstep(0.0, 0.5, r));
  c = mix(c, uBgEdge, smoothstep(0.42, 0.95, r));
  // Extremely subtle dithering avoids visible banding in dark workspace gradients.
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) / 255.0;
  fragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

function surfaceVertexSource(smooth: boolean): string {
  return `#version 300 es
precision highp float;
${POSITION_CHUNK}
layout(location = 2) in vec3 aNormal;
layout(location = 3) in vec3 aColor;
out vec3 vViewPos;
${smooth ? 'out vec3 vNormal;' : ''}
out vec3 vColor;
void main() {
  vec3 vp = viewPosition();
  vViewPos = vp;
  vColor = aColor;
  ${smooth ? 'vNormal = uViewRotHi * aNormal;' : ''}
  gl_Position = uProj * vec4(vp, 1.0);
}`;
}

function surfaceFragmentSource(smooth: boolean): string {
  return `#version 300 es
precision highp float;
in vec3 vViewPos;
${smooth ? 'in vec3 vNormal;' : ''}
in vec3 vColor;
uniform vec3 uBaseColor;
uniform float uBacklight;
out vec4 fragColor;

void main() {
  vec3 N;
  ${smooth ? 'N = normalize(vNormal);' : 'N = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));'}
  if (!(dot(N, N) > 0.25)) N = vec3(0.0, 0.0, 1.0);
  // Two-sided lighting: always orient the shading normal towards the camera. This prevents
  // reversed faces from becoming unreadably dark while gl_FrontFacing still distinguishes them.
  if (N.z < 0.0) N = -N;
  vec3 V = normalize(-vViewPos);
  vec3 L1 = normalize(vec3(-0.40, 0.62, 0.67));
  vec3 L2 = normalize(vec3(0.58, -0.38, 0.55));
  vec3 base = pow(max(uBaseColor, vec3(0.002)), vec3(2.2)) *
              pow(max(vColor, vec3(0.002)), vec3(2.2));
  float d1 = max(dot(N, L1), 0.0);
  float d2 = max(dot(N, L2), 0.0);
  float wrap = dot(N, L1) * 0.5 + 0.5;
  float hemi = 0.5 + 0.5 * N.y;
  vec3 ambient = mix(vec3(0.070, 0.080, 0.105), vec3(0.175, 0.195, 0.235), hemi);
  vec3 col = base * (ambient + vec3(1.0, 0.93, 0.83) * d1 * 0.90 +
                     vec3(0.32, 0.44, 0.62) * d2 * 0.24 + vec3(0.03) * wrap * wrap);
  vec3 H = normalize(L1 + V);
  float specPower = ${smooth ? '52.0' : '26.0'};
  float spec = pow(max(dot(N, H), 0.0), specPower) * (0.085 + 0.115 * dot(base, vec3(0.333)));
  col += vec3(1.0, 0.95, 0.86) * spec * (0.3 + 0.7 * d1);
  float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
  col += vec3(0.16, 0.25, 0.36) * rim * 0.30;
  if (!gl_FrontFacing) {
    if (uBacklight > 0.5) {
      // Backlight is deliberately only a dim, cool fill: reversed faces stay readable and
      // keep their silhouette, but are unmistakably darker than normally lit front faces.
      float backLuma = dot(base, vec3(0.30, 0.50, 0.20));
      float backShade = 0.13 + 0.11 * d2 + 0.06 * hemi;
      col = vec3(backLuma) * backShade * vec3(0.62, 0.86, 1.12);
      col += base * vec3(0.010, 0.018, 0.030) + vec3(0.045, 0.070, 0.10) * rim * 0.32;
    } else {
      // With backlight disabled a reversed face should nearly vanish into the background.
      col = base * 0.004 + vec3(0.00020, 0.00028, 0.00042);
    }
  }
  // Gentle per-channel shoulder keeps saturation and mid-tone contrast intact.
  float peak = max(col.r, max(col.g, col.b));
  col = col / (1.0 + peak * 0.20);
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
  fragColor = vec4(col, 1.0);
}`;
}

export const FLAT_VS = surfaceVertexSource(false);
export const FLAT_FS = surfaceFragmentSource(false);
export const SMOOTH_VS = surfaceVertexSource(true);
export const SMOOTH_FS = surfaceFragmentSource(true);

export const DEPTH_VS = `#version 300 es
precision highp float;
${POSITION_CHUNK}
void main() {
  gl_Position = uProj * vec4(viewPosition(), 1.0);
}`;

export const DEPTH_FS = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() { fragColor = vec4(0.0); }`;

export const WIRE_VS = `#version 300 es
precision highp float;
${POSITION_CHUNK}
void main() {
  gl_Position = uProj * vec4(viewPosition(), 1.0);
}`;

// One strip per highlighted segment. Wide GL_LINES are not portable on ANGLE.
// Clip in homogeneous space before computing the screen-space perpendicular.
export const STROKE_VS = `#version 300 es
precision highp float;
${POSITION_CHUNK}
layout(location = 2) in vec3 bPosHi;
layout(location = 3) in vec3 bPosLo;
uniform vec2 uViewport;
uniform float uWidth;
void main() {
  vec4 a = uProj * vec4(viewPosition(), 1.0);
  vec4 b = uProj * vec4(transformPosition(bPosHi, bPosLo), 1.0);
  float da = a.z + a.w, db = b.z + b.w;
  if (max(da, db) < 0.0) {
    gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
    return;
  }
  if (da < 0.0) a = mix(a, b, da / (da - db));
  if (db < 0.0) b = mix(b, a, db / (db - da));
  vec2 d = (b.xy / b.w - a.xy / a.w) * uViewport;
  vec2 normal = vec2(-d.y, d.x) / max(length(d), 0.00001);
  vec4 p = gl_VertexID < 2 ? a : b;
  float side = gl_VertexID % 2 == 0 ? -1.0 : 1.0;
  p.xy += side * normal * uWidth * p.w / uViewport;
  gl_Position = p;
}`;

export const WIRE_FS = `#version 300 es
precision highp float;
uniform vec4 uColor;
out vec4 fragColor;
void main() { fragColor = uColor; }`;

export const POINT_VS = `#version 300 es
precision highp float;
${POSITION_CHUNK}
uniform float uPointSize;
uniform float uDepthBias;
void main() {
  vec4 clip = uProj * vec4(viewPosition(), 1.0);
  clip.z -= uDepthBias * clip.w;
  gl_Position = clip;
  gl_PointSize = uPointSize;
}`;

export const POINT_FS = `#version 300 es
precision highp float;
uniform vec4 uColor;
out vec4 fragColor;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float a = smoothstep(1.0, 0.72, r);
  // Soft upper-left highlight makes tiny point marks easier to locate at high DPI.
  float gloss = clamp(1.0 - length(p - vec2(-0.28, 0.28)) * 1.2, 0.0, 1.0);
  vec3 c = mix(uColor.rgb, vec3(1.0), gloss * 0.30);
  fragColor = vec4(c, uColor.a * a);
}`;

export const GRID_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat3 uViewRot;
uniform vec3 uOffsetHi;
uniform vec3 uOffsetLo;
uniform mat4 uProj;
out vec4 vColor;
void main() {
  vec3 vp = uViewRot * aPos + uOffsetHi;
  vp += uOffsetLo;
  gl_Position = uProj * vec4(vp, 1.0);
  vColor = aColor;
}`;

export const GRID_FS = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 fragColor;
void main() { fragColor = vColor; }`;
