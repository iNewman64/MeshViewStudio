// Generates MeshView Studio's bundled sample models and deterministic test fixtures.
// Run `node scripts/generate-fixtures.mjs --big` to additionally generate the ~1M-triangle
// benchmark grid in .benchmark-cache/ (ignored by git, not bundled).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samplesDir = path.join(root, 'public', 'samples');
const fixturesDir = path.join(root, 'tests', 'fixtures');
const cacheDir = path.join(root, '.benchmark-cache');
for (const d of [samplesDir, fixturesDir, cacheDir]) fs.mkdirSync(d, { recursive: true });
const wantBig = process.argv.includes('--big');

function fmt(n, digits = 10) {
  return Number(n).toFixed(digits);
}

// ── 1. Torus knot sample: closed smooth quad tube ─────────────────────────────
function generateTorusKnot() {
  const U = 256;
  const V = 28;
  const p = 2;
  const q = 3;
  const R = 2.05;
  const tube = 0.68;
  const curve = (u) => {
    const r = R + tube * Math.cos(q * u);
    return [r * Math.cos(p * u), r * Math.sin(p * u), tube * Math.sin(q * u)];
  };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const verts = [];
  for (let i = 0; i < U; i++) {
    const u = (i / U) * Math.PI * 2;
    const eps = 1e-5;
    const c = curve(u);
    const cp = curve(u + eps);
    const cm = curve(u - eps);
    const d1 = norm(sub(cp, cm));
    // Numerically stable Frenet frame using centered derivatives.
    const der2 = [
      (cp[0] - 2 * c[0] + cm[0]) / (eps * eps),
      (cp[1] - 2 * c[1] + cm[1]) / (eps * eps),
      (cp[2] - 2 * c[2] + cm[2]) / (eps * eps),
    ];
    let B = norm(cross(d1, der2));
    if (!Number.isFinite(B[0])) B = [0, 0, 1];
    const N = norm(cross(B, d1));
    for (let j = 0; j < V; j++) {
      const v = (j / V) * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      verts.push([
        c[0] + tube * (cv * N[0] + sv * B[0]),
        c[1] + tube * (cv * N[1] + sv * B[1]),
        c[2] + tube * (cv * N[2] + sv * B[2]),
      ]);
    }
  }
  const lines = [
    '# Torus Knot — bundled procedural sample for MeshView Studio',
    '# (p=2, q=3) smooth quad tube · 7,168 vertices · 7,168 quads / 14,336 triangles',
    'o Torus Knot Surface',
    'g smooth-tube',
    'usemtl clay',
  ];
  for (const v of verts) lines.push(`v ${fmt(v[0])} ${fmt(v[1])} ${fmt(v[2])}`);
  for (let i = 0; i < U; i++) {
    const ni = (i + 1) % U;
    for (let j = 0; j < V; j++) {
      const nj = (j + 1) % V;
      const a = i * V + j + 1;
      const b = ni * V + j + 1;
      const c = ni * V + nj + 1;
      const d = i * V + nj + 1;
      // Reversed winding in v gives outward-facing normals.
      lines.push(`f ${a} ${d} ${c} ${b}`);
    }
  }
  return lines.join('\n') + '\n';
}

// ── 2. Two triangles 1e-8 apart, translated to a huge world coordinate ─────────
function generateThinSheets() {
  return [
    '# Two congruent triangle sheets separated by exactly 1e-8 along Z.',
    '# World XY around (+1e9, -1e9); upper sheet faces +Z, lower sheet faces +Z.',
    'o Thin-Sheet-Lower',
    'g lower-1e-0',
    'usemtl lower',
    'v 1000000000.0000000000 -1000000000.0000000000 0.0000000000',
    'v 1000000001.0000000000 -1000000000.0000000000 0.0000000000',
    'v 1000000000.0000000000 -999999999.0000000000 0.0000000000',
    'f 1 2 3',
    'o Thin-Sheet-Upper',
    'g upper-1e-8',
    'usemtl upper',
    'v 1000000000.0000000000 -1000000000.0000000000 0.0000000100',
    'v 1000000000.0000000000 -999999999.0000000000 0.0000000100',
    'v 1000000001.0000000000 -1000000000.0000000000 0.0000000100',
    'f 4 6 5',
    '',
  ].join('\n');
}

