import type { EdgeTopologyData } from '../types';

class U32Grow {
  data = new Uint32Array(4096);
  length = 0;
  ensure(extra: number): void {
    if (this.length + extra <= this.data.length) return;
    let cap = this.data.length * 2;
    while (cap < this.length + extra) cap *= 2;
    const next = new Uint32Array(cap);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(v: number): void {
    this.ensure(1);
    this.data[this.length++] = v;
  }
  push2(a: number, b: number): void {
    this.ensure(2);
    this.data[this.length++] = a;
    this.data[this.length++] = b;
  }
}

class I32Grow {
  data = new Int32Array(4096);
  length = 0;
  ensure(extra: number): void {
    if (this.length + extra <= this.data.length) return;
    let cap = this.data.length * 2;
    while (cap < this.length + extra) cap *= 2;
    const next = new Int32Array(cap);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(v: number): void {
    this.ensure(1);
    this.data[this.length++] = v;
  }
}

class U8Grow {
  data = new Uint8Array(4096);
  length = 0;
  ensure(extra: number): void {
    if (this.length + extra <= this.data.length) return;
    let cap = this.data.length * 2;
    while (cap < this.length + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(v: number): void {
    this.ensure(1);
    this.data[this.length++] = v;
  }
}

/**
 * Builds the unique-edge / adjacent-face topology used by edge picking.
 *
 * Every triangulation edge (including diagonals of triangulated n-gons) becomes pickable so
 * that anything drawn in wireframe mode can be selected. `edgeBoundary[i]` distinguishes
 * original polygon boundary edges from triangulation diagonals. Adjacent faces are unique
 * ORIGINAL OBJ polygon indices; a quad diagonal therefore has one adjacent face (the quad).
 */
export function buildEdgeTopology(
  vertexCount: number,
  triangleIndices: Uint32Array,
  triangleFace: Uint32Array,
  polygonOffsets: Uint32Array,
  polygonVertices: Uint32Array,
): EdgeTopologyData {
  if (vertexCount > 90_000_000) {
    throw new Error('顶点数量超过边界索引键的安全范围');
  }
  const triCount = Math.floor(triangleIndices.length / 3);
  const edgeVerts = new U32Grow();
  const head = new I32Grow();
  const lastFace = new I32Grow();
  const boundary = new U8Grow();
  const entryFace = new U32Grow();
  const entryNext = new I32Grow();
  const edgeMap = new Map<number, number>();

  function addEdge(u: number, v: number, face: number): void {
    if (u === v) return;
    const lo = u < v ? u : v;
    const hi = u < v ? v : u;
    const key = lo * vertexCount + hi;
    let eid = edgeMap.get(key);
    if (eid === undefined) {
      eid = head.length;
      edgeMap.set(key, eid);
      head.push(-1);
      lastFace.push(-1);
      boundary.push(0);
      edgeVerts.push2(lo, hi);
    }
    if (lastFace.data[eid] !== face) {
      const entry = entryFace.length;
      entryFace.push(face);
      entryNext.push(head.data[eid]);
      head.data[eid] = entry;
      lastFace.data[eid] = face;
    }
  }

  for (let t = 0; t < triCount; t++) {
    const a = triangleIndices[t * 3];
    const b = triangleIndices[t * 3 + 1];
    const c = triangleIndices[t * 3 + 2];
    const face = triangleFace[t];
    addEdge(a, b, face);
    addEdge(b, c, face);
    addEdge(c, a, face);
  }

  // Mark edges that are actual boundaries of original OBJ polygons.
  const faceCount = polygonOffsets.length - 1;
  for (let f = 0; f < faceCount; f++) {
    const start = polygonOffsets[f];
    const end = polygonOffsets[f + 1];
    const n = end - start;
    if (n < 2) continue;
    for (let i = 0; i < n; i++) {
      const a = polygonVertices[start + i];
      const b = polygonVertices[start + ((i + 1) % n)];
      if (a === b) continue;
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const eid = edgeMap.get(lo * vertexCount + hi);
      if (eid !== undefined) boundary.data[eid] = 1;
    }
  }

  const edgeCount = head.length;
  const edgeFaceOffsets = new Uint32Array(edgeCount + 1);
  const edgeFaces = new U32Grow();
  for (let e = 0; e < edgeCount; e++) {
    edgeFaceOffsets[e] = edgeFaces.length;
    let entry = head.data[e];
    while (entry >= 0) {
      edgeFaces.push(entryFace.data[entry]);
      entry = entryNext.data[entry];
    }
  }
  edgeFaceOffsets[edgeCount] = edgeFaces.length;

  return {
    edgeVerts: edgeVerts.data.slice(0, edgeVerts.length),
    edgeFaceOffsets,
    edgeFaces: edgeFaces.data.slice(0, edgeFaces.length),
    edgeBoundary: boundary.data.slice(0, boundary.length),
  };
}

export function edgeTopologyTransferables(data: EdgeTopologyData): ArrayBuffer[] {
  return [
    data.edgeVerts.buffer as ArrayBuffer,
    data.edgeFaceOffsets.buffer as ArrayBuffer,
    data.edgeFaces.buffer as ArrayBuffer,
    data.edgeBoundary.buffer as ArrayBuffer,
  ];
}
