import type {
  FacePick,
  LinePick,
  MeshBuffers,
  PickMode,
  PickedInfo,
  SceneModel,
  VertexPick,
  BVHData,
} from '../types';
import { BVHIndex, type RayHit } from '../geometry/bvh';
import { computePolygonNormal, makeNormalScratch } from '../geometry/objGeometry';
import type { OrbitCamera, Ray } from '../render/camera';

export type BvhStatus = 'none' | 'building' | 'ready' | 'error';

interface BvhState {
  status: BvhStatus;
  index?: BVHIndex;
  error?: string;
}

export interface PickResult {
  info: PickedInfo | null;
  /** True when a visible surface exists but its ray index is still being built. */
  pending: boolean;
}

interface Candidate {
  pick: PickedInfo | null;
  dist: number;
}

const VERTEX_PICK_RADIUS = 10;
const LINE_PICK_RADIUS = 9;
const SCREEN_CELL = 28;

/** Per-view screen-space bucket grid for fast vertex/point probing. */
class ScreenVertexIndex {
  readonly sx: Float32Array;
  readonly sy: Float32Array;
  readonly viewZ: Float32Array;
  readonly next: Int32Array;
  readonly head: Int32Array;
  readonly cols: number;
  readonly rows: number;
  readonly cell: number;
  readonly width: number;
  readonly height: number;

  constructor(mesh: MeshBuffers, camera: OrbitCamera, width: number, height: number) {
    const n = mesh.stats.vertices;
    this.sx = new Float32Array(n);
    this.sy = new Float32Array(n);
    this.viewZ = new Float32Array(n);
    this.next = new Int32Array(n).fill(-1);
    this.width = width;
    this.height = height;
    this.cell = SCREEN_CELL;
    this.cols = Math.max(1, Math.ceil(width / this.cell));
    this.rows = Math.max(1, Math.ceil(height / this.cell));
    this.head = new Int32Array(this.cols * this.rows).fill(-1);

    const b = camera.basis();
    const target = camera.target;
    const D = camera.distance;
    const tan = b.tanHalf;
    const aspect = b.aspect;
    const pos = mesh.positions;
    const used = mesh.vertexUsed;
    const rx = b.right;
    const uy = b.up;
    const fw = b.forward;
    const sx = this.sx;
    const sy = this.sy;
    const vz = this.viewZ;
    const next = this.next;
    const head = this.head;
    const cols = this.cols;
    const rows = this.rows;
    const cell = this.cell;
    const tx = target[0];
    const ty = target[1];
    const tz = target[2];

    for (let i = 0; i < n; i++) {
      if (!used[i]) continue;
      const p = i * 3;
      const dx = pos[p] - tx;
      const dy = pos[p + 1] - ty;
      const dz = pos[p + 2] - tz;
      const depth = D + (dx * fw[0] + dy * fw[1] + dz * fw[2]);
      if (!(depth > 0)) continue;
      const vx = dx * rx[0] + dy * rx[1] + dz * rx[2];
      const vy = dx * uy[0] + dy * uy[1] + dz * uy[2];
      const nx = vx / (depth * tan * aspect);
      const ny = vy / (depth * tan);
      const px = (nx * 0.5 + 0.5) * width;
      const py = (1 - (ny * 0.5 + 0.5)) * height;
      if (!(px >= 0 && px < width && py >= 0 && py < height)) continue;
      const cx = Math.min(cols - 1, Math.floor(px / cell));
      const cy = Math.min(rows - 1, Math.floor(py / cell));
      const bucket = cy * cols + cx;
      sx[i] = px;
      sy[i] = py;
      vz[i] = depth;
      next[i] = head[bucket];
      head[bucket] = i;
    }
  }
}

export class ScenePicker {
  private readonly bvh = new Map<string, BvhState>();
  private readonly screenIndices = new Map<string, ScreenVertexIndex>();
  private readonly pointFlags = new Map<string, Uint8Array>();
  private readonly normalScratch = makeNormalScratch();

  registerModel(model: SceneModel): void {
    const hasFaces = model.mesh.stats.triangles > 0;
    this.bvh.set(model.id, { status: hasFaces ? 'building' : 'none' });
    this.screenIndices.clear();
  }

  removeModel(id: string): void {
    this.bvh.delete(id);
    this.screenIndices.clear();
    this.pointFlags.delete(id);
  }

  markBuilding(id: string): void {
    this.bvh.set(id, { status: 'building' });
  }

