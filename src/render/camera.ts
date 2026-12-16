import { clamp } from '../geometry/format';

export type Vec3 = [number, number, number];
export type ViewPreset = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
export type ProjectionMode = 'perspective' | 'orthographic';

export interface CameraBasis {
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  dir: Vec3;
  position: Vec3;
  distance: number;
  tanHalf: number;
  aspect: number;
  near: number;
  far: number;
}

export interface Ray {
  origin: Vec3;
  dir: Vec3;
}

const WORLD_UP: Vec3 = [0, 0, 1];
export const HOME_YAW = -0.95;
export const HOME_PITCH = 0.38;
export const FOV_Y = (35 * Math.PI) / 180;

function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v: readonly number[]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 0) || !Number.isFinite(l)) return [1, 0, 0];
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Approximate spacing between adjacent doubles at this magnitude. */
function ulpAt(value: number): number {
  const abs = Math.abs(value);
  if (!Number.isFinite(abs) || abs === 0) return Number.MIN_VALUE;
  return Math.pow(2, Math.floor(Math.log2(abs)) - 52);
}

/**
 * Double-precision orbit camera. World-space camera state is kept in Float64; the renderer
 * later normalizes it by the scene unit and splits translations into double-single pairs.
 */
export class OrbitCamera {
  target: Vec3 = [0, 0, 0];
  distance = 4;
  yaw = HOME_YAW;
  pitch = HOME_PITCH;
  fovY = FOV_Y;
  aspect = 16 / 9;
  sceneRadius = 1;
  /** Center of the visible scene bounds; used for off-centre clipping margins. */
  sceneCenter: Vec3 = [0, 0, 0];
  near = 0.1;
  far = 100;
  minDistance = 1e-10;
  maxDistance = 1e6;
  projection: ProjectionMode = 'perspective';
  private readonly view = new Float32Array(9);
  private readonly viewHi = new Float32Array(9);
  private readonly viewLo = new Float32Array(9);

  constructor() {
    this.setSceneRadius(1);
    this.updateClip();
  }

  setSceneRadius(radius: number): void {
    const r = Number.isFinite(radius) && radius > 0 ? radius : 1;
    this.sceneRadius = r;
    // Camera-target offsets must stay representable as doubles and large enough for the
    // GPU's float32 perspective interpolation. Below ~5e-6 scene radii (or a few ULPs of
    // the scene coordinates) giant single triangles end up with sub-ULP clip-space depth
    // and produce z-fighting-like checkerboards after an extreme zoom-in / rotate sequence.
    // 5e-6 R still allows 2×10^5x magnification, far beyond the 1e-8-layer use case.
    const coordUlp = Math.max(
      ulpAt(this.sceneCenter[0]),
      ulpAt(this.sceneCenter[1]),
      ulpAt(this.sceneCenter[2]),
    );
    this.minDistance = Math.max(r * 5e-6, coordUlp * 4, 1e-300);
    this.maxDistance = Math.min(Math.max(r * 1e5, r * 10), Number.MAX_VALUE / 8);
    this.minDistance = Math.min(this.minDistance, this.maxDistance * 0.5);
    this.distance = clamp(this.distance, this.minDistance, this.maxDistance);
  }

  /**
   * Update the scene bounds used for clipping after a visibility toggle. This deliberately
   * does NOT clamp distance or recompute minDistance / maxDistance: hiding and re-showing a
   * model must leave the camera pose (and the current zoom) exactly where it was. The zoom
   * guards are refreshed by the next fit / load / removal, never by a visibility toggle.
   */
  setSceneBounds(center: readonly number[], radius: number): void {
    const r = Number.isFinite(radius) && radius > 0 ? radius : 1;
    this.sceneCenter = [center[0], center[1], center[2]];
    this.sceneRadius = r;
    this.updateClip();
  }

  setAspect(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    this.aspect = clamp(aspect, 0.05, 50);
  }

  setProjection(mode: ProjectionMode): void {
    if (mode !== 'perspective' && mode !== 'orthographic') return;
    this.projection = mode;
    this.updateClip();
  }

