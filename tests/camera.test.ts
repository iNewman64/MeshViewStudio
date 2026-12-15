import { describe, expect, it } from 'vitest';
import { OrbitCamera } from '../src/render/camera';
import { formatCoordinate } from '../src/geometry/format';

function matVec3(hi: Float32Array, lo: Float32Array, v: readonly number[]): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  for (let r = 0; r < 3; r++) {
    let sum = 0;
    for (let c = 0; c < 3; c++) sum += (hi[c * 3 + r] + lo[c * 3 + r]) * v[c];
    out[r] = sum;
  }
  return out;
}

describe('OrbitCamera', () => {
  it('builds a column-major world→view rotation that maps view axes to dot products', () => {
    const cam = new OrbitCamera();
    cam.target = [11.25, -4.5, 2.75];
    cam.distance = 7.3;
    cam.yaw = -0.83;
    cam.pitch = 0.41;
    const b = cam.basis();
    const { hi, lo } = cam.viewRotationParts();
    for (const v of [[1, 2, 3], [-0.4, 0.9, 0.2], [5, 0, -3.2]] as [number, number, number][]) {
      const mapped = matVec3(hi, lo, v);
      const expected = [
        v[0] * b.right[0] + v[1] * b.right[1] + v[2] * b.right[2],
        v[0] * b.up[0] + v[1] * b.up[1] + v[2] * b.up[2],
        -(v[0] * b.forward[0] + v[1] * b.forward[1] + v[2] * b.forward[2]),
      ];
      expect(mapped[0]).toBeCloseTo(expected[0], 5);
      expect(mapped[1]).toBeCloseTo(expected[1], 5);
      expect(mapped[2]).toBeCloseTo(expected[2], 5);
    }
  });

  it('rayFromScreen uses a fixed camera origin and varies the direction per pixel', () => {
    const cam = new OrbitCamera();
    cam.resetView([0, 0, 0], 2, 16 / 9);
    const center = cam.rayFromScreen(400, 300, 800, 600);
    const right = cam.rayFromScreen(620, 300, 800, 600);
    const top = cam.rayFromScreen(400, 140, 800, 600);
    expect(center.origin[0]).toBeCloseTo(right.origin[0], 12);
    expect(center.origin[1]).toBeCloseTo(right.origin[1], 12);
    expect(center.origin[2]).toBeCloseTo(right.origin[2], 12);
    expect(center.dir[0]).not.toBeCloseTo(right.dir[0], 5);
    // Center ray must pass through the camera target.
    const b = cam.basis();
    expect(center.dir[0]).toBeCloseTo(b.forward[0], 12);
    expect(center.dir[1]).toBeCloseTo(b.forward[1], 12);
    expect(center.dir[2]).toBeCloseTo(b.forward[2], 12);
    // Right/top screen rays tilt toward the camera right / up vectors.
    const dotR = center.dir[0] * right.dir[0] + center.dir[1] * right.dir[1] + center.dir[2] * right.dir[2];
    expect(right.dir[0] * b.right[0] + right.dir[1] * b.right[1] + right.dir[2] * b.right[2]).toBeGreaterThan(0);
    expect(right.dir[0] * b.up[0] + right.dir[1] * b.up[1] + right.dir[2] * b.up[2]).toBeLessThan(1e-9);
    expect(top.dir[0] * b.up[0] + top.dir[1] * b.up[1] + top.dir[2] * b.up[2]).toBeGreaterThan(0);
    expect(dotR).toBeLessThan(1);
  });

  it('project and rayFromScreen are consistent for general world points', () => {
    const cam = new OrbitCamera();
    cam.resetView([1e9 + 0.5, -1e9 + 0.5, 5e-9], Math.SQRT1_2, 866 / 785);
    const p: [number, number, number] = [1e9 + 0.372, -1e9 + 0.619, 1e-8];
    const w = 866;
    const h = 785;
    const s = cam.project(p, w, h);
    expect(s.onScreen).toBe(true);
    const ray = cam.rayFromScreen(s.x, s.y, w, h);
    // Reconstruct the hit on a plane through the target; the point must lie on the ray.
    const b = cam.basis();
    const denom = ray.dir[0] * b.forward[0] + ray.dir[1] * b.forward[1] + ray.dir[2] * b.forward[2];
    const t = cam.distance / denom;
    const hit = [ray.origin[0] + ray.dir[0] * t, ray.origin[1] + ray.dir[1] * t, ray.origin[2] + ray.dir[2] * t];
    // The projection plane point differs from p, but the ray must pass through p exactly.
    const vx = p[0] - ray.origin[0];
    const vy = p[1] - ray.origin[1];
    const vz = p[2] - ray.origin[2];
    const crossLen = Math.hypot(
      vy * ray.dir[2] - vz * ray.dir[1],
      vz * ray.dir[0] - vx * ray.dir[2],
      vx * ray.dir[1] - vy * ray.dir[0],
    );
    expect(crossLen / cam.distance).toBeLessThan(1e-6);
    expect(hit[0]).toBeTypeOf('number');
  });

  it('zoomTowardPoint keeps a picked surface point at its cursor position', () => {
    const cam = new OrbitCamera();
    cam.resetView([0, 0, 0], 1, 16 / 9);
    const p: [number, number, number] = [0.21, -0.33, 0.44];
    const before = cam.project(p, 1600, 900);
    for (const factor of [0.7, 0.7, 0.4, 0.4, 0.2, 0.1]) {
      cam.zoomTowardPoint(factor, p);
      const after = cam.project(p, 1600, 900);
      expect(after.x).toBeCloseTo(before.x, 6);
      expect(after.y).toBeCloseTo(before.y, 6);
    }
    expect(cam.distance).toBeLessThan(0.05);
  });

  it('formats sub-resolution coordinates as clean zero at the selected decimal precision', () => {
    expect(formatCoordinate(-Number('1.23456789e-12'), 10)).toBe('0.0000000000');
    expect(formatCoordinate(Number('1.23456789e-12'), 10)).toBe('0.0000000000');
    expect(formatCoordinate(Number('1.23456789e-12'), 12)).toBe('0.000000000001');
    expect(formatCoordinate(-0, 10)).toBe('0.0000000000');
  });

  it('clamps the minimum zoom distance above the coordinate ULP and the raster precision floor', () => {
    const cam = new OrbitCamera();
    cam.resetView([1e9, -1e9, 0], 0.707, 866 / 785);
    expect(cam.minDistance).toBeGreaterThanOrEqual(0.707 * 5e-6);
    expect(cam.minDistance).toBeGreaterThanOrEqual(Math.pow(2, Math.floor(Math.log2(1e9)) - 52) * 4 * 0.999);
    // Repeated huge dolly-ins stop at the guard instead of entering the sub-ULP zone.
    for (let i = 0; i < 40; i++) cam.zoomTowardPoint(0.2, [1e9 + 0.3, -1e9 + 0.2, 1e-8]);
    expect(cam.distance).toBeGreaterThanOrEqual(cam.minDistance);
    expect(cam.distance).toBeLessThan(1e-5);
    expect(Number.isFinite(cam.near) && cam.near > 0).toBe(true);
  });

  it('expands near/far around an off-centre orbit pivot so the whole visible scene stays in the frustum', () => {
    const cam = new OrbitCamera();
    cam.fit([0, 0, 0], 1, 1);
    cam.yaw = 0;
    cam.pitch = 0;
    cam.distance = 2;
    cam.target = [1.8, 0, 0];
    cam.updateClip();
    // Camera looks along -X from (3.8,0,0). The scene bounding sphere around the origin
    // spans depth [3.8-1, 3.8+1] = [2.8, 4.8] along forward. The old D - 1.25R near plane
    // (0.75) cut a large hole in the mesh; the new pivot-aware margin must contain it.
    expect(cam.near).toBeLessThanOrEqual(2.8 + 1e-9);
    expect(cam.far).toBeGreaterThanOrEqual(4.8 - 1e-9);

    // A centred fit still gets the tighter original near plane for depth resolution.
    cam.target = [0, 0, 0];
    cam.distance = 3.7;
    cam.updateClip();
    expect(cam.near).toBeCloseTo(3.7 - 1.25, 6);
    expect(cam.near).toBeLessThanOrEqual(3.7 - 1);
    expect(cam.far).toBeGreaterThanOrEqual(3.7 + 1);
  });
});
