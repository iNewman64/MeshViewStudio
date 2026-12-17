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

/**
 * Builds the unique-edge / adjacent-polygon topology used by edge picking.
 *
 * Edges come only from the ORIGINAL OBJ polygon loops. The triangles used by WebGL to fill
 * those polygons are a rasterization detail: their diagonals are not mesh edges, are not
 * drawn in wireframe / overlay mode, and are not pickable. `edgeBoundary` is retained for
 * callers that display the edge kind and is always 1 (every indexed edge is a polygon edge).
 * Adjacent faces are unique ORIGINAL OBJ polygon indices.
 */
export function buildEdgeTopology(
  vertexCount: number,
  polygonOffsets: Uint32Array,
  polygonVertices: Uint32Array,
): EdgeTopologyData {
  if (vertexCount > 90_000_000) {
    throw new Error('顶点数量超过边界索引键的安全范围');
  }
  const edgeVerts = new U32Grow();
  const head = new I32Grow();
  const lastFace = new I32Grow();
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
      addEdge(a, b, f);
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
    edgeBoundary: new Uint8Array(edgeCount).fill(1),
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