  /** Fit a sphere while keeping the current viewing direction. */
  fit(center: readonly number[], radius: number, aspect = this.aspect): void {
    this.aspect = clamp(aspect, 0.05, 50);
    this.sceneCenter = [center[0], center[1], center[2]];
    this.setSceneRadius(radius);
    this.target = [center[0], center[1], center[2]];
    const halfX = Math.atan(Math.tan(this.fovY / 2) * this.aspect);
    const sinHalf = Math.min(Math.sin(this.fovY / 2), Math.sin(halfX));
    const fitDistance = (this.sceneRadius * 1.12) / Math.max(sinHalf, 1e-6);
    this.distance = clamp(fitDistance, this.minDistance, this.maxDistance);
    this.updateClip();
  }

  resetView(center: readonly number[], radius: number, aspect = this.aspect): void {
    this.yaw = HOME_YAW;
    this.pitch = HOME_PITCH;
    this.fit(center, radius, aspect);
  }

  setPreset(preset: ViewPreset): void {
    const halfPi = Math.PI / 2;
    switch (preset) {
      case 'front':
        this.yaw = -halfPi;
        this.pitch = 0.001;
        break;
      case 'back':
        this.yaw = halfPi;
        this.pitch = 0.001;
        break;
      case 'right':
        this.yaw = 0;
        this.pitch = 0.001;
        break;
      case 'left':
        this.yaw = Math.PI;
        this.pitch = 0.001;
        break;
      case 'top':
        this.yaw = -halfPi;
        this.pitch = 1.5;
        break;
      case 'bottom':
        this.yaw = -halfPi;
        this.pitch = -1.5;
        break;
      default:
        this.yaw = HOME_YAW;
        this.pitch = HOME_PITCH;
    }
  }

  basis(): CameraBasis {
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const dir: Vec3 = [cp * Math.cos(this.yaw), cp * Math.sin(this.yaw), sp];
    const forward: Vec3 = [-dir[0], -dir[1], -dir[2]];
    let right = cross(forward, WORLD_UP);
    if (Math.hypot(right[0], right[1], right[2]) < 1e-8) right = [1, 0, 0];
    right = normalize(right);
    const up = normalize(cross(right, forward));
    const position: Vec3 = [
      this.target[0] + dir[0] * this.distance,
      this.target[1] + dir[1] * this.distance,
      this.target[2] + dir[2] * this.distance,
    ];
    return {
      right,
      up,
      forward,
      dir,
      position,
      distance: this.distance,
      tanHalf: Math.tan(this.fovY / 2),
      aspect: this.aspect,
      near: this.near,
      far: this.far,
    };
  }

  /** Column-major mat3 mapping world directions into view space. */
  viewRotation(): Float32Array {
    const b = this.basis();
    const v = this.view;
    // Column-major storage of the world→view change-of-basis matrix whose ROWS are
    // right, up and -forward. (Passing basis vectors as columns would transpose it.)
    v[0] = b.right[0];
    v[1] = b.up[0];
    v[2] = -b.forward[0];
    v[3] = b.right[1];
    v[4] = b.up[1];
    v[5] = -b.forward[1];
    v[6] = b.right[2];
    v[7] = b.up[2];
    v[8] = -b.forward[2];
    return v;
  }

  /**
   * Double-single view rotation: each entry is split into high and low float32 parts.
   * The vertex shader uses these two mat3 values to perform the rotation with Dekker
   * error-free products, so sub-pixel cancellation at extreme zoom stays accurate.
   */
  viewRotationParts(): { hi: Float32Array; lo: Float32Array } {
    const b = this.basis();
    const entries = [
      b.right[0], b.up[0], -b.forward[0],
      b.right[1], b.up[1], -b.forward[1],
      b.right[2], b.up[2], -b.forward[2],
    ];
    for (let i = 0; i < 9; i++) {
      const hi = Math.fround(entries[i]);
      this.viewHi[i] = hi;
      this.viewLo[i] = Math.fround(entries[i] - hi);
    }
    return { hi: this.viewHi, lo: this.viewLo };
  }

