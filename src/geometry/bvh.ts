import type { BVHData } from '../types';

export interface RayHit {
  t: number;
  triIndex: number;
  u: number;
  v: number;
  point: [number, number, number];
}

class BucketF64 {
  data = new Float64Array(8192);
  length = 0;
  ensure(extra: number): void {
    if (this.length + extra <= this.data.length) return;
    let cap = this.data.length * 2;
    while (cap < this.length + extra) cap *= 2;
    const next = new Float64Array(cap);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push6(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.ensure(6);
    const arr = this.data;
    const i = this.length;
    arr[i] = a;
    arr[i + 1] = b;
    arr[i + 2] = c;
    arr[i + 3] = d;
    arr[i + 4] = e;
    arr[i + 5] = f;
    this.length = i + 6;
  }
  set6(i: number, a: number, b: number, c: number, d: number, e: number, f: number): void {
    const arr = this.data;
    arr[i] = a;
    arr[i + 1] = b;
    arr[i + 2] = c;
    arr[i + 3] = d;
    arr[i + 4] = e;
    arr[i + 5] = f;
  }
}

class BucketI32 {
  data = new Int32Array(4096);
  length = 0;
  push4(a: number, b: number, c: number, d: number): number {
    if (this.length + 4 > this.data.length) {
      const next = new Int32Array(this.data.length * 2);
      next.set(this.data.subarray(0, this.length));
      this.data = next;
    }
    const idx = this.length / 4;
    const arr = this.data;
    const i = this.length;
    arr[i] = a;
    arr[i + 1] = b;
    arr[i + 2] = c;
    arr[i + 3] = d;
    this.length = i + 4;
    return idx;
  }
  set4(node: number, a: number, b: number, c: number, d: number): void {
    const i = node * 4;
    const arr = this.data;
    arr[i] = a;
    arr[i + 1] = b;
    arr[i + 2] = c;
    arr[i + 3] = d;
  }
}

/**
 * Median-split BVH over triangle centroids. Node layout:
 *   bounds[node * 6 .. +5] = minX,minY,minZ,maxX,maxY,maxZ
 *   left/right = child node ids (-1 for leaf)
 *   start/count = slice of `order` (leaf only)
 */
export function buildBVHData(
  positions: Float64Array,
  triangleIndices: Uint32Array,
  leafSize = 8,
): BVHData {
  const triCount = Math.floor(triangleIndices.length / 3);
  if (triCount === 0) {
    return {
      bounds: new Float64Array(0),
      left: new Int32Array(0),
      right: new Int32Array(0),
      start: new Int32Array(0),
      count: new Int32Array(0),
      order: new Uint32Array(0),
    };
  }
  leafSize = Math.max(1, leafSize | 0);

  const triBounds = new Float64Array(triCount * 6);
  const centroids = new Float64Array(triCount * 3);
  const order = new Uint32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const ia = triangleIndices[t * 3] * 3;
    const ib = triangleIndices[t * 3 + 1] * 3;
    const ic = triangleIndices[t * 3 + 2] * 3;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const by = positions[ib + 1];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cy = positions[ic + 1];
    const cz = positions[ic + 2];
    const b = t * 6;
    triBounds[b] = Math.min(ax, bx, cx);
    triBounds[b + 1] = Math.min(ay, by, cy);
    triBounds[b + 2] = Math.min(az, bz, cz);
    triBounds[b + 3] = Math.max(ax, bx, cx);
    triBounds[b + 4] = Math.max(ay, by, cy);
    triBounds[b + 5] = Math.max(az, bz, cz);
    centroids[t * 3] = (ax + bx + cx) / 3;
    centroids[t * 3 + 1] = (ay + by + cy) / 3;
    centroids[t * 3 + 2] = (az + bz + cz) / 3;
    order[t] = t;
  }

  const bounds = new BucketF64();
  const links = new BucketI32();

