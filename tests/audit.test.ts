import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { audit, type Mode } from '../src/audit/kernel';

const bytes = new Uint8Array(readFileSync('src/audit/mesh.wasm'));
const analyze = (v: number[], f: number[], mode: Mode = 'full') =>
  audit(bytes, { positions: new Float64Array(v), triangleIndices: new Uint32Array(f), mode });
const run = async (...args: Parameters<typeof analyze>) => (await analyze(...args)).report;
const base = [0,0,0, 1,0,0, 0,1,0];
const tetra = [...base, 0,0,1];
const shell = [0,2,1, 0,1,3, 1,2,3, 2,0,3];
describe('C++ mesh audit', () => {
  it('distinguishes open terrain, sealed shells and real topology errors', async () => {
    const terrain = await analyze([...base, 1,1,0.3], [0,1,2, 1,3,2]);
    expect(terrain.report.boundary.count).toBe(4);
    expect(terrain.report.holes.count).toBe(1);
    expect(terrain.summary).toEqual({ topologyErrors: false, watertight: false });
    expect((await analyze(tetra, shell)).summary).toEqual({ topologyErrors: false, watertight: true });
    expect((await analyze(tetra, [...shell].reverse())).summary).toEqual({ topologyErrors: true, watertight: true });
    expect((await analyze(tetra, [0,1,2,...shell.slice(3)])).summary).toEqual({ topologyErrors: true, watertight: false });
    expect((await analyze(base, [0,1,2, 0,2,1])).summary).toEqual({ topologyErrors: true, watertight: false });
    expect((await analyze(base, [0,1,2], 'boundary')).summary).toBeUndefined();
  });
  it('recognizes closed shells, inward winding, cavities and a flipped face', async () => {
    const clean = await run(tetra, shell);
    expect(Object.values(clean).every(x => x.count === 0)).toBe(true);
    expect((await run(tetra, [...shell].reverse())).normals.count).toBe(4);
    const flipped = await run(tetra, [0,1,2,...shell.slice(3)]);
    expect([...flipped.normals.indices]).toEqual([0,1,2]);
    expect(flipped.badEdges.count).toBe(3);
    const nested = [...tetra, ...tetra.map(x=>x*0.1+0.1)];
    const inner = shell.map(x=>x+4);
    expect((await run(nested, [...shell,...inner])).normals.count).toBe(4);
    expect((await run(nested, [...shell,...inner.reverse()])).normals.count).toBe(0);
  });
  it('excludes diagonals and adjacent triangles from overlap and crossing', async () => {
    const v = [...base,1,1,0], f = [0,1,2, 1,3,2];
    const r = await run(v,f);
    expect(r.boundary.count).toBe(4);
    expect(r.holes.count).toBe(1);
    expect(r.overlap.count+r.crossings.count+r.badEdges.count+r.badVertices.count).toBe(0);
    expect((await run(v,f,'boundary')).boundary).toEqual(r.boundary);
  });
  it('separates repeated indices from geometric duplicates and repeated coordinates', async () => {
    const r = await run([...base,...base],[0,1,2, 2,1,0, 3,4,5]);
    expect(r.repeated.count).toBe(1);
    expect(r.repeated.indices.length).toBe(6);
    expect(r.duplicates.count).toBe(3);
    expect(r.overlap.count).toBe(3);
    expect(r.badEdges.count).toBe(3);
    expect(r.badVertices.count).toBe(3);
    expect(r.holes.count).toBe(3);
  });
  it('detects partial positive-area overlap on a tilted plane, not a tiny gap', async () => {
    const v=[0,0,0, 1,0,1, 0,1,1, 0.25,0.25,0.5, 1.25,0.25,1.5, 0.25,1.25,1.5];
    const f=[0,1,2, 3,4,5];
    expect((await run(v,f,'overlap')).overlap.count).toBe(2);
    const gap=await run(v.map((x,i)=>i>8 && i%3===2 ? x+1e-12 : x), f);
    expect(gap.overlap.count+gap.crossings.count).toBe(0);
    const sheets=await run([...base, ...base.map((x,i)=>i%3===2 ? 1e-8 : x)].map((x,i)=>i%3===2 ? x : x+1e9), f);
    expect(sheets.overlap.count+sheets.duplicates.count+sheets.crossings.count).toBe(0);
  });
  it('counts crossing pairs and highlights both faces, excluding shared edges', async () => {
    const r = await run([...base, 0.2,0.2,-1, 0.2,0.2,1, 0.4,0.2,1],[0,1,2,3,4,5]);
    expect(r.crossings.count).toBe(1);
    expect(r.crossings.indices.length).toBe(6);
    expect(r.overlap.count).toBe(0);
    const pinch = await run([...base, -1,0,0, 0,0,1],[0,1,2,0,3,4]);
    expect(pinch.holes.count).toBe(2);
    expect(pinch.crossings.count).toBe(0);
    expect([...pinch.badVertices.indices]).toEqual([0]);
  });
  it('keeps thin triangles, identifies collinear ones and rejects invalid data', async () => {
    expect((await run([0,0,0,1,0,0,1,1e-18,0],[0,1,2])).collapsed.count).toBe(0);
    expect((await run([0,0,0,1,0,0,2,0,0],[0,1,2])).collapsed.count).toBe(1);
    await expect(run(base,[0,1,5])).rejects.toThrow('索引');
    await expect(run([...base, NaN,0,0],[0,1,2])).rejects.toThrow('坐标');
  });
});