  /** Double-precision view-space translation for a model anchor, in scene units. */
  viewTranslation(anchor: readonly number[], unit: number): Vec3 {
    const b = this.basis();
    const dx = (anchor[0] - this.target[0]) / unit;
    const dy = (anchor[1] - this.target[1]) / unit;
    const dz = (anchor[2] - this.target[2]) / unit;
    return [
      b.right[0] * dx + b.right[1] * dy + b.right[2] * dz,
      b.up[0] * dx + b.up[1] * dy + b.up[2] * dz,
      -b.forward[0] * dx - b.forward[1] * dy - b.forward[2] * dz - this.distance / unit,
    ];
  }

  /**
   * @param out column-major projection matrix destination
   * @param unit scene unit used by the GPU vertex shader; near / far are divided by it so the
   *             clip planes stay in the same normalized space as the rendered view positions.
   */
  projectionMatrix(out = new Float32Array(16), unit = 1): Float32Array {
    const f = 1 / Math.tan(this.fovY / 2);
    const n = this.near / unit;
    const fa = this.far / unit;
    out.fill(0);
    if (this.projection === 'orthographic') {
      // Orthographic frame height = distance * tan(fov/2), so toggling the projection at
      // the current target keeps the apparent size of the focused subject unchanged.
      const halfHeight = (this.distance * Math.tan(this.fovY / 2)) / unit;
      const halfWidth = halfHeight * this.aspect;
      out[0] = 1 / halfWidth;
      out[5] = 1 / halfHeight;
      out[10] = -2 / (fa - n);
      out[14] = -(fa + n) / (fa - n);
      out[15] = 1;
      return out;
    }
    out[0] = f / this.aspect;
    out[5] = f;
    out[10] = (fa + n) / (n - fa);
    out[11] = -1;
    out[14] = (2 * fa * n) / (n - fa);
    return out;
  }

  updateClip(): void {
    const D = this.distance;
    const R = this.sceneRadius;
    const dx = this.sceneCenter[0] - this.target[0];
    const dy = this.sceneCenter[1] - this.target[1];
    const dz = this.sceneCenter[2] - this.target[2];
    const targetOffset = Math.hypot(dx, dy, dz);
    if (this.projection === 'orthographic') {
      // Orthographic depth is linear in the depth buffer. Keep the slab tight around the
      // pivot so deep zooms still resolve 1e-8 layers, while still covering the whole
      // visible scene whenever zoomed out enough (including an off-centre orbit pivot).
      const halfDepth = Math.max(D * 0.75, Math.min(R * 1.25 + targetOffset, D * 3));
      const near = Math.max(D - halfDepth, D * 0.01);
      const far = D + halfDepth;
      this.near = Number.isFinite(near) && near > 0 ? near : Math.max(D * 0.01, 1e-300);
      this.far = Number.isFinite(far) && far > this.near ? far : this.near + Math.max(D, R);
      return;
    }
    // Clipping margins must account for the pivot being wherever the user last zoomed /
    // panned, not necessarily the scene center. Once the orbit pivot is a surface point,
    // rotating around it can put the rest of the mesh closer to the camera than the pivot;
    // a near plane derived only from distance - 1.25R then cuts a jagged hole in the mesh
    // when zooming back out. Padding by `targetOffset + 1.15R` keeps the whole visible
    // scene inside the near plane; `near` is also allowed to relax to 1% of D while zoomed
    // in, which still gives ample depth resolution for 1e-8 layers at high magnification.
    const nearPad = Math.max(R * 1.25, targetOffset + R * 1.15);
    const farPad = Math.max(R * 1.25 + targetOffset, D * 12);
    const near = Math.max(D - nearPad, D * 0.01);
    const far = D + farPad;
    this.near = Number.isFinite(near) && near > 0 ? near : Math.max(D * 0.01, 1e-300);
    this.far = Number.isFinite(far) && far > this.near ? far : this.near + Math.max(D, R);
  }

  copyFrom(other: OrbitCamera): void {
    this.target = [other.target[0], other.target[1], other.target[2]];
    this.sceneCenter = [other.sceneCenter[0], other.sceneCenter[1], other.sceneCenter[2]];
    this.distance = other.distance;
    this.yaw = other.yaw;
    this.pitch = other.pitch;
    this.fovY = other.fovY;
    this.aspect = other.aspect;
    this.sceneRadius = other.sceneRadius;
    this.minDistance = other.minDistance;
    this.maxDistance = other.maxDistance;
    this.near = other.near;
    this.far = other.far;
    this.projection = other.projection;
  }

