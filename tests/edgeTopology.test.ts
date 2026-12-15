import { describe, expect, it } from 'vitest';
import { parseObj } from '../src/geometry/objParser';
import { buildEdgeTopology } from '../src/geometry/edgeTopology';

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('edge topology', () => {
  it('deduplicates triangulation edges, keeps adjacent polygon faces, and marks polygon boundaries', () => {
    const mesh = parseObj(
      encode(
        [
          'v 0 0 0',
          'v 1 0 0',
          'v 1 1 0',
          'v 0 1 0',
          'v 2 0 0',
          'v 2 1 0',
          'f 1 2 3 4',
          'f 2 5 6 3',
          '',
        ].join('\n'),
      ),
    );
    expect(mesh.stats.faces).toBe(2);
    expect(mesh.stats.triangles).toBe(4);
    const topo = buildEdgeTopology(
      mesh.stats.vertices,
      mesh.triangleIndices,
      mesh.triangleFace,
      mesh.polygonOffsets,
      mesh.polygonVertices,
    );
    const edgeCount = topo.edgeVerts.length / 2;
    expect(edgeCount).toBe(9); // 7 polygon boundary edges + 2 triangulation diagonals
    expect(topo.edgeFaceOffsets.length).toBe(edgeCount + 1);
    expect([...topo.edgeBoundary].filter((v) => v === 1).length).toBe(7);
    expect(topo.edgeFaces.length).toBe(10); // 6 open edges × 1 + shared edge × 2 + 2 diagonals × 1

    let shared = -1;
    let diagonal = -1;
    for (let e = 0; e < edgeCount; e++) {
      const a = topo.edgeVerts[e * 2];
      const b = topo.edgeVerts[e * 2 + 1];
      const faces = Array.from(topo.edgeFaces.slice(topo.edgeFaceOffsets[e], topo.edgeFaceOffsets[e + 1])).sort();
      if (a === 1 && b === 2) {
        shared = e;
        expect(faces).toEqual([0, 1]);
        expect(topo.edgeBoundary[e]).toBe(1);
      }
      if (topo.edgeBoundary[e] === 0) {
        diagonal = e;
        expect(faces.length).toBe(1);
      }
    }
    expect(shared).toBeGreaterThanOrEqual(0);
    expect(diagonal).toBeGreaterThanOrEqual(0);
    // Every unique edge has at least one adjacent polygon and every face id is valid.
    for (let e = 0; e < edgeCount; e++) {
      const start = topo.edgeFaceOffsets[e];
      const end = topo.edgeFaceOffsets[e + 1];
      expect(end).toBeGreaterThan(start);
      for (let k = start; k < end; k++) expect([0, 1]).toContain(topo.edgeFaces[k]);
    }
  });

  it('keeps a one-sided open boundary and handles a single triangle', () => {
    const mesh = parseObj(encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'));
    const topo = buildEdgeTopology(
      mesh.stats.vertices,
      mesh.triangleIndices,
      mesh.triangleFace,
      mesh.polygonOffsets,
      mesh.polygonVertices,
    );
    expect(topo.edgeVerts.length / 2).toBe(3);
    expect(topo.edgeFaces.length).toBe(3);
    expect([...topo.edgeBoundary]).toEqual([1, 1, 1]);
    for (let e = 0; e < 3; e++) {
      expect(topo.edgeFaceOffsets[e + 1] - topo.edgeFaceOffsets[e]).toBe(1);
      expect(topo.edgeFaces[e]).toBe(0);
    }
  });

  it('returns empty topology for vertex-only geometry', () => {
    const mesh = parseObj(encode('v 0 0 0\nv 1 0 0\n'));
    const topo = buildEdgeTopology(
      mesh.stats.vertices,
      mesh.triangleIndices,
      mesh.triangleFace,
      mesh.polygonOffsets,
      mesh.polygonVertices,
    );
    expect(topo.edgeVerts.length).toBe(0);
    expect(topo.edgeFaceOffsets.length).toBe(1);
    expect(topo.edgeFaces.length).toBe(0);
  });
});