  function quickselect(start: number, end: number, k: number, axis: number): void {
    let lo = start;
    let hi = end - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const a = centroids[order[lo] * 3 + axis];
      const b = centroids[order[mid] * 3 + axis];
      const c = centroids[order[hi] * 3 + axis];
      const pivot = a < b ? (b < c ? b : a < c ? c : a) : a < c ? a : b < c ? c : b;
      let i = lo;
      let j = hi;
      while (i <= j) {
        while (centroids[order[i] * 3 + axis] < pivot) i++;
        while (centroids[order[j] * 3 + axis] > pivot) j--;
        if (i <= j) {
          const tmp = order[i];
          order[i] = order[j];
          order[j] = tmp;
          i++;
          j--;
        }
      }
      if (k <= j) hi = j;
      else if (k >= i) lo = i;
      else return;
    }
  }

  function build(start: number, end: number): number {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let cMinX = Infinity;
    let cMinY = Infinity;
    let cMinZ = Infinity;
    let cMaxX = -Infinity;
    let cMaxY = -Infinity;
    let cMaxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const t = order[i];
      const b = t * 6;
      if (triBounds[b] < minX) minX = triBounds[b];
      if (triBounds[b + 1] < minY) minY = triBounds[b + 1];
      if (triBounds[b + 2] < minZ) minZ = triBounds[b + 2];
      if (triBounds[b + 3] > maxX) maxX = triBounds[b + 3];
      if (triBounds[b + 4] > maxY) maxY = triBounds[b + 4];
      if (triBounds[b + 5] > maxZ) maxZ = triBounds[b + 5];
      const c = t * 3;
      const cx = centroids[c];
      const cy = centroids[c + 1];
      const cz = centroids[c + 2];
      if (cx < cMinX) cMinX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cz < cMinZ) cMinZ = cz;
      if (cx > cMaxX) cMaxX = cx;
      if (cy > cMaxY) cMaxY = cy;
      if (cz > cMaxZ) cMaxZ = cz;
    }
    const node = links.push4(-1, -1, start, end - start);
    bounds.push6(minX, minY, minZ, maxX, maxY, maxZ);
    if (end - start <= leafSize) return node;
    const ex = cMaxX - cMinX;
    const ey = cMaxY - cMinY;
    const ez = cMaxZ - cMinZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const extent = axis === 0 ? ex : axis === 1 ? ey : ez;
    const mid = (start + end) >> 1;
    if (extent > 0 && Number.isFinite(extent)) quickselect(start, end, mid, axis);
    const left = build(start, mid);
    const right = build(mid, end);
    links.set4(node, left, right, -1, 0);
    return node;
  }

  build(0, triCount);

  const nodeCount = links.length / 4;
  const left = new Int32Array(nodeCount);
  const right = new Int32Array(nodeCount);
  const start = new Int32Array(nodeCount);
  const count = new Int32Array(nodeCount);
  for (let n = 0; n < nodeCount; n++) {
    left[n] = links.data[n * 4];
    right[n] = links.data[n * 4 + 1];
    start[n] = links.data[n * 4 + 2];
    count[n] = links.data[n * 4 + 3];
  }
  return {
    bounds: bounds.data.slice(0, bounds.length),
    left,
    right,
    start,
    count,
    order,
  };
}

export function bvhTransferables(data: BVHData): ArrayBuffer[] {
  return [
    data.bounds.buffer as ArrayBuffer,
    data.left.buffer as ArrayBuffer,
    data.right.buffer as ArrayBuffer,
    data.start.buffer as ArrayBuffer,
    data.count.buffer as ArrayBuffer,
    data.order.buffer as ArrayBuffer,
  ];
}

/** Double-precision ray / triangle BVH used for exact surface probing. */
export class BVHIndex {
  readonly data: BVHData;
  readonly positions: Float64Array;
  readonly triangleIndices: Uint32Array;

