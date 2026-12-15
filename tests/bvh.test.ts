import { describe, expect, it } from 'vitest';
import { BVHIndex, buildBVHData } from '../src/geometry/bvh';
import { parseObj } from '../src/geometry/objParser';

const enc = new TextEncoder();

describe('BVH', () => {
  it('returns no hits for empty meshes', () => {
    const data = buildBVHData(new Float64Array(), new Uint32Array());
    expect(data.left.length).toBe(0);
    const index = new BVHIndex(data, new Float64Array(), new Uint32Array());
    expect(index.raycast([0, 0, 5], [0, 0, -1])).toBeNull();
  });

  it('finds nearest triangle hits and barycentric coordinates', () => {
    const mesh = parseObj(
      enc.encode(`
        v 0 0 0
        v 1 0 0
        v 0 1 0
        v 0 0 -1
        v 1 0 -1
        v 0 1 -1
        f 1 2 3
        f 4 5 6
      `),
    );
    const data = buildBVHData(mesh.positions, mesh.triangleIndices, 1);
    const index = new BVHIndex(data, mesh.positions, mesh.triangleIndices);
    expect(index.nodeCount).toBeGreaterThan(1);
    const hit = index.raycast([0.25, 0.25, 3], [0, 0, -1]);
    expect(hit).not.toBeNull();
    expect(hit!.triIndex).toBe(0);
    expect(hit!.t).toBeCloseTo(3, 12);
    expect(hit!.point[2]).toBeCloseTo(0, 12);
    expect(hit!.u).toBeCloseTo(0.25, 12);
    expect(hit!.v).toBeCloseTo(0.25, 12);
    const hit2 = index.raycast([0.25, 0.25, 3], [0, 0, -1]);
    expect(hit2!.triIndex).toBe(0);
    const miss = index.raycast([2, 2, 3], [0, 0, -1]);
    expect(miss).toBeNull();
    const fromBehind = index.raycast([0.25, 0.25, -3], [0, 0, 1]);
    expect(fromBehind!.triIndex).toBe(1);
    expect(fromBehind!.point[2]).toBeCloseTo(-1, 12);
  });

  it('handles grids of many triangles and agrees with brute force on random rays', () => {
    const n = 24;
    const verts: string[] = [];
    const faces: string[] = [];
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        verts.push(`v ${x * 0.1} ${Math.sin(x * 0.7 + z * 1.3) * 0.2} ${z * 0.1}`);
      }
    }
    for (let z = 0; z < n - 1; z++) {
      for (let x = 0; x < n - 1; x++) {
        const a = z * n + x + 1;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        faces.push(`f ${a} ${b} ${d}`, `f ${a} ${d} ${c}`);
      }
    }
    const mesh = parseObj(enc.encode(verts.join('\n') + '\n' + faces.join('\n')));
    expect(mesh.stats.triangles).toBe((n - 1) * (n - 1) * 2);
    const data = buildBVHData(mesh.positions, mesh.triangleIndices, 4);
    const index = new BVHIndex(data, mesh.positions, mesh.triangleIndices);
    const tris = mesh.triangleIndices;
    const pos = mesh.positions;
    let seed = 1234567;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let k = 0; k < 30; k++) {
      const ox = rnd() * 2.4 - 0.2;
      const oz = rnd() * 2.4 - 0.2;
      const oy = 5 + rnd();
      const dir: [number, number, number] = [rnd() * 0.2 - 0.1, -1, rnd() * 0.2 - 0.1];
      const bvhHit = index.raycast([ox, oy, oz], dir);
      let bruteT = Infinity;
      let bruteTri = -1;
      for (let t = 0; t < tris.length / 3; t++) {
        const ia = tris[t * 3] * 3;
        const ib = tris[t * 3 + 1] * 3;
        const ic = tris[t * 3 + 2] * 3;
        const e1 = [pos[ib] - pos[ia], pos[ib + 1] - pos[ia + 1], pos[ib + 2] - pos[ia + 2]];
        const e2 = [pos[ic] - pos[ia], pos[ic + 1] - pos[ia + 1], pos[ic + 2] - pos[ia + 2]];
        const p = [dir[1] * e2[2] - dir[2] * e2[1], dir[2] * e2[0] - dir[0] * e2[2], dir[0] * e2[1] - dir[1] * e2[0]];
        const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
        if (det === 0) continue;
        const inv = 1 / det;
        const tv = [ox - pos[ia], oy - pos[ia + 1], oz - pos[ia + 2]];
        const u = (tv[0] * p[0] + tv[1] * p[1] + tv[2] * p[2]) * inv;
        if (u < 0 || u > 1) continue;
        const q = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2], tv[0] * e1[1] - tv[1] * e1[0]];
        const v = (dir[0] * q[0] + dir[1] * q[1] + dir[2] * q[2]) * inv;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv;
        if (tt > 0 && tt < bruteT) {
          bruteT = tt;
          bruteTri = t;
        }
      }
      if (bruteTri < 0) {
        expect(bvhHit).toBeNull();
      } else {
        expect(bvhHit).not.toBeNull();
        expect(bvhHit!.t).toBeCloseTo(bruteT, 9);
        expect(bvhHit!.triIndex).toBe(bruteTri);
      }
    }
  });
});
