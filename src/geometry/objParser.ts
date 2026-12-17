import type { MeshBuffers, ObjectStat, ParseStats } from '../types';
import { computePolygonNormal, makeNormalScratch, type PolygonNormal } from './objGeometry';

class Float64Buffer {
  data: Float64Array;
  length = 0;
  constructor(capacity = 4096) {
    this.data = new Float64Array(capacity);
  }
  ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.data.length) return;
    let cap = this.data.length || 16;
    while (cap < needed) cap *= 2;
    const next = new Float64Array(cap);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(a: number): void {
    this.ensure(1);
    this.data[this.length++] = a;
  }
  push3(a: number, b: number, c: number): void {
    this.ensure(3);
    const d = this.data;
    const i = this.length;
    d[i] = a;
    d[i + 1] = b;
    d[i + 2] = c;
    this.length = i + 3;
  }
  toArray(): Float64Array {
    return this.data.slice(0, this.length);
  }
}

class Float32Buffer {
  data: Float32Array;
  length = 0;
  constructor(capacity = 4096) {
    this.data = new Float32Array(capacity);
  }
  ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.data.length) return;
    let cap = this.data.length || 16;
    while (cap < needed) cap *= 2;
    const next = new Float32Array(cap);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push3(a: number, b: number, c: number): void {
    this.ensure(3);
    const d = this.data;
    const i = this.length;
    d[i] = a;
    d[i + 1] = b;
    d[i + 2] = c;
    this.length = i + 3;
  }
  toArray(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

class Uint32Buffer {
  data: Uint32Array;
  length = 0;
  constructor(capacity = 4096) {
    this.data = new Uint32Array(capacity);
  }
  ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.data.length) return;
    let cap = this.data.length || 16;
    while (cap < needed) cap *= 2;
    const next = new Uint32Array(cap);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(a: number): void {
    this.ensure(1);
    this.data[this.length++] = a;
  }
  push2(a: number, b: number): void {
    this.ensure(2);
    const d = this.data;
    const i = this.length;
    d[i] = a;
    d[i + 1] = b;
    this.length = i + 2;
  }
  push3(a: number, b: number, c: number): void {
    this.ensure(3);
    const d = this.data;
    const i = this.length;
    d[i] = a;
    d[i + 1] = b;
    d[i + 2] = c;
    this.length = i + 3;
  }
  toArray(): Uint32Array {
    return this.data.slice(0, this.length);
  }
}

const textDecoder = new TextDecoder('utf-8');
let gbDecoder: TextDecoder | null = null;
try {
  gbDecoder = new TextDecoder('gb18030');
} catch {
  gbDecoder = null;
}

const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

function trimAscii(bytes: Uint8Array, start: number, end: number): [number, number] {
  while (start < end && (bytes[start] === 32 || bytes[start] === 9 || bytes[start] === 13)) start++;
  while (end > start && (bytes[end - 1] === 32 || bytes[end - 1] === 9 || bytes[end - 1] === 13)) end--;
  return [start, end];
}

function decodeName(bytes: Uint8Array, start: number, end: number): string {
  const [s, e] = trimAscii(bytes, start, end);
  if (e <= s) return '';
  try {
    return utf8Fatal.decode(bytes.subarray(s, e));
  } catch {
    if (gbDecoder) {
      try {
        return gbDecoder.decode(bytes.subarray(s, e));
      } catch {
        /* fall through */
      }
    }
    return textDecoder.decode(bytes.subarray(s, e));
  }
}

function isWhitespace(c: number): boolean {
  return c === 32 || c === 9 || c === 13 || c === 11 || c === 12;
}

const MAX_EAR_VERTICES = 256;

/**
 * Wavefront OBJ parser. Designed for very large ASCII files:
 *  - scans UTF-8 bytes directly (no giant intermediate string)
 *  - supports polygons of arbitrary size, negative / mixed refs, groups, polylines and points
 *  - triangulates concave n-gons with ear clipping (fan fallback for pathological n-gons)
 *  - accumulates area-weighted vertex normals for smooth shading
 *  - keeps every coordinate in Float64
 */