  constructor(data: BVHData, positions: Float64Array, triangleIndices: Uint32Array) {
    this.data = data;
    this.positions = positions;
    this.triangleIndices = triangleIndices;
  }

  get nodeCount(): number {
    return this.data.left.length;
  }

  raycast(origin: readonly [number, number, number], dir: readonly [number, number, number]): RayHit | null {
    const data = this.data;
    if (data.left.length === 0) return null;
    const ox = origin[0];
    const oy = origin[1];
    const oz = origin[2];
    const dx = dir[0];
    const dy = dir[1];
    const dz = dir[2];
    const invX = 1 / dx;
    const invY = 1 / dy;
    const invZ = 1 / dz;
    const bounds = data.bounds;
    const left = data.left;
    const right = data.right;
    const start = data.start;
    const count = data.count;
    const order = data.order;
    const positions = this.positions;
    const tri = this.triangleIndices;
    let bestT = Infinity;
    let bestTri = -1;
    let bestU = 0;
    let bestV = 0;
    const stack = new Int32Array(128);
    let sp = 0;
    stack[sp++] = 0;

    while (sp > 0) {
      const node = stack[--sp];
      const o = node * 6;
      let t1 = (bounds[o] - ox) * invX;
      let t2 = (bounds[o + 3] - ox) * invX;
      let tmin = Math.min(t1, t2);
      let tmax = Math.max(t1, t2);
      t1 = (bounds[o + 1] - oy) * invY;
      t2 = (bounds[o + 4] - oy) * invY;
      tmin = Math.max(tmin, Math.min(t1, t2));
      tmax = Math.min(tmax, Math.max(t1, t2));
      t1 = (bounds[o + 2] - oz) * invZ;
      t2 = (bounds[o + 5] - oz) * invZ;
      tmin = Math.max(tmin, Math.min(t1, t2));
      tmax = Math.min(tmax, Math.max(t1, t2));
      if (tmin > tmax || tmax < 0 || tmin > bestT) continue;
      if (left[node] < 0) {
        const end = start[node] + count[node];
        for (let k = start[node]; k < end; k++) {
          const t = order[k];
          const ia = tri[t * 3] * 3;
          const ib = tri[t * 3 + 1] * 3;
          const ic = tri[t * 3 + 2] * 3;
          const ax = positions[ia];
          const ay = positions[ia + 1];
          const az = positions[ia + 2];
          const e1x = positions[ib] - ax;
          const e1y = positions[ib + 1] - ay;
          const e1z = positions[ib + 2] - az;
          const e2x = positions[ic] - ax;
          const e2y = positions[ic + 1] - ay;
          const e2z = positions[ic + 2] - az;
          const px = dy * e2z - dz * e2y;
          const py = dz * e2x - dx * e2z;
          const pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det === 0) continue;
          const invDet = 1 / det;
          const tx = ox - ax;
          const ty = oy - ay;
          const tz = oz - az;
          const u = (tx * px + ty * py + tz * pz) * invDet;
          if (u < 0 || u > 1) continue;
          const qx = ty * e1z - tz * e1y;
          const qy = tz * e1x - tx * e1z;
          const qz = tx * e1y - ty * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * invDet;
          if (v < 0 || u + v > 1) continue;
          const hitT = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (hitT > 0 && hitT < bestT) {
            bestT = hitT;
            bestTri = t;
            bestU = u;
            bestV = v;
          }
        }
      } else {
        if (sp + 2 > stack.length) {
          // Extremely deep / malformed trees: visit the nearer child first without overflowing.
          stack[sp++ % stack.length] = right[node];
          stack[sp++ % stack.length] = left[node];
        } else {
          stack[sp++] = right[node];
          stack[sp++] = left[node];
        }
      }
    }
    if (bestTri < 0) return null;
    return {
      t: bestT,
      triIndex: bestTri,
      u: bestU,
      v: bestV,
      point: [ox + dx * bestT, oy + dy * bestT, oz + dz * bestT],
    };
  }
}
