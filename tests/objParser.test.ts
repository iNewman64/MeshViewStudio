import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseObj } from '../src/geometry/objParser';
import { formatCoordinate } from '../src/geometry/format';

const enc = new TextEncoder();
const parse = (text: string) => parseObj(enc.encode(text));

function triangleArea(mesh: ReturnType<typeof parse>, tri: number): number {
  const p = mesh.positions;
  const ids = mesh.triangleIndices;
  const a = ids[tri * 3] * 3;
  const b = ids[tri * 3 + 1] * 3;
  const c = ids[tri * 3 + 2] * 3;
  const ux = p[b] - p[a];
  const uy = p[b + 1] - p[a + 1];
  const uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a];
  const vy = p[c + 1] - p[a + 1];
  const vz = p[c + 2] - p[a + 2];
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

describe('OBJ parser', () => {
  it('parses a basic triangle mesh and computes bounds + smooth normals', () => {
    const mesh = parse(`
      # unit square with two triangles
      v 0 0 0
      v 1 0 0
      v 1 1 0
      v 0 1 0
      vt 0 0
      vn 0 0 1
      f 1/1/1 2/1/1 3/1/1
      f 1/1/1 3/1/1 4/1/1
    `);
    expect(mesh.stats.vertices).toBe(4);
    expect(mesh.stats.faces).toBe(2);
    expect(mesh.stats.triangles).toBe(2);
    expect(mesh.bounds.min).toEqual([0, 0, 0]);
    expect(mesh.bounds.max).toEqual([1, 1, 0]);
    expect(mesh.radius).toBeCloseTo(Math.SQRT1_2, 12);
    expect([...mesh.vertexNormals.slice(0, 3)]).toEqual([0, 0, 1]);
    expect([...mesh.triangleIndices]).toEqual([0, 1, 2, 0, 2, 3]);
  });

  it('keeps original polygon loops and honours an explicit s off for the 22-gon prism', () => {
    const mesh = parseObj(new Uint8Array(readFileSync('public/samples/polygon-mesh.obj')));
    expect(mesh.stats.vertices).toBe(44);
    expect(mesh.stats.faces).toBe(24);
    expect(mesh.stats.polygonsOver3).toBe(24);
    expect(mesh.stats.maxFaceVertices).toBe(22);
    expect(mesh.polygonOffsets.length).toBe(25);
    expect(mesh.polygonVertices.length).toBe(132);
    expect(mesh.stats.smoothShading).toBe(false);
    expect(mesh.smoothShading).toBe(false);
    // The loops stay intact as the authoritative polygon topology; triangle arrays are
    // only the internal rasterization tessellation used by the WebGL renderer.
    expect([...mesh.polygonVertices.slice(0, 22)]).toEqual([
      14, 21, 19, 12, 4, 2, 0, 1, 3, 5, 11, 6, 7, 8, 10, 16, 17, 20, 18, 15, 9, 13,
    ]);
    expect(mesh.stats.triangles).toBe(84);
  });

  it('defaults to the legacy smooth setting until an s directive turns smoothing off', () => {
    const plain = parse('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    expect(plain.smoothShading).toBe(true);
    expect(parse('s 1\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\ns off\n').smoothShading).toBe(false);
    expect(parse('s off\ns 2\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n').smoothShading).toBe(true);
  });

  it('supports negative indices, n-gons, vt/vn refs, CRLF, BOM and line continuation', () => {
    const mesh = parse(
      '\uFEFFv 0 0 0\r\nv 2 0 0\r\nv 2 1 0\r\nv 1 1 0\r\nv 1 2 0\r\nv 0 2 0\r\n' +
        'vt 0 0\nvn 0 0 1\n' +
        'f -6/-1/-1 -5/-1/-1 -4/-1/-1 -3/-1/-1 \\\r\n -2/-1/-1 -1/-1/-1\r\n',
    );
    expect(mesh.stats.faces).toBe(1);
    expect(mesh.stats.triangles).toBe(4);
    expect(mesh.stats.polygonsOver3).toBe(1);
    expect(mesh.stats.maxFaceVertices).toBe(6);
    expect([...mesh.polygonVertices]).toEqual([0, 1, 2, 3, 4, 5]);
    let area = 0;
    for (let t = 0; t < mesh.stats.triangles; t++) area += triangleArea(mesh, t);
    expect(area).toBeCloseTo(3, 12);
    // L-shape ear clipping: no triangle may escape the concave polygon footprint.
    expect(mesh.triangleFace.length).toBe(4);
    expect([...new Set(mesh.triangleFace)].length).toBe(1);
  });

  it('parses mixed polygon, polyline and point records including negative refs', () => {
    const mesh = parse(`
      v 0 0 0
      v 1 0 0
      v 1 1 0
      v 0 1 0
      v 0 0 1
      v 0 0 2
      v 5 5 5
      o main-surface
      f 1 2 3 4
      o wire
      l 1 5 6
      l -7 -6
      o samples
      p 1 3 5 7
    `);
    expect(mesh.stats.faces).toBe(1);
    expect(mesh.stats.triangles).toBe(2);
    expect(mesh.stats.lineRecords).toBe(2);
    expect(mesh.stats.lineSegments).toBe(3);
    expect([...mesh.lineSegments]).toEqual([0, 4, 4, 5, 0, 1]);
    expect(mesh.stats.points).toBe(4);
    expect([...mesh.points]).toEqual([0, 2, 4, 6]);
    expect(mesh.stats.objects.map((o) => [o.name, o.faces, o.lines, o.points])).toEqual([
      ['main-surface', 1, 0, 0],
      ['wire', 0, 2, 0],
      ['samples', 0, 0, 4],
    ]);
    expect(mesh.vertexUsed[6]).toBe(1);
    expect(mesh.vertexUsed[3]).toBe(1);
  });

  it('treats a vertex-only OBJ as an inferred point cloud', () => {
    const mesh = parse('v 0 0 0\nv 1 2 3\nv -4 5 -6\n');
    expect(mesh.stats.faces).toBe(0);
    expect(mesh.stats.points).toBe(3);
    expect(mesh.stats.inferredPoints).toBe(true);
    expect([...mesh.points]).toEqual([0, 1, 2]);
    expect([...mesh.vertexUsed]).toEqual([1, 1, 1]);
  });

  it('records groups, objects, materials and vertex colors', () => {
    const mesh = parse(`
      v 0 0 0 1 0 0
      v 1 0 0 0 1 0
      v 0 1 0 0 0 1
      v 2 0 0 255 128 0
      usemtl red
      g group-a
      f 1 2 3
      usemtl blue
      f 2 4 3
    `);
    expect(mesh.colors).not.toBeNull();
    expect([...(mesh.colors as Float32Array).slice(0, 3)]).toEqual([1, 0, 0]);
    expect((mesh.colors as Float32Array)[9]).toBeCloseTo(1, 6);
    expect(mesh.stats.materials).toEqual(['red', 'blue']);
    expect(mesh.stats.objects[0].name).toBe('group-a');
    expect(mesh.stats.objects[0].faces).toBe(2);
    expect(mesh.stats.hasColors).toBe(true);
  });

  it('skips malformed geometry with warnings instead of throwing', () => {
    const mesh = parse(`
      v 0 0 0
      v 1 0 abc
      v 0 1 0
      f 1 2 3
      f 1 2 99
      f 1 1 2
      l 1 99
      p 99
    `);
    expect(mesh.stats.faces).toBe(1);
    expect(mesh.stats.triangles).toBe(1);
    expect(mesh.stats.lineRecords).toBe(0);
    expect(mesh.stats.points).toBe(0);
    expect(mesh.stats.warnings).toBeGreaterThanOrEqual(5);
  });

  it('handles empty, whitespace-only and comment-only files', () => {
    for (const text of ['', '  \r\n\n', '# nothing\n# here\n']) {
      const mesh = parse(text);
      expect(mesh.stats.vertices).toBe(0);
      expect(mesh.stats.triangles).toBe(0);
      expect(mesh.positions.length).toBe(0);
      expect(mesh.polygonOffsets.length).toBe(1);
    }
  });

  it('keeps full Float64 precision for huge and tiny coordinates', () => {
    const mesh = parse(`
      v 123456789012345.125 0.0000000123456789 -0.000000000123
      v 123456789012346.125 0.0000000123456790 -0.000000000124
      v 123456789012345.125 0.0000000133456789 -0.000000000123
      f 1 2 3
    `);
    expect(mesh.positions[0]).toBe(Number('123456789012345.125'));
    expect(mesh.positions[1]).toBe(Number('0.0000000123456789'));
    expect(mesh.positions[3]).toBe(Number('123456789012346.125'));
    expect(formatCoordinate(mesh.positions[1], 10)).toBe('0.0000000123');
    expect(formatCoordinate(Number('1.23456789e-12'), 10)).toBe('0.0000000000');
    expect(formatCoordinate(Number('1.23456789e-12'), 12)).toBe('0.000000000001');
    expect(formatCoordinate(mesh.positions[0], 10)).toBe('123456789012345.1250000000');
    expect(mesh.bounds.min[0]).toBe(Number('123456789012345.125'));
    expect(mesh.bounds.max[0]).toBe(Number('123456789012346.125'));
  });

  it('handles astronomically scaled models without overflow in bounds/normals', () => {
    const mesh = parse(`
      v 1e150 0 0
      v 1.00000000000001e150 0 0
      v 1e150 1e135 0
      f 1 2 3
    `);
    expect(Number.isFinite(mesh.radius)).toBe(true);
    expect(mesh.radius).toBeGreaterThan(1e134);
    expect(Number.isFinite(mesh.vertexNormals[0])).toBe(true);
    const tiny = parse('v 1e-150 0 0\nv 2e-150 0 0\nv 1e-150 1e-150 0\nf 1 2 3\n');
    expect(tiny.radius).toBeGreaterThan(0);
    expect(Number.isFinite(tiny.radius)).toBe(true);
    expect(Number.isFinite(tiny.vertexNormals[2])).toBe(true);
  });

  it('reports bounded parse progress', () => {
    const values: number[] = [];
    parseObj(enc.encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), (p) => values.push(p));
    expect(values[0]).toBe(0);
    expect(values[values.length - 1]).toBe(1);
    expect(values.every((v) => v >= 0 && v <= 1)).toBe(true);
  });
});