  setBVH(id: string, data: BVHData, mesh: MeshBuffers): void {
    const index = new BVHIndex(data, mesh.positions, mesh.triangleIndices);
    this.bvh.set(id, { status: 'ready', index });
  }

  setBvhError(id: string, message: string): void {
    this.bvh.set(id, { status: 'error', error: message });
  }

  bvhStatus(id: string): BvhStatus {
    return this.bvh.get(id)?.status ?? 'none';
  }

  bvhNodeCount(id: string): number {
    return this.bvh.get(id)?.index?.nodeCount ?? 0;
  }

  /** Call after camera, viewport, visibility, or scene changes. */
  invalidate(): void {
    this.screenIndices.clear();
  }

  private bvhIndex(model: SceneModel): BVHIndex | undefined {
    if (model.mesh.stats.triangles === 0) return undefined;
    const state = this.bvh.get(model.id);
    return state?.status === 'ready' ? state.index : undefined;
  }

  private flagsFor(model: SceneModel): Uint8Array {
    let flags = this.pointFlags.get(model.id);
    if (!flags) {
      const n = model.mesh.stats.vertices;
      flags = new Uint8Array(n);
      const pts = model.mesh.points;
      for (let i = 0; i < pts.length; i++) flags[pts[i]] = 1;
      this.pointFlags.set(model.id, flags);
    }
    return flags;
  }

  private makeFacePick(model: SceneModel, triIndex: number, hit: RayHit): FacePick {
    const mesh = model.mesh;
    const faceIndex = mesh.triangleFace[triIndex];
    const start = mesh.polygonOffsets[faceIndex];
    const end = mesh.polygonOffsets[faceIndex + 1];
    const count = end - start;
    const pos = mesh.positions;
    const polyVerts = mesh.polygonVertices;
    const indices: number[] = new Array(count);
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const x0 = pos[polyVerts[start] * 3];
    const y0 = pos[polyVerts[start] * 3 + 1];
    const z0 = pos[polyVerts[start] * 3 + 2];
    for (let i = 0; i < count; i++) {
      const v = polyVerts[start + i];
      indices[i] = v;
      cx += pos[v * 3] - x0;
      cy += pos[v * 3 + 1] - y0;
      cz += pos[v * 3 + 2] - z0;
    }
    cx = x0 + cx / count;
    cy = y0 + cy / count;
    cz = z0 + cz / count;
    const normal = computePolygonNormal(pos, polyVerts, start, count, this.normalScratch);
    return {
      kind: 'face',
      modelId: model.id,
      triangleIndex: triIndex,
      faceIndex,
      polygonSize: count,
      vertexIndices: indices,
      faceNormal: [normal.nx, normal.ny, normal.nz],
      faceCentroid: [cx, cy, cz],
      area: normal.area,
      barycentric: [1 - hit.u - hit.v, hit.u, hit.v],
      point: hit.point,
    };
  }

  private faceRayPick(models: SceneModel[], ray: Ray): { pick: FacePick | null; hit: RayHit | null; pending: boolean } {
    let best: RayHit | null = null;
    let bestModel: SceneModel | null = null;
    let pending = false;
    for (const model of models) {
      if (!model.visible || model.mesh.stats.triangles === 0) continue;
      const index = this.bvhIndex(model);
      if (!index) {
        const status = this.bvh.get(model.id)?.status;
        if (status === 'building' || status === undefined) pending = true;
        continue;
      }
      const hit = index.raycast(ray.origin, ray.dir);
      if (hit && (!best || hit.t < best.t)) {
        best = hit;
        bestModel = model;
      }
    }
    if (!best || !bestModel) return { pick: null, hit: null, pending };
    return { pick: this.makeFacePick(bestModel, best.triIndex, best), hit: best, pending };
  }

  private getScreenIndex(model: SceneModel, camera: OrbitCamera, w: number, h: number): ScreenVertexIndex {
    let idx = this.screenIndices.get(model.id);
    if (!idx) {
      idx = new ScreenVertexIndex(model.mesh, camera, w, h);
      this.screenIndices.set(model.id, idx);
    }
    return idx;
  }

