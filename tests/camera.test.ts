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

  it('orthographic projection preserves framing at the target and uses parallel screen rays', () => {
    const cam = new OrbitCamera();
    cam.resetView([0.5, -0.25, 0.125], 2, 16 / 9);
    const distance = cam.distance;
    const target = [...cam.target];
    cam.setProjection('orthographic');
    expect(cam.distance).toBe(distance);
    expect(cam.target).toEqual(target);

    const m = cam.projectionMatrix(new Float32Array(16), 1);
    expect(m[15]).toBe(1);
    expect(Math.abs(m[11])).toBeLessThan(1e-9);
    expect(Math.abs(m[3])).toBeLessThan(1e-9);
    const zNear = m[10] * -cam.near + m[14];
    const zFar = m[10] * -cam.far + m[14];
    expect(zNear).toBeCloseTo(-1, 5);
    expect(zFar).toBeCloseTo(1, 5);

    const w = 1600;
    const h = 900;
    const center = cam.project(target, w, h);
    expect(center.x).toBeCloseTo(w / 2, 6);
    expect(center.y).toBeCloseTo(h / 2, 6);
    const b = cam.basis();
    const halfWidthAtTarget = distance * Math.tan(cam.fovY / 2) * cam.aspect;
    const rightEdge = [0, 1, 2].map((i) => target[i] + b.right[i] * halfWidthAtTarget);
    expect(cam.project(rightEdge, w, h).x).toBeCloseTo(w, 4);

    const left = cam.rayFromScreen(120, 180, w, h);
    const right = cam.rayFromScreen(w - 70, h - 90, w, h);
    expect(left.dir).toEqual(right.dir);
    expect(right.dir[0]).toBeCloseTo(b.forward[0], 12);
    expect(right.dir[1]).toBeCloseTo(b.forward[1], 12);
    expect(right.dir[2]).toBeCloseTo(b.forward[2], 12);
    const onRay = [0, 1, 2].map((i) => left.origin[i] + left.dir[i] * distance * 0.37);
    const p = cam.project(onRay, w, h);
    expect(p.x).toBeCloseTo(120, 5);
    expect(p.y).toBeCloseTo(180, 5);

    // A point ray starts on the image plane through the target and is parallel to forward.
    const arbitrary: [number, number, number] = [0.9, 0.2, -0.4];
    const through = cam.rayThroughPoint(arbitrary);
    expect(through.dir).toEqual(right.dir);
    const along = cam.project([arbitrary[0] + through.dir[0] * 0.42, arbitrary[1] + through.dir[1] * 0.42, arbitrary[2] + through.dir[2] * 0.42], w, h);
    const original = cam.project(arbitrary, w, h);
    expect(along.x).toBeCloseTo(original.x, 5);
    expect(along.y).toBeCloseTo(original.y, 5);

    // Orthographic dolly along the cursor ray keeps the picked point under the cursor.
    const before = cam.project(arbitrary, w, h);
    for (const factor of [0.6, 0.4, 0.2]) {
      cam.zoomTowardPoint(factor, arbitrary);
      const after = cam.project(arbitrary, w, h);
      expect(after.x).toBeCloseTo(before.x, 4);
      expect(after.y).toBeCloseTo(before.y, 4);
    }
  });

  it('orthographic clipping covers the visible scene and keeps enough linear depth resolution when zoomed in', () => {
    const cam = new OrbitCamera();
    cam.resetView([0, 0, 0], 1, 16 / 9);
    cam.setProjection('orthographic');
    expect(cam.near).toBeLessThanOrEqual(cam.distance - 1 + 1e-9);
    expect(cam.far).toBeGreaterThanOrEqual(cam.distance + 1 - 1e-9);

    // Same off-centre scene as the perspective regression above: the axis-aligned scene
    // spans depth [2.8, 4.8] from the camera.
    cam.fit([0, 0, 0], 1, 1);
    cam.yaw = 0;
    cam.pitch = 0;
    cam.distance = 2;
    cam.target = [1.8, 0, 0];
    cam.updateClip();
    expect(cam.near).toBeLessThanOrEqual(2.8 + 1e-9);
    expect(cam.far).toBeGreaterThanOrEqual(4.8 - 1e-9);

    // At the deep-zoom floor, a linear 24-bit depth buffer must still separate 1e-8 layers.
    cam.resetView([1e9, -1e9, 0], Math.SQRT1_2, 866 / 785);
    cam.setProjection('orthographic');
    cam.distance = Math.SQRT1_2 * 5e-6;
    cam.updateClip();
    const depthStep = (cam.far - cam.near) / 2 ** 24;
    expect(depthStep).toBeLessThan(1e-8);
    expect(cam.far - cam.near).toBeLessThan(1e-4); // zoomed-in slab no longer covers the full scene
  });

  it('setSceneBounds updates visibility clipping without moving the camera or changing its zoom guards', () => {
    const cam = new OrbitCamera();
    cam.resetView([0, 0, 0], Math.SQRT1_2, 866 / 785);
    const point: [number, number, number] = [0.2, -0.15, 0.3];
    for (let i = 0; i < 60; i++) cam.zoomTowardPoint(0.72, point);
    expect(cam.distance).toBeLessThan(4e-6);
    const before = {
      distance: cam.distance,
      target: [...cam.target],
      yaw: cam.yaw,
      pitch: cam.pitch,
      minDistance: cam.minDistance,
      maxDistance: cam.maxDistance,
    };

    // A visibility change may replace the scene bounds (and therefore the clip range), but
    // it must not re-clamp the tightly zoomed pose or rewrite the zoom guards. Replacing
    // the old fallback radius=1 would clamp this camera from ~3.5e-6 to 5e-6.
    cam.setSceneBounds([0.1, 0, -0.1], 1);
    expect(cam.distance).toBe(before.distance);
    expect(cam.target).toEqual(before.target);
    expect(cam.yaw).toBe(before.yaw);
    expect(cam.pitch).toBe(before.pitch);
    expect(cam.minDistance).toBe(before.minDistance);
    expect(cam.maxDistance).toBe(before.maxDistance);
    expect(cam.sceneRadius).toBe(1);
    expect(cam.sceneCenter).toEqual([0.1, 0, -0.1]);
    expect(cam.near).toBeGreaterThan(0);
    expect(cam.far).toBeGreaterThan(cam.near);

    // Showing the previous model again restores the same bounds; pose is still identical.
    cam.setSceneBounds([0, 0, 0], Math.SQRT1_2);
    expect(cam.distance).toBe(before.distance);
    expect(cam.target).toEqual(before.target);
    expect(cam.yaw).toBe(before.yaw);
    expect(cam.pitch).toBe(before.pitch);
  });
});
