import { clamp } from '../geometry/format';

export type Vec3 = [number, number, number];
export type ViewPreset = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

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
  near = 0.1;
  far = 100;
  minDistance = 1e-10;
  maxDistance = 1e6;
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
    this.minDistance = Math.max(r * 1e-10, 1e-300);
    this.maxDistance = Math.min(Math.max(r * 1e5, r * 10), Number.MAX_VALUE / 8);
    this.distance = clamp(this.distance, this.minDistance, this.maxDistance);
  }

  setAspect(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    this.aspect = clamp(aspect, 0.05, 50);
  }

  /** Fit a sphere while keeping the current viewing direction. */
  fit(center: readonly number[], radius: number, aspect = this.aspect): void {
    this.aspect = clamp(aspect, 0.05, 50);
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
    const fitPad = R * 1.25;
    // Keep the far plane generous while inspecting up close. The depth resolution at the
    // focus is governed mainly by the ratio near / distance: shrinking near linearly with
    // distance preserves sub-nanometre relative depth resolution, while a wide far plane
    // avoids clipping giant triangles at extreme zoom (which can create unstable slivers on
    // some GPU rasterizers). At fit distance this still encloses the whole bounding sphere.
    const near = Math.max(D - fitPad, D * 0.08);
    const far = D + Math.max(fitPad, D * 12);
    this.near = Number.isFinite(near) && near > 0 ? near : Math.max(D * 0.01, 1e-300);
    this.far = Number.isFinite(far) && far > this.near ? far : this.near + Math.max(D, R);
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
    const nx = vx / (viewZ * b.tanHalf * b.aspect);
    const ny = vy / (viewZ * b.tanHalf);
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