export function parseObj(
  input: ArrayBuffer | Uint8Array,
  onProgress?: (progress: number) => void,
): MeshBuffers {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const len = bytes.length;

  const positions = new Float64Buffer(Math.max(4096, Math.min(2_000_000, Math.floor(len / 32) + 16) * 3));
  const colors = new Float32Buffer(4096);
  const normalAcc = new Float64Buffer(4096);
  const polygonOffsets = new Uint32Buffer(4096);
  const polygonVertices = new Uint32Buffer(8192);
  const triangleIndices = new Uint32Buffer(8192);
  const triangleFace = new Uint32Buffer(4096);
  const lineSegments = new Uint32Buffer(1024);
  const points = new Uint32Buffer(1024);
  polygonOffsets.push(0);

  let vertexCount = 0;
  let faceCount = 0;
  let triangleCount = 0;
  let lineRecordCount = 0;
  let lineSegmentCount = 0;
  let pointCount = 0;
  let polygonsOver3 = 0;
  let maxFaceVertices = 0;
  // The app historically treats meshes without an `s` record as smooth. Honour an
  // explicit `s off` (or `s 0`) so flat polygon exports render as flat polygon faces.
  let smoothShading = true;
  let warnings = 0;
  let hasColors = false;
  let inferredPoints = false;
  let materialFaceCount = 0;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const objects: ObjectStat[] = [];
  const objectIndex = new Map<string, number>();
  const materialIndex = new Map<string, number>();
  const materials: string[] = [];
  let currentObject = -1;
  let currentMaterial = '';
  let currentMaterialFaces = 0;

  let cornerScratch = new Uint32Array(64);
  let ear2d = new Float64Array(64 * 2);
  let earPrev = new Int32Array(64);
  let earNext = new Int32Array(64);
  const normalScratch = makeNormalScratch();

  let scanPos = 0;
  let scanOk = false;
  /** Logical line used by numeric readers. It differs from the file buffer only when a
   *  logical line was assembled from a backslash continuation. */
  let scanBytes = bytes;

  function ensureCornerCapacity(n: number): void {
    if (n <= cornerScratch.length) return;
    let cap = cornerScratch.length;
    while (cap < n) cap *= 2;
    cornerScratch = new Uint32Array(cap);
  }

  function ensureEarCapacity(n: number): void {
    if (n <= earPrev.length) return;
    let cap = earPrev.length;
    while (cap < n) cap *= 2;
    ear2d = new Float64Array(cap * 2);
    earPrev = new Int32Array(cap);
    earNext = new Int32Array(cap);
  }

  function addObject(name: string, createIfMissing: boolean): number {
    const key = name || '默认对象';
    const existing = objectIndex.get(key);
    if (existing !== undefined) return existing;
    if (!createIfMissing) return -1;
    const idx = objects.length;
    objects.push({ name: key, faces: 0, triangles: 0, lines: 0, points: 0 });
    objectIndex.set(key, idx);
    return idx;
  }

  function ensureCurrentObject(): ObjectStat {
    if (currentObject < 0) currentObject = addObject('默认对象', true);
    return objects[currentObject];
  }

  /** Parses a floating point token, falling back to the engine's correctly-rounded parser
   *  for mantissas with more than 15 significant digits. */
  function readDouble(pos: number, end: number): number {
    const sb = scanBytes;
    let q = pos;
    while (q < end && isWhitespace(sb[q])) q++;
    const tokenStart = q;
    while (q < end && !isWhitespace(sb[q])) q++;
    const tokenEnd = q;
    scanPos = q;
    scanOk = false;
    if (tokenStart === tokenEnd) return NaN;

    // Validate the token and count significant mantissa digits.
    let i = tokenStart;
    if (sb[i] === 43 || sb[i] === 45) i++;
    let digits = 0;
    let sawDot = false;
    let expPos = -1;
    let firstNonZero = -1;
    let lastNonZero = -1;
    let digitCount = 0;
    for (; i < tokenEnd; i++) {
      const c = sb[i];
      if (c >= 48 && c <= 57) {
        if (firstNonZero < 0 && c !== 48) firstNonZero = digitCount;
        if (c !== 48) lastNonZero = digitCount;
        digits++;
        digitCount++;
      } else if (c === 46 && !sawDot) {
        sawDot = true;
      } else if ((c === 101 || c === 69) && digits > 0) {
        expPos = i;
        break;
      } else {
        return NaN;
      }
    }
    if (digits === 0) return NaN;
    let mantissaEnd = tokenEnd;
    if (expPos >= 0) {
      let j = expPos + 1;
      if (j < tokenEnd && (sb[j] === 43 || sb[j] === 45)) j++;
      const expDigitsStart = j;
      while (j < tokenEnd && sb[j] >= 48 && sb[j] <= 57) j++;
      if (j !== tokenEnd || expDigitsStart === j) return NaN;
      mantissaEnd = expPos;
    }

    let significant = 0;
    if (firstNonZero >= 0) {
      // Trailing zeros after a decimal point are not significant; everything else is.
      significant = sawDot ? lastNonZero - firstNonZero + 1 : digits - firstNonZero;
    }

    let value: number;
    if (significant > 15) {
      value = Number(textDecoder.decode(sb.subarray(tokenStart, tokenEnd)));
    } else {
      // Fast manual conversion for short numeric tokens.
      let k = tokenStart;
      let negative = false;
      if (sb[k] === 45) {
        negative = true;
        k++;
      } else if (sb[k] === 43) {
        k++;
      }
      let intPart = 0;
      while (k < mantissaEnd && sb[k] !== 46) {
        intPart = intPart * 10 + (sb[k] - 48);
        k++;
      }
      let fracInt = 0;
      let fracDigits = 0;
      if (k < mantissaEnd && sb[k] === 46) {
        k++;
        while (k < mantissaEnd) {
          fracInt = fracInt * 10 + (sb[k] - 48);
          fracDigits++;
          k++;
        }
      }
      if (fracDigits > 300) {
        value = Number(textDecoder.decode(sb.subarray(tokenStart, tokenEnd)));
      } else {
        value = intPart + fracInt / 10 ** fracDigits;
        let exponent = 0;
        if (expPos >= 0) {
          let e = expPos + 1;
          let expNeg = false;
          if (sb[e] === 45) {
            expNeg = true;
            e++;
          } else if (sb[e] === 43) {
            e++;
          }
          while (e < tokenEnd) {
            exponent = exponent * 10 + (sb[e] - 48);
            e++;
          }
          if (expNeg) exponent = -exponent;
        }
        if (exponent !== 0) value *= 10 ** exponent;
        if (negative) value = -value;
      }
    }
    if (!Number.isFinite(value)) return NaN;
    scanOk = true;
    return value;
  }

  /** Reads the vertex index (the first slash-separated field) of an OBJ reference token. */
  function readIndexField(pos: number, end: number, currentVertices: number): number {
    const sb = scanBytes;
    let q = pos;
    while (q < end && isWhitespace(sb[q])) q++;
    if (q >= end || sb[q] === 35) {
      scanPos = q;
      return NaN;
    }
    let k = q;
    let negative = false;
    if (sb[k] === 45) {
      negative = true;
      k++;
    } else if (sb[k] === 43) {
      k++;
    }
    let digits = 0;
    let value = 0;
    while (k < end && sb[k] !== 47 && !isWhitespace(sb[k]) && sb[k] !== 35) {
      const c = sb[k];
      if (c < 48 || c > 57) return NaN;
      value = value * 10 + (c - 48);
      if (value > 2_000_000_000) return NaN;
      digits++;
      k++;
    }
    // Skip the remainder of the token (texture / normal indices).
    while (q < end && !isWhitespace(sb[q])) q++;
    scanPos = q;
    if (digits === 0) return NaN;
    if (negative) {
      if (value === 0) return NaN;
      const idx = currentVertices + (-value);
      return idx < 0 ? NaN : idx;
    }
    if (value === 0) return NaN;
    return value - 1;
  }

  function nextNonSpace(pos: number, end: number): number {
    let q = pos;
    while (q < end && isWhitespace(scanBytes[q])) q++;
    return q;
  }

  function countMaterialFace(): void {
    if (!currentMaterial) return;
    let idx = materialIndex.get(currentMaterial);
    if (idx === undefined) {
      idx = materials.length;
      materials.push(currentMaterial);
      materialIndex.set(currentMaterial, idx);
      // Start counting from its first use (we only need the number of materials in the UI).
    }
    currentMaterialFaces++;
    materialFaceCount = Math.max(materialFaceCount, currentMaterialFaces);
  }

  function finishMaterial(): void {
    currentMaterialFaces = 0;
  }

  function addTriangleFromCorners(a: number, b: number, c: number, faceIndex: number): void {
    if (a === b || b === c || a === c) return;
    triangleIndices.push3(a, b, c);
    triangleFace.push(faceIndex);
    triangleCount++;
  }

  function triangulateFan(orig: Uint32Array, n: number, faceIndex: number): void {
    const first = orig[0];
    for (let i = 1; i < n - 1; i++) addTriangleFromCorners(first, orig[i], orig[i + 1], faceIndex);
  }

  function triangulatePolygon(orig: Uint32Array, n: number, normal: PolygonNormal, faceIndex: number): void {
    if (n === 3) {
      addTriangleFromCorners(orig[0], orig[1], orig[2], faceIndex);
      return;
    }
    if (n > MAX_EAR_VERTICES) {
      triangulateFan(orig, n, faceIndex);
      return;
    }
    ensureEarCapacity(n);
    const ax = Math.abs(normal.nx);
    const ay = Math.abs(normal.ny);
    const az = Math.abs(normal.nz);
    let u = 0;
    let v = 1;
    if (ax >= ay && ax >= az) {
      u = 1;
      v = 2;
    } else if (ay >= az) {
      u = 0;
      v = 2;
    }
    const p0 = orig[0] * 3;
    const ou = positions.data[p0 + u];
    const ov = positions.data[p0 + v];
    const inv = 1 / normal.edgeScale;
    let area2 = 0;
    for (let i = 0; i < n; i++) {
      const pi = orig[i] * 3;
      const x = (positions.data[pi + u] - ou) * inv;
      const y = (positions.data[pi + v] - ov) * inv;
      ear2d[i * 2] = x;
      ear2d[i * 2 + 1] = y;
      const pj = orig[(i + 1) % n] * 3;
      const xj = (positions.data[pj + u] - ou) * inv;
      const yj = (positions.data[pj + v] - ov) * inv;
      area2 += x * yj - xj * y;
    }
    if (!(Math.abs(area2) > 1e-14) || !Number.isFinite(area2)) {
      triangulateFan(orig, n, faceIndex);
      return;
    }
    const orient = area2 > 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      earPrev[i] = (i + n - 1) % n;
      earNext[i] = (i + 1) % n;
    }
    let remaining = n;
    let current = 0;
    let guard = 0;
    while (remaining > 3 && guard++ < n * 4) {
      let earFound = false;
      let scanned = 0;
      while (scanned < remaining) {
        const pv = earPrev[current];
        const nx = earNext[current];
        const ax0 = ear2d[pv * 2];
        const ay0 = ear2d[pv * 2 + 1];
        const bx = ear2d[current * 2];
        const by = ear2d[current * 2 + 1];
        const cx = ear2d[nx * 2];
        const cy = ear2d[nx * 2 + 1];
        const cross = (bx - ax0) * (cy - ay0) - (by - ay0) * (cx - ax0);
        if (cross * orient > 1e-14) {
          let contains = false;
          let k = earNext[nx];
          while (k !== pv) {
            const px = ear2d[k * 2];
            const py = ear2d[k * 2 + 1];
            const c1 = ((bx - ax0) * (py - ay0) - (by - ay0) * (px - ax0)) * orient;
            const c2 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * orient;
            const c3 = ((ax0 - cx) * (py - cy) - (ay0 - cy) * (px - cx)) * orient;
            if (c1 >= -1e-12 && c2 >= -1e-12 && c3 >= -1e-12) {
              contains = true;
              break;
            }
            k = earNext[k];
          }
          if (!contains) {
            addTriangleFromCorners(orig[pv], orig[current], orig[nx], faceIndex);
            earNext[pv] = nx;
            earPrev[nx] = pv;
            remaining--;
            current = nx;
            earFound = true;
            break;
          }
        }
        current = earNext[current];
        scanned++;
      }
      if (!earFound) {
        // No strict ear remains (duplicate/collinear vertices). Clip one vertex to guarantee
        // termination, mirroring how robust importers recover from slightly malformed n-gons.
        const pv = earPrev[current];
        const nx = earNext[current];
        addTriangleFromCorners(orig[pv], orig[current], orig[nx], faceIndex);
        earNext[pv] = nx;
        earPrev[nx] = pv;
        remaining--;
        current = nx;
      }
    }
    if (remaining === 3) {
      const pv = earPrev[current];
      const nx = earNext[current];
      addTriangleFromCorners(orig[pv], orig[current], orig[nx], faceIndex);
    }
  }

  function parseFaceLine(lb: Uint8Array, start: number, end: number): void {
    let cornerCount = 0;
    let valid = true;
    let q = nextNonSpace(start, end);
    while (q < end) {
      if (lb[q] === 35) break;
      const idx = readIndexField(q, end, vertexCount);
      if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
        valid = false;
      } else {
        ensureCornerCapacity(cornerCount + 1);
        cornerScratch[cornerCount++] = idx;
      }
      if (scanPos <= q) {
        valid = false;
        break;
      }
      q = nextNonSpace(scanPos, end);
    }
    if (!valid || cornerCount < 3) {
      warnings++;
      return;
    }
    // Remove consecutive duplicates and a duplicated closing vertex.
    let write = 0;
    for (let i = 0; i < cornerCount; i++) {
      const vtx = cornerScratch[i];
      if (write === 0 || cornerScratch[write - 1] !== vtx) cornerScratch[write++] = vtx;
    }
    if (write > 1 && cornerScratch[write - 1] === cornerScratch[0]) write--;
    const n = write;
    if (n < 3) {
      warnings++;
      return;
    }

    const faceIndex = faceCount++;
    const normal = computePolygonNormal(positions.data, cornerScratch, 0, n, normalScratch);
    polygonVertices.ensure(n);
    for (let i = 0; i < n; i++) polygonVertices.data[polygonVertices.length++] = cornerScratch[i];
    polygonOffsets.push(polygonVertices.length);

    if (normal.valid) {
      const d = normalAcc.data;
      const wx = normal.nx * normal.weight;
      const wy = normal.ny * normal.weight;
      const wz = normal.nz * normal.weight;
      for (let i = 0; i < n; i++) {
        const base = cornerScratch[i] * 3;
        d[base] += wx;
        d[base + 1] += wy;
        d[base + 2] += wz;
      }
    }
    const triBefore = triangleCount;
    triangulatePolygon(cornerScratch, n, normal, faceIndex);
    if (n > 3) polygonsOver3++;
    if (n > maxFaceVertices) maxFaceVertices = n;
    const obj = ensureCurrentObject();
    obj.faces++;
    obj.triangles += triangleCount - triBefore;
    countMaterialFace();
  }

  function parseLineDirective(lb: Uint8Array, start: number, end: number): void {
    let count = 0;
    let valid = true;
    let q = nextNonSpace(start, end);
    while (q < end) {
      if (lb[q] === 35) break;
      const idx = readIndexField(q, end, vertexCount);
      if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
        valid = false;
        break;
      }
      ensureCornerCapacity(count + 1);
      cornerScratch[count++] = idx;
      if (scanPos <= q) break;
      q = nextNonSpace(scanPos, end);
    }
    if (!valid || count < 2) {
      warnings++;
      return;
    }
    for (let i = 0; i < count - 1; i++) {
      lineSegments.push2(cornerScratch[i], cornerScratch[i + 1]);
      lineSegmentCount++;
    }
    lineRecordCount++;
    const obj = ensureCurrentObject();
    obj.lines++;
    finishMaterial();
  }

  function parsePointsDirective(lb: Uint8Array, start: number, end: number): void {
    let count = 0;
    let q = nextNonSpace(start, end);
    while (q < end) {
      if (lb[q] === 35) break;
      const idx = readIndexField(q, end, vertexCount);
      if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
        warnings++;
        break;
      }
      points.push(idx);
      pointCount++;
      count++;
      if (scanPos <= q) break;
      q = nextNonSpace(scanPos, end);
    }
    if (count > 0) {
      const obj = ensureCurrentObject();
      obj.points += count;
    }
    finishMaterial();
  }

  function setGroupOrObject(lb: Uint8Array, nameStart: number, end: number): void {
    const name = decodeName(lb, nameStart, end) || '默认对象';
    currentObject = addObject(name, true);
    finishMaterial();
  }

  function skipRestOfLine(lb: Uint8Array, start: number, end: number): void {
    let q = nextNonSpace(start, end);
    if (q < end && lb[q] !== 35) scanPos = end;
  }

  function parseDirectiveLine(lb: Uint8Array, lineStart: number, end: number): void {
    scanBytes = lb;
    let p = nextNonSpace(lineStart, end);
    if (p >= end || lb[p] === 35) return;
    const start = p;
    while (p < end && !isWhitespace(lb[p])) p++;
    const dlen = p - start;
    const c0 = lb[start];
    let q = p;

    if (dlen === 1 && c0 === 118) {
      // v x y z [w | r g b (a)]
      scanPos = q;
      const x = readDouble(scanPos, end);
      if (!scanOk) warnings++;
      const y = readDouble(scanPos, end);
      if (!scanOk) warnings++;
      const z = readDouble(scanPos, end);
      if (!scanOk) warnings++;
      const extras: number[] = [];
      q = nextNonSpace(scanPos, end);
      while (q < end && lb[q] !== 35 && extras.length < 4) {
        const val = readDouble(q, end);
        if (!scanOk) break;
        extras.push(val);
        q = nextNonSpace(scanPos, end);
      }
      let px = scanOk || Number.isFinite(x) ? x : 0;
      let py = Number.isFinite(y) ? y : 0;
      let pz = Number.isFinite(z) ? z : 0;
      if (!Number.isFinite(px)) px = 0;
      if (!Number.isFinite(py)) py = 0;
      if (!Number.isFinite(pz)) pz = 0;
      if (extras.length === 1 && extras[0] !== 1 && extras[0] !== 0) {
        const w = extras[0];
        if (Number.isFinite(w)) {
          px /= w;
          py /= w;
          pz /= w;
        }
      }
      let cr = 1;
      let cg = 1;
      let cb = 1;
      if (extras.length >= 3) {
        cr = extras[0];
        cg = extras[1];
        cb = extras[2];
        if (!(cr >= 0 && cg >= 0 && cb >= 0)) {
          cr = 1;
          cg = 1;
          cb = 1;
        } else if (Math.max(cr, cg, cb) > 1 && Math.max(cr, cg, cb) <= 255) {
          cr /= 255;
          cg /= 255;
          cb /= 255;
        }
        hasColors = true;
      }
      positions.push3(px, py, pz);
      colors.push3(cr, cg, cb);
      normalAcc.push3(0, 0, 0);
      vertexCount++;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
      return;
    }

    if (dlen === 1 && c0 === 102) {
      parseFaceLine(lb, q, end);
      return;
    }
    if (dlen === 1 && c0 === 108) {
      parseLineDirective(lb, q, end);
      return;
    }
    if (dlen === 1 && c0 === 112) {
      parsePointsDirective(lb, q, end);
      return;
    }
    if (dlen === 1 && (c0 === 111 || c0 === 103)) {
      q = nextNonSpace(q, end);
      setGroupOrObject(lb, q, end);
      return;
    }
    if (dlen === 6 && c0 === 117) {
      // usemtl
      const name = decodeName(lb, q, end);
      currentMaterial = name;
      finishMaterial();
      return;
    }
    if (dlen === 1 && c0 === 115) {
      // s off | s on | s <group>; tracked as a model-level shading flag for polygon display.
      const value = decodeName(lb, nextNonSpace(q, end), end).trim().toLowerCase().split(/\s+/)[0] ?? '';
      if (value === 'off' || value === '0') smoothShading = false;
      else if (value === 'on' || /^\d+$/.test(value)) smoothShading = true;
      return;
    }
    // vt / vn / vp / mtllib / unknown directives and comments are ignored for viewing.
  }

  let progressStep = Math.max(512 * 1024, Math.floor(len / 160));
  let nextProgress = progressStep;
  let lastReported = -1;
  const report = (progress: number) => {
    if (!onProgress) return;
    const p = Math.max(0, Math.min(1, progress));
    if (p - lastReported >= 0.004 || p >= 1) {
      lastReported = p;
      onProgress(p);
    }
  };
  report(0);

  let i = len >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  let lineNo = 0;
  while (i < len) {
    if (i >= nextProgress) {
      report(i / len);
      nextProgress = i + progressStep;
    }
    const lineStart = i;
    while (i < len && bytes[i] !== 10) i++;
    let lineEnd = i;
    if (i < len) i++;
    if (lineEnd > lineStart && bytes[lineEnd - 1] === 13) lineEnd--;
    lineNo++;
    scanBytes = bytes;
    let p = nextNonSpace(lineStart, lineEnd);
    if (p >= lineEnd || bytes[p] === 35) continue;

    // Line continuation: trailing backslash joins the next physical line.
    let last = lineEnd - 1;
    while (last >= p && isWhitespace(bytes[last])) last--;
    if (last >= p && bytes[last] === 92) {
      const chunks: Uint8Array[] = [];
      let firstChunkEnd = last;
      chunks.push(bytes.subarray(lineStart, firstChunkEnd));
      let total = firstChunkEnd - lineStart;
      let safety = 0;
      while (i < len && safety++ < 100_000) {
        const ns = i;
        while (i < len && bytes[i] !== 10) i++;
        let ne = i;
        if (i < len) i++;
        if (ne > ns && bytes[ne - 1] === 13) ne--;
        let le = ne - 1;
        while (le >= ns && isWhitespace(bytes[le])) le--;
        if (le >= ns && bytes[le] === 92) {
          chunks.push(bytes.subarray(ns, le));
          total += (le - ns);
        } else {
          chunks.push(bytes.subarray(ns, ne));
          total += (ne - ns);
          break;
        }
      }
      const joined = new Uint8Array(total + chunks.length - 1);
      let jo = 0;
      for (let ci = 0; ci < chunks.length; ci++) {
        if (ci > 0) joined[jo++] = 32;
        const ch = chunks[ci];
        joined.set(ch, jo);
        jo += ch.length;
      }
      scanBytes = joined;
      const startJ = nextNonSpace(0, joined.length);
      parseDirectiveLine(joined, startJ, joined.length);
    } else {
      parseDirectiveLine(bytes, p, lineEnd);
    }
  }
  report(1);

  if (faceCount === 0 && lineRecordCount === 0 && pointCount === 0 && vertexCount > 0) {
    inferredPoints = true;
    for (let v = 0; v < vertexCount; v++) points.push(v);
    pointCount = vertexCount;
    const obj = ensureCurrentObject();
    obj.points += vertexCount;
  }

  // Normalize smooth vertex normals. Unreferenced or degenerate vertices get a benign up vector.
  const vertexNormals = new Float32Array(vertexCount * 3);
  for (let v = 0; v < vertexCount; v++) {
    const nx = normalAcc.data[v * 3];
    const ny = normalAcc.data[v * 3 + 1];
    const nz = normalAcc.data[v * 3 + 2];
    const nl = Math.hypot(nx, ny, nz);
    if (nl > 0 && Number.isFinite(nl)) {
      vertexNormals[v * 3] = nx / nl;
      vertexNormals[v * 3 + 1] = ny / nl;
      vertexNormals[v * 3 + 2] = nz / nl;
    } else {
      vertexNormals[v * 3] = 0;
      vertexNormals[v * 3 + 1] = 0;
      vertexNormals[v * 3 + 2] = 1;
    }
  }

  const vertexUsed = new Uint8Array(vertexCount);
  const ti = triangleIndices.data;
  for (let k = 0; k < triangleIndices.length; k++) vertexUsed[ti[k]] = 1;
  const ls = lineSegments.data;
  for (let k = 0; k < lineSegments.length; k++) vertexUsed[ls[k]] = 1;
  const pt = points.data;
  for (let k = 0; k < points.length; k++) vertexUsed[pt[k]] = 1;

  const hasVertices = vertexCount > 0;
  const boundsMin: [number, number, number] = hasVertices ? [minX, minY, minZ] : [0, 0, 0];
  const boundsMax: [number, number, number] = hasVertices ? [maxX, maxY, maxZ] : [0, 0, 0];
  const center: [number, number, number] = [
    hasVertices ? minX / 2 + maxX / 2 : 0,
    hasVertices ? minY / 2 + maxY / 2 : 0,
    hasVertices ? minZ / 2 + maxZ / 2 : 0,
  ];

  function halfExtent(lo: number, hi: number): number {
    const direct = (hi - lo) * 0.5;
    if (Number.isFinite(direct)) return direct;
    return hi * 0.5 - lo * 0.5;
  }
  let hx = hasVertices ? halfExtent(minX, maxX) : 0;
  let hy = hasVertices ? halfExtent(minY, maxY) : 0;
  let hz = hasVertices ? halfExtent(minZ, maxZ) : 0;
  let radius = Math.hypot(hx, hy, hz);
  if (!Number.isFinite(radius) || radius === 0) {
    // Point cloud with one distinct location: use a friendly unit-scale frame around it.
    radius = hasVertices ? 0.5 : 1;
  }

  const stats: ParseStats = {
    vertices: vertexCount,
    faces: faceCount,
    triangles: triangleCount,
    smoothShading,
    lineRecords: lineRecordCount,
    lineSegments: lineSegmentCount,
    points: pointCount,
    polygonsOver3,
    maxFaceVertices,
    materials,
    objects,
    warnings,
    parseMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started,
    fileBytes: len,
    inferredPoints,
    hasColors,
  };

  return {
    positions: positions.toArray(),
    colors: hasColors ? colors.toArray() : null,
    vertexNormals,
    smoothShading,
    vertexUsed,
    polygonOffsets: polygonOffsets.toArray(),
    polygonVertices: polygonVertices.toArray(),
    triangleIndices: triangleIndices.toArray(),
    triangleFace: triangleFace.toArray(),
    lineSegments: lineSegments.toArray(),
    points: points.toArray(),
    bounds: { min: boundsMin, max: boundsMax },
    center,
    radius,
    stats,
  };
}

/** Returns every ArrayBuffer owned by a parsed mesh, ready for structured-clone transfer. */
export function meshTransferables(mesh: MeshBuffers): ArrayBuffer[] {
  const buffers: ArrayBuffer[] = [
    mesh.positions.buffer as ArrayBuffer,
    mesh.vertexNormals.buffer as ArrayBuffer,
    mesh.vertexUsed.buffer as ArrayBuffer,
    mesh.polygonOffsets.buffer as ArrayBuffer,
    mesh.polygonVertices.buffer as ArrayBuffer,
    mesh.triangleIndices.buffer as ArrayBuffer,
    mesh.triangleFace.buffer as ArrayBuffer,
    mesh.lineSegments.buffer as ArrayBuffer,
    mesh.points.buffer as ArrayBuffer,
  ];
  if (mesh.colors) buffers.push(mesh.colors.buffer as ArrayBuffer);
  return buffers;
}