  orbitBy(dx: number, dy: number): void {
    this.yaw -= dx * 0.006;
    this.pitch = clamp(this.pitch + dy * 0.006, -1.5, 1.5);
    if (this.yaw > Math.PI * 4 || this.yaw < -Math.PI * 4) this.yaw %= Math.PI * 2;
  }

  panBy(dx: number, dy: number, viewportHeight: number): void {
    if (!(viewportHeight > 0)) return;
    const b = this.basis();
    const unitPerPixel = (2 * this.distance * b.tanHalf) / viewportHeight;
    const mx = -dx * unitPerPixel;
    const my = dy * unitPerPixel;
    this.target = [
      this.target[0] + b.right[0] * mx + b.up[0] * my,
      this.target[1] + b.right[1] * mx + b.up[1] * my,
      this.target[2] + b.right[2] * mx + b.up[2] * my,
    ];
    this.updateClip();
  }

  /**
   * Zoom around a screen-space focus. The point under the cursor on the target plane stays
   * anchored while distance changes, enabling precise cursor-directed inspection.
   */
  zoomBy(factor: number, ndcX = 0, ndcY = 0, anchored = true): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const newDistance = clamp(this.distance * factor, this.minDistance, this.maxDistance);
    if (newDistance === this.distance) return;
    if (anchored) {
      const b = this.basis();
      const d = this.distance;
      const px = ndcX * b.tanHalf * b.aspect * d;
      const py = ndcY * b.tanHalf * d;
      const p: Vec3 = [
        this.target[0] + b.right[0] * px + b.up[0] * py,
        this.target[1] + b.right[1] * px + b.up[1] * py,
        this.target[2] + b.right[2] * px + b.up[2] * py,
      ];
      const k = newDistance / d;
      this.target = [
        p[0] + (this.target[0] - p[0]) * k,
        p[1] + (this.target[1] - p[1]) * k,
        p[2] + (this.target[2] - p[2]) * k,
      ];
    }
    this.distance = newDistance;
    this.updateClip();
  }

  zoomAtPixel(factor: number, x: number, y: number, width: number, height: number): void {
    const ndcX = (x / width) * 2 - 1;
    const ndcY = 1 - (y / height) * 2;
    this.zoomBy(factor, ndcX, ndcY, true);
  }

  /**
   * Dolly towards a real world-space point (usually the surface point under the cursor).
   * The camera travels along the line between the old camera and that point, so a hit on
   * the model stays under the cursor even at extreme zoom levels. Unlike anchoring on a
   * point of the target plane this does not accumulate focal-plane drift when the cursor is
   * slightly off-centre and the geometry is only a few 1e-8 layers thick.
   */
  zoomTowardPoint(factor: number, point: readonly number[]): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const newDistance = clamp(this.distance * factor, this.minDistance, this.maxDistance);
    if (newDistance === this.distance) return;
    const k = newDistance / this.distance;
    this.target = [
      point[0] + (this.target[0] - point[0]) * k,
      point[1] + (this.target[1] - point[1]) * k,
      point[2] + (this.target[2] - point[2]) * k,
    ];
    this.distance = newDistance;
    this.updateClip();
  }

  rayFromScreen(x: number, y: number, width: number, height: number): Ray {
    const b = this.basis();
    const ndcX = (x / width) * 2 - 1;
    const ndcY = 1 - (y / height) * 2;
    if (this.projection === 'orthographic') {
      // Parallel rays in orthographic mode. The image plane passes through the target;
      // each ray starts at its own point on that plane.
      const px = ndcX * b.tanHalf * b.aspect * this.distance;
      const py = ndcY * b.tanHalf * this.distance;
      return {
        origin: [
          this.target[0] - b.forward[0] * this.distance + b.right[0] * px + b.up[0] * py,
          this.target[1] - b.forward[1] * this.distance + b.right[1] * px + b.up[1] * py,
          this.target[2] - b.forward[2] * this.distance + b.right[2] * px + b.up[2] * py,
        ],
        dir: [b.forward[0], b.forward[1], b.forward[2]],
      };
    }
    const dir = normalize([
      b.forward[0] + b.right[0] * ndcX * b.tanHalf * b.aspect + b.up[0] * ndcY * b.tanHalf,
      b.forward[1] + b.right[1] * ndcX * b.tanHalf * b.aspect + b.up[1] * ndcY * b.tanHalf,
      b.forward[2] + b.right[2] * ndcX * b.tanHalf * b.aspect + b.up[2] * ndcY * b.tanHalf,
    ]);
    return {
      origin: [
        this.target[0] - b.forward[0] * this.distance,
        this.target[1] - b.forward[1] * this.distance,
        this.target[2] - b.forward[2] * this.distance,
      ],
      dir,
    };
  }

  /**
   * View ray passing through a world-space point. Perspective rays converge on the fixed
   * camera origin; orthographic rays are parallel to forward with a per-point origin.
   */
  rayThroughPoint(point: readonly number[]): Ray {
    const b = this.basis();
    if (this.projection === 'orthographic') {
      const depth = this.distance + (point[0] - this.target[0]) * b.forward[0] + (point[1] - this.target[1]) * b.forward[1] + (point[2] - this.target[2]) * b.forward[2];
      return {
        origin: [point[0] - b.forward[0] * depth, point[1] - b.forward[1] * depth, point[2] - b.forward[2] * depth],
        dir: [b.forward[0], b.forward[1], b.forward[2]],
      };
    }
    const origin: Vec3 = [
      this.target[0] - b.forward[0] * this.distance,
      this.target[1] - b.forward[1] * this.distance,
      this.target[2] - b.forward[2] * this.distance,
    ];
    const dx = point[0] - origin[0];
    const dy = point[1] - origin[1];
    const dz = point[2] - origin[2];
    const len = Math.hypot(dx, dy, dz);
    return { origin, dir: len > 0 ? [dx / len, dy / len, dz / len] : [b.forward[0], b.forward[1], b.forward[2]] };
  }

  /** Project a world-space point into CSS pixels. */
  project(point: readonly number[], width: number, height: number): { x: number; y: number; depth: number; onScreen: boolean } {
    const b = this.basis();
    const rx = point[0] - this.target[0];
    const ry = point[1] - this.target[1];
    const rz = point[2] - this.target[2];
    const vx = rx * b.right[0] + ry * b.right[1] + rz * b.right[2];
    const vy = rx * b.up[0] + ry * b.up[1] + rz * b.up[2];
    // The camera sits at target - forward * distance, so depth from the camera grows with
    // the forward component of (point - target). It is D + dot(rel, forward), not D - dot(...).
    const viewZ = this.distance + (rx * b.forward[0] + ry * b.forward[1] + rz * b.forward[2]);
    if (!(viewZ > 0)) return { x: NaN, y: NaN, depth: viewZ, onScreen: false };
    const ortho = this.projection === 'orthographic';
    const denomX = ortho ? this.distance * b.tanHalf * b.aspect : viewZ * b.tanHalf * b.aspect;
    const denomY = ortho ? this.distance * b.tanHalf : viewZ * b.tanHalf;
    const nx = vx / denomX;
    const ny = vy / denomY;
    const x = (nx * 0.5 + 0.5) * width;
    const y = (1 - (ny * 0.5 + 0.5)) * height;
    return { x, y, depth: viewZ, onScreen: Number.isFinite(x) && Number.isFinite(y) && nx >= -1 && nx <= 1 && ny >= -1 && ny <= 1 };
  }

  /** Normalized view-space depth of a world point (positive in front of camera). */
  viewDepth(point: readonly number[], unit: number): number {
    const b = this.basis();
    const dx = (point[0] - this.target[0]) / unit;
    const dy = (point[1] - this.target[1]) / unit;
    const dz = (point[2] - this.target[2]) / unit;
    return this.distance / unit + (b.forward[0] * dx + b.forward[1] * dy + b.forward[2] * dz);
  }
}