// ── 3. Mixed primitives: concave n-gon, negative refs, polyline, points ────────
function generateMixedPrimitives() {
  return [
    '# Mixed primitives: concave 8-gon, polyline (including negative refs) and points.',
    '# Vertex colours exercise the OBJ v x y z r g b extension.',
    'o Concave-NGon',
    'g surface',
    'usemtl warm-clay',
    'v 0.0000000000 0.0000000000 0.0000000000 0.93 0.83 0.66',
    'v 2.4000000000 0.0000000000 0.0000000000 0.90 0.79 0.62',
    'v 2.4000000000 0.9000000000 0.0000000000 0.86 0.75 0.59',
    'v 1.3500000000 0.9000000000 0.0000000000 0.82 0.72 0.57',
    'v 1.3500000000 1.8500000000 0.0000000000 0.86 0.75 0.59',
    'v 2.4000000000 1.8500000000 0.0000000000 0.90 0.79 0.62',
    'v 2.4000000000 2.7500000000 0.0000000000 0.93 0.83 0.66',
    'v 0.0000000000 2.7500000000 0.0000000000 0.96 0.87 0.71',
    'vt 0 0',
    'vn 0 0 1',
    's 1',
    'f 1/1/1 2/1/1 3/1/1 4/1/1 5/1/1 6/1/1 7/1/1 8/1/1',
    'o Guide-Lines',
    'g guides',
    'usemtl guide-orange',
    'v 0.0000000000 0.0000000000 0.1800000000 1.00 0.71 0.36',
    'v 2.4000000000 0.0000000000 0.1800000000 1.00 0.71 0.36',
    'v 2.4000000000 2.7500000000 0.1800000000 1.00 0.71 0.36',
    'v 0.0000000000 2.7500000000 0.1800000000 1.00 0.71 0.36',
    'l 9 10 11 12 9',
    'l 9 11',
    'l -9 -7',
    'o Sample-Points',
    'g points',
    'usemtl point-cyan',
    'p 1 2 3 4 5 6 7 8',
    'p 9 10 11 12',
    '',
  ].join('\n');
}

// ── 4. Precision tetrahedron: huge XY offsets, micrometre features ────────────
function generatePrecisionTetra() {
  const ox = 123456789.123456789;
  const oy = -98765432.123456789;
  const oz = 0.0000123456;
  const pts = [
    [ox, oy, oz],
    [ox + 1.0, oy + 0.0000000001, oz + 0.0000000025],
    [ox + 0.0000000123, oy + 1.0, oz + 0.0000000001],
    [ox + 0.5, oy + 0.5, oz + 0.8660254038],
  ];
  const faces = [[1, 2, 3], [1, 4, 2], [2, 4, 3], [3, 4, 1]];
  const lines = [
    '# Precision tetrahedron: large XY offsets + 1e-10-scale Z perturbations.',
    'o Precision-Tetra',
    'g high-precision',
    'usemtl cyan-glass',
  ];
  for (const [x, y, z] of pts) lines.push(`v ${fmt(x)} ${fmt(y)} ${fmt(z)}`);
  for (const [a, b, c] of faces) lines.push(`f ${b} ${a} ${c}`);
  return lines.join('\n') + '\n';
}

