import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseObj } from '../src/geometry/objParser';
import { buildEdgeTopology } from '../src/geometry/edgeTopology';

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('edge topology', () => {
  it('uses original polygon edges only, deduplicates shared edges, and keeps adjacent polygon faces', () => {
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
      mesh.polygonOffsets,
      mesh.polygonVertices,
    );
    const edgeCount = topo.edgeVerts.length / 2;
    expect(edgeCount).toBe(7); // 7 polygon boundary edges, no triangulation diagonals
    expect(topo.edgeFaceOffsets.length).toBe(edgeCount + 1);
    expect([...topo.edgeBoundary]).toEqual(Array(edgeCount).fill(1));
    expect(topo.edgeFaces.length).toBe(8); // 6 open edges × 1 + shared edge × 2

    let shared = -1;
    const diagonals = [[0, 2], [1, 3], [1, 5], [2, 4]];
    for (let e = 0; e < edgeCount; e++) {
      const a = topo.edgeVerts[e * 2];
      const b = topo.edgeVerts[e * 2 + 1];
      const faces = Array.from(topo.edgeFaces.slice(topo.edgeFaceOffsets[e], topo.edgeFaceOffsets[e + 1])).sort();
      if (a === 1 && b === 2) {
        shared = e;
        expect(faces).toEqual([0, 1]);
        expect(topo.edgeBoundary[e]).toBe(1);
      }
      expect(diagonals.some(([x, y]) => a === x && b === y)).toBe(false);
    }
    expect(shared).toBeGreaterThanOrEqual(0);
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
      mesh.polygonOffsets,
      mesh.polygonVertices,
    );
    expect(topo.edgeVerts.length).toBe(0);
    expect(topo.edgeFaceOffsets.length).toBe(1);
    expect(topo.edgeFaces.length).toBe(0);
  });

  it('keeps only the 66 original edges for the 22-gon / quad prism', () => {
    const mesh = parseObj(new Uint8Array(readFileSync('public/samples/polygon-mesh.obj')));
    expect(mesh.stats.vertices).toBe(44);
    expect(mesh.stats.faces).toBe(24);
    expect(mesh.stats.triangles).toBe(84); // internal WebGL tessellation only
    expect(mesh.stats.polygonsOver3).toBe(24);
    expect(mesh.stats.maxFaceVertices).toBe(22);
    expect(mesh.polygonVertices.length).toBe(132);
    const topo = buildEdgeTopology(mesh.stats.vertices, mesh.polygonOffsets, mesh.polygonVertices);
    expect(topo.edgeVerts.length / 2).toBe(66);
    expect([...topo.edgeBoundary].every((v) => v === 1)).toBe(true);
    expect(topo.edgeFaces.length).toBe(132);
    expect(topo.edgeFaceOffsets.length).toBe(67);
  });
});