  private isVertexOccluded(model: SceneModel, camera: OrbitCamera, vertexIndex: number): boolean {
    const index = this.bvhIndex(model);
    if (!index) return false;
    const mesh = model.mesh;
    const p = vertexIndex * 3;
    const vx = mesh.positions[p];
    const vy = mesh.positions[p + 1];
    const vz = mesh.positions[p + 2];
    const b = camera.basis();
    const ox = camera.target[0] - b.forward[0] * camera.distance;
    const oy = camera.target[1] - b.forward[1] * camera.distance;
    const oz = camera.target[2] - b.forward[2] * camera.distance;
    const dx = vx - ox;
    const dy = vy - oy;
    const dz = vz - oz;
    const dist = Math.hypot(dx, dy, dz);
    if (!(dist > 0)) return false;
    const hit = index.raycast([ox, oy, oz], [dx / dist, dy / dist, dz / dist]);
    if (!hit) return false;
    const tolerance = Math.max(dist * 1e-5, mesh.radius * 1e-8);
    return hit.t < dist - tolerance;
  }

  private vertexPick(
    models: SceneModel[],
    camera: OrbitCamera,
    w: number,
    h: number,
    x: number,
    y: number,
    standaloneOnly: boolean,
    radius = VERTEX_PICK_RADIUS,
  ): { pick: VertexPick | null; dist: number } {
    const cols = Math.max(1, Math.ceil(w / SCREEN_CELL));
    const rows = Math.max(1, Math.ceil(h / SCREEN_CELL));
    const cx0 = Math.min(cols - 1, Math.max(0, Math.floor((x - radius) / SCREEN_CELL)));
    const cx1 = Math.min(cols - 1, Math.max(0, Math.floor((x + radius) / SCREEN_CELL)));
    const cy0 = Math.min(rows - 1, Math.max(0, Math.floor((y - radius) / SCREEN_CELL)));
    const cy1 = Math.min(rows - 1, Math.max(0, Math.floor((y + radius) / SCREEN_CELL)));
    let best: VertexPick | null = null;
    let bestDist = Infinity;
    let bestModel: SceneModel | null = null;
    const r2 = radius * radius;

    for (const model of models) {
      if (!model.visible || model.mesh.stats.vertices === 0) continue;
      const index = this.getScreenIndex(model, camera, w, h);
      const flags = standaloneOnly ? this.flagsFor(model) : null;
      const mesh = model.mesh;
      const px = index.sx;
      const py = index.sy;
      const head = index.head;
      const next = index.next;
      const idxCols = index.cols;
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          let v = head[cy * idxCols + cx];
          while (v >= 0) {
            if (!flags || flags[v]) {
              const dx = px[v] - x;
              const dy = py[v] - y;
              const d2 = dx * dx + dy * dy;
              if (d2 <= r2) {
                const d = Math.sqrt(d2);
                if (d < bestDist - 1e-6) {
                  // Only test occlusion for candidates that improve the current best.
                  if (!this.isVertexOccluded(model, camera, v)) {
                    bestDist = d;
                    bestModel = model;
                    const p = v * 3;
                    best = {
                      kind: 'vertex',
                      modelId: model.id,
                      vertexIndex: v,
                      standalonePoint: standaloneOnly ? true : this.flagsFor(model)[v] === 1,
                      point: [mesh.positions[p], mesh.positions[p + 1], mesh.positions[p + 2]],
                    };
                  }
                }
              }
            }
            v = next[v];
          }
        }
      }
    }
    if (!best || !bestModel) return { pick: null, dist: Infinity };
    return { pick: best, dist: bestDist };
  }

  private linePick(
    models: SceneModel[],
    camera: OrbitCamera,
    w: number,
    h: number,
    x: number,
    y: number,
    radius = LINE_PICK_RADIUS,
  ): { pick: LinePick | null; dist: number } {
    const b = camera.basis();
    const target = camera.target;
    const D = camera.distance;
    const tan = b.tanHalf;
    const aspect = b.aspect;
    const rx = b.right;
    const uy = b.up;
    const fw = b.forward;
    const tx = target[0];
    const ty = target[1];
    const tz = target[2];
    const project = (pxw: number, pyw: number, pzw: number): [number, number, number] | null => {
      const dx = pxw - tx;
      const dy = pyw - ty;
      const dz = pzw - tz;
      const depth = D + (dx * fw[0] + dy * fw[1] + dz * fw[2]);
      if (!(depth > 0)) return null;
      const vx = dx * rx[0] + dy * rx[1] + dz * rx[2];
      const vy = dx * uy[0] + dy * uy[1] + dz * uy[2];
      return [
        (vx / (depth * tan * aspect) * 0.5 + 0.5) * w,
        (1 - (vy / (depth * tan) * 0.5 + 0.5)) * h,
        depth,
      ];
    };

    // ox,oy,oz relative to target reduce cancellation for huge world coordinates.
    const ox = -b.forward[0] * D;
    const oy = -b.forward[1] * D;
    const oz = -b.forward[2] * D;
    let best: LinePick | null = null;
    let bestDist = Infinity;
    const r2 = radius * radius;
    const rpx = radius;

    for (const model of models) {
      if (!model.visible) continue;
      const seg = model.mesh.lineSegments;
      if (seg.length === 0) continue;
      const pos = model.mesh.positions;
      const mesh = model.mesh;
      const bvh = this.bvhIndex(model);
      for (let s = 0; s < seg.length; s += 2) {
        const va = seg[s] * 3;
        const vb = seg[s + 1] * 3;
        const ax = pos[va];
        const ay = pos[va + 1];
        const az = pos[va + 2];
        const bx = pos[vb];
        const by = pos[vb + 1];
        const bz = pos[vb + 2];
        const pa = project(ax, ay, az);
        const pb = project(bx, by, bz);
        if (!pa || !pb) continue;
        if (
          Math.min(pa[0], pb[0]) > x + rpx ||
          Math.max(pa[0], pb[0]) < x - rpx ||
          Math.min(pa[1], pb[1]) > y + rpx ||
          Math.max(pa[1], pb[1]) < y - rpx
        ) {
          continue;
        }
        const ex = pb[0] - pa[0];
        const ey = pb[1] - pa[1];
        const elen2 = ex * ex + ey * ey;
        let t = elen2 > 1e-18 ? ((x - pa[0]) * ex + (y - pa[1]) * ey) / elen2 : 0;
        t = Math.min(1, Math.max(0, t));
        const qx = pa[0] + ex * t - x;
        const qy = pa[1] + ey * t - y;
        const d2 = qx * qx + qy * qy;
        if (d2 > r2 || d2 >= bestDist) continue;
        let occluded = false;
        if (bvh) {
          // Position relative to target, then the ray stays origin-relative to target.
          const wx = ax - tx + (bx - ax) * t;
          const wy = ay - ty + (by - ay) * t;
          const wz = az - tz + (bz - az) * t;
          const vx = wx - ox;
          const vy = wy - oy;
          const vz = wz - oz;
          const vl = Math.hypot(vx, vy, vz);
          if (vl > 0) {
            const hit = bvh.raycast([ox + tx, oy + ty, oz + tz], [vx / vl, vy / vl, vz / vl]);
            const tol = Math.max(vl * 1e-5, mesh.radius * 1e-8);
            if (hit && hit.t < vl - tol) occluded = true;
          }
        }
        if (occluded) continue;
        const d = Math.sqrt(d2);
        bestDist = d;
        best = {
          kind: 'line',
          modelId: model.id,
          segmentIndex: s / 2,
          endpoints: [seg[s], seg[s + 1]],
          point: [ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t],
          length: Math.hypot(bx - ax, by - ay, bz - az),
        };
      }
    }
    return { pick: best, dist: bestDist };
  }

  pick(
    models: SceneModel[],
    camera: OrbitCamera,
    width: number,
    height: number,
    x: number,
    y: number,
    mode: PickMode,
  ): PickResult {
    const ray = camera.rayFromScreen(x, y, width, height);

    if (mode === 'face') {
      const r = this.faceRayPick(models, ray);
      return { info: r.pick, pending: r.pending };
    }
    if (mode === 'vertex') {
      const r = this.vertexPick(models, camera, width, height, x, y, false);
      return { info: r.pick, pending: false };
    }
    if (mode === 'line') {
      const r = this.linePick(models, camera, width, height, x, y);
      return { info: r.pick, pending: false };
    }

    // Auto: surfaces first when present; otherwise edges / points / vertices near the cursor.
    const faceRes = this.faceRayPick(models, ray);
    if (faceRes.pick) return { info: faceRes.pick, pending: false };
    const lineRes = this.linePick(models, camera, width, height, x, y);
    const pointRes = this.vertexPick(models, camera, width, height, x, y, true);
    if (lineRes.pick && (!pointRes.pick || lineRes.dist <= pointRes.dist)) {
      return { info: lineRes.pick, pending: faceRes.pending };
    }
    if (pointRes.pick) return { info: pointRes.pick, pending: faceRes.pending };
    return { info: null, pending: faceRes.pending };
  }
}