// ── 5. One-million-triangle benchmark grid (not bundled) ──────────────────────
function generateMillionGrid(filePath) {
  const cells = 708; // 708 * 708 quads = 501,264 quads = 1,002,528 triangles
  const n = cells + 1;
  const fd = fs.openSync(filePath, 'w');
  let buffer = '';
  const flush = () => {
    if (buffer.length > 0) {
      fs.writeSync(fd, buffer);
      buffer = '';
    }
  };
  const w = (s) => {
    buffer += s;
    if (buffer.length > 1 << 20) flush();
  };
  w('# MeshView benchmark terrain · 501,264 quads / 1,002,528 triangles\n');
  w('o Benchmark-Terrain\n');
  w('g terrain-grid\n');
  for (let y = 0; y < n; y++) {
    const fy = y / cells;
    for (let x = 0; x < n; x++) {
      const fx = x / cells;
      const px = fx * 12 - 6;
      const py = fy * 12 - 6;
      const z =
        0.22 * Math.sin(px * 0.55) * Math.cos(py * 0.5) +
        0.1 * Math.sin(px * 1.7 + py * 1.1) +
        0.05 * Math.cos(px * 3.1 - py * 2.3) +
        0.035 * Math.sin(px * 6.2 + py * 5.3);
      w(`v ${px.toFixed(6)} ${py.toFixed(6)} ${z.toFixed(6)}\n`);
    }
  }
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const a = y * n + x + 1;
      const b = a + 1;
      const d = a + n;
      const c = d + 1;
      w(`f ${a} ${d} ${c} ${b}\n`);
    }
  }
  flush();
  fs.closeSync(fd);
}

function write(file, content) {
  fs.writeFileSync(file, content, 'utf8');
  return content.length;
}

function generateBackfacePair() {
  return [
    '# Two triangles at z = 0 viewed from +Z: left has CCW (+Z) winding, right is reversed.',
    'o front-face',
    'v -1.55 -0.80 0.0',
    'v -0.25 -0.80 0.0',
    'v -0.90  0.80 0.0',
    'o back-face',
    'v 0.25 -0.80 0.0',
    'v 1.55 -0.80 0.0',
    'v 0.90  0.80 0.0',
    'g front-face',
    'f 1 2 3',
    'g back-face',
    'f 4 6 5',
    '',
  ].join('\n');
}

const knot = generateTorusKnot();
write(path.join(samplesDir, 'torus-knot.obj'), knot);
const thin = generateThinSheets();
write(path.join(samplesDir, 'thin-sheets-1e-8.obj'), thin);
write(path.join(fixturesDir, 'thin-sheets-1e-8.obj'), thin);
const mixed = generateMixedPrimitives();
write(path.join(samplesDir, 'mixed-primitives.obj'), mixed);
write(path.join(fixturesDir, 'mixed-primitives.obj'), mixed);
const tetra = generatePrecisionTetra();
write(path.join(samplesDir, 'precision-tetra.obj'), tetra);
write(path.join(fixturesDir, 'precision-tetra.obj'), tetra);
write(path.join(fixturesDir, 'backface-pair.obj'), generateBackfacePair());
write(
  path.join(fixturesDir, 'edge-cases.obj'),
  [
    '# parser edge cases fixture',
    'v -2 0 0 1 0 0',
    'v 0 2 0 0 1 0',
    'v 2 0 0 0 0 1',
    'v 0 -2 0 1 1 0',
    'v 0 0 2 1 0 1',
    'v 0 0 -2 0 1 1',
    'o mixed',
    'f -6 -5 -4 -3',
    'f 1 5 2',
    'f 2 5 3',
    'l -6 -2 -1',
    'p 4 5 6',
    '',
  ].join('\n'),
);

console.log(`sample: torus-knot.obj (${(knot.length / 1024).toFixed(1)} KB)`);
console.log(`sample: thin-sheets-1e-8.obj (${(thin.length / 1024).toFixed(1)} KB)`);
console.log(`sample: mixed-primitives.obj (${(mixed.length / 1024).toFixed(1)} KB)`);
console.log(`sample: precision-tetra.obj (${(tetra.length / 1024).toFixed(1)} KB)`);

if (wantBig) {
  const big = path.join(cacheDir, 'million-grid.obj');
  const t0 = Date.now();
  generateMillionGrid(big);
  console.log(`benchmark: ${big} (${(fs.statSync(big).size / 1048576).toFixed(1)} MB) in ${Date.now() - t0} ms`);
} else {
  console.log('benchmark grid skipped — pass --big to generate .benchmark-cache/million-grid.obj');
}
