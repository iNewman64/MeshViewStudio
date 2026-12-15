import type {
  FacePick,
  LinePick,
  MeshBuffers,
  PickMode,
  PickedInfo,
  SceneModel,
  VertexPick,
  BVHData,
  EdgeTopologyData,
  EdgePick,
  AdjacentFaceInfo,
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
const SCREEN_EDGE_CELL = 32;
const EDGE_PICK_RADIUS = 9;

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

/**
 * Per-view screen-space bucket grid over unique mesh edges. Building is lazy (only when
 * line/edge picking is first used after a camera change) and linear in the number of edges.
 * Each edge is projected once and inserted, via 2D DDA, into every 32px cell it crosses.
 */
class ScreenEdgeIndex {
  readonly head: Int32Array;
  readonly entryEdge: Int32Array;
  readonly entryNext: Int32Array;
  readonly cols: number;
  readonly rows: number;
  readonly cell = SCREEN_EDGE_CELL;

  constructor(mesh: MeshBuffers, topo: EdgeTopologyData, camera: OrbitCamera, width: number, height: number) {
    const cell = this.cell;
    const cols = Math.max(1, Math.ceil(width / cell));
    const rows = Math.max(1, Math.ceil(height / cell));
    this.cols = cols;
    this.rows = rows;
    const head = new Int32Array(cols * rows).fill(-1);
    this.head = head;
    const edgeCount = Math.floor(topo.edgeVerts.length / 2);
    let cap = Math.max(1024, Math.min(8_000_000, edgeCount * 2));
    let entryEdge = new Int32Array(cap);
    let entryNext = new Int32Array(cap);
    let count = 0;
    const addCell = (bucket: number, edge: number): void => {
      if (count >= cap) {
        cap *= 2;
        const nextEdge = new Int32Array(cap);
        const nextNext = new Int32Array(cap);
        nextEdge.set(entryEdge);
        nextNext.set(entryNext);
        entryEdge = nextEdge;
        entryNext = nextNext;
      }
      entryEdge[count] = edge;
      entryNext[count] = head[bucket];
      head[bucket] = count;
      count++;
    };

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
    const pos = mesh.positions;
    const verts = topo.edgeVerts;
    const margin = EDGE_PICK_RADIUS + 2;
    const minX = -margin;
    const maxX = width + margin;
    const minY = -margin;
    const maxY = height + margin;

    const project = (pxw: number, pyw: number, pzw: number, out: Float64Array): boolean => {
      const dx = pxw - tx;
      const dy = pyw - ty;
      const dz = pzw - tz;
      const depth = D + (dx * fw[0] + dy * fw[1] + dz * fw[2]);
      if (!(depth > 0)) return false;
      const vx = dx * rx[0] + dy * rx[1] + dz * rx[2];
      const vy = dx * uy[0] + dy * uy[1] + dz * uy[2];
      out[0] = (vx / (depth * tan * aspect) * 0.5 + 0.5) * width;
      out[1] = (1 - (vy / (depth * tan) * 0.5 + 0.5)) * height;
      out[2] = depth;
      return Number.isFinite(out[0]) && Number.isFinite(out[1]);
    };
    const pa = new Float64Array(3);
    const pb = new Float64Array(3);

    for (let e = 0; e < edgeCount; e++) {
      const ia = verts[e * 2] * 3;
      const ib = verts[e * 2 + 1] * 3;
      if (!project(pos[ia], pos[ia + 1], pos[ia + 2], pa)) continue;
      if (!project(pos[ib], pos[ib + 1], pos[ib + 2], pb)) continue;
      let x0 = pa[0];
      let y0 = pa[1];
      let x1 = pb[0];
      let y1 = pb[1];
      if (Math.max(x0, x1) < minX || Math.min(x0, x1) > maxX || Math.max(y0, y1) < minY || Math.min(y0, y1) > maxY) {
        continue;
      }
      // Liang–Barsky clip of the projected segment to the viewport (plus pick margin).
      const dx = x1 - x0;
      const dy = y1 - y0;
      let t0 = 0;
      let t1 = 1;
      let clipped = true;
      const clique = [
        [-dx, x0 - minX],
        [dx, maxX - x0],
        [-dy, y0 - minY],
        [dy, maxY - y0],
      ];
      for (const [p, q] of clique) {
        if (p === 0) {
          if (q < 0) {
            clipped = false;
            break;
          }
        } else {
          const r = q / p;
          if (p < 0) {
            if (r > t1) {
              clipped = false;
              break;
            }
            if (r > t0) t0 = r;
          } else {
            if (r < t0) {
              clipped = false;
              break;
            }
            if (r < t1) t1 = r;
          }
        }
      }
      if (!clipped) continue;
      x0 = x0 + dx * t0;
      y0 = y0 + dy * t0;
      x1 = x0 + dx * (t1 - t0);
      y1 = y0 + dy * (t1 - t0);

      let cx = Math.max(0, Math.min(cols - 1, Math.floor(x0 / cell)));
      let cy = Math.max(0, Math.min(rows - 1, Math.floor(y0 / cell)));
      const endCx = Math.max(0, Math.min(cols - 1, Math.floor(x1 / cell)));
      const endCy = Math.max(0, Math.min(rows - 1, Math.floor(y1 / cell)));
      addCell(cy * cols + cx, e);
      if (cx === endCx && cy === endCy) continue;
      const sdx = x1 - x0;
      const sdy = y1 - y0;
      const stepX = sdx >= 0 ? 1 : -1;
      const stepY = sdy >= 0 ? 1 : -1;
      let tMaxX = sdx !== 0 ? (((stepX > 0 ? cx + 1 : cx) * cell) - x0) / sdx : Infinity;
      let tMaxY = sdy !== 0 ? (((stepY > 0 ? cy + 1 : cy) * cell) - y0) / sdy : Infinity;
      const tDeltaX = sdx !== 0 ? Math.abs(cell / sdx) : Infinity;
      const tDeltaY = sdy !== 0 ? Math.abs(cell / sdy) : Infinity;
      let guard = cols + rows + 8;
      while ((cx !== endCx || cy !== endCy) && guard-- > 0) {
        if (tMaxX < tMaxY) {
          cx += stepX;
          tMaxX += tDeltaX;
        } else {
          cy += stepY;
          tMaxY += tDeltaY;
        }
        if (cx < 0 || cx >= cols || cy < 0 || cy >= rows) break;
        addCell(cy * cols + cx, e);
      }
    }
    this.entryEdge = entryEdge.slice(0, count);
    this.entryNext = entryNext.slice(0, count);
  }

  candidates(x: number, y: number, radius: number): number[] {
    const cx0 = Math.max(0, Math.floor((x - radius) / this.cell));
    const cx1 = Math.min(this.cols - 1, Math.floor((x + radius) / this.cell));
    const cy0 = Math.max(0, Math.floor((y - radius) / this.cell));
    const cy1 = Math.min(this.rows - 1, Math.floor((y + radius) / this.cell));
    const seen = new Set<number>();
    const out: number[] = [];
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        let entry = this.head[cy * this.cols + cx];
        while (entry >= 0) {
          const e = this.entryEdge[entry];
          if (!seen.has(e)) {
            seen.add(e);
            out.push(e);
          }
          entry = this.entryNext[entry];
        }
      }
    }
    return out;
  }
}

export class ScenePicker {
  private readonly bvh = new Map<string, BvhState>();
  private readonly edges = new Map<string, { status: BvhStatus; data?: EdgeTopologyData }>();
  private readonly screenIndices = new Map<string, ScreenVertexIndex>();
  private readonly edgeIndices = new Map<string, ScreenEdgeIndex>();
  private readonly pointFlags = new Map<string, Uint8Array>();
  private readonly normalScratch = makeNormalScratch();

  registerModel(model: SceneModel): void {
    const hasFaces = model.mesh.stats.triangles > 0;
    this.bvh.set(model.id, { status: hasFaces ? 'building' : 'none' });
    this.edges.set(model.id, { status: hasFaces ? 'building' : 'none' });
    this.screenIndices.clear();
    this.edgeIndices.clear();
  }

  removeModel(id: string): void {
    this.bvh.delete(id);
    this.edges.delete(id);
    this.screenIndices.clear();
    this.edgeIndices.clear();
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

  markBuildingEdge(id: string): void {
    if (this.edges.has(id)) this.edges.set(id, { status: 'building' });
    this.edgeIndices.delete(id);
  }

  setEdgeTopology(id: string, data: EdgeTopologyData): void {
    this.edges.set(id, { status: 'ready', data });
    this.edgeIndices.delete(id);
  }

  setEdgeError(id: string, _message: string): void {
    this.edges.set(id, { status: 'error' });
    this.edgeIndices.delete(id);
  }

  edgesReady(id: string): boolean {
    return this.edges.get(id)?.status === 'ready';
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
    this.edgeIndices.clear();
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

  private describeFace(mesh: MeshBuffers, faceIndex: number): AdjacentFaceInfo {
    const pos = mesh.positions;
    const polyVerts = mesh.polygonVertices;
    const start = mesh.polygonOffsets[faceIndex];
    const end = mesh.polygonOffsets[faceIndex + 1];
    const count = end - start;
    const x0 = pos[polyVerts[start] * 3];
    const y0 = pos[polyVerts[start] * 3 + 1];
    const z0 = pos[polyVerts[start] * 3 + 2];
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < count; i++) {
      const v = polyVerts[start + i] * 3;
      cx += pos[v] - x0;
      cy += pos[v + 1] - y0;
      cz += pos[v + 2] - z0;
    }
    const normal = computePolygonNormal(pos, polyVerts, start, count, this.normalScratch);
    return {
      faceIndex,
      polygonSize: count,
      centroid: [x0 + cx / count, y0 + cy / count, z0 + cz / count],
      normal: [normal.nx, normal.ny, normal.nz],
      area: normal.area,
    };
  }

  private meshEdgePick(
    models: SceneModel[],
    camera: OrbitCamera,
    w: number,
    h: number,
    x: number,
    y: number,
    radius = EDGE_PICK_RADIUS,
  ): { pick: EdgePick | null; dist: number; pending: boolean } {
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
    const ox = tx - fw[0] * D;
    const oy = ty - fw[1] * D;
    const oz = tz - fw[2] * D;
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

    interface EdgeCandidate {
      model: SceneModel;
      eid: number;
      a: number;
      b: number;
      ax: number;
      ay: number;
      az: number;
      bx: number;
      by: number;
      bz: number;
      pa: [number, number, number];
      pb: [number, number, number];
      t: number;
      d2: number;
    }
    const candidates: EdgeCandidate[] = [];
    let pending = false;
    const r2 = radius * radius;

    for (const model of models) {
      if (!model.visible) continue;
      const state = this.edges.get(model.id);
      if (!state) continue;
      if (state.status === 'building') pending = true;
      if (state.status !== 'ready' || !state.data) continue;
      const data = state.data;
      const edgeCount = Math.floor(data.edgeVerts.length / 2);
      if (edgeCount === 0) continue;
      let index = this.edgeIndices.get(model.id);
      if (!index) {
        index = new ScreenEdgeIndex(model.mesh, data, camera, w, h);
        this.edgeIndices.set(model.id, index);
      }
      const mesh = model.mesh;
      const pos = mesh.positions;
      const verts = data.edgeVerts;
      for (const eid of index.candidates(x, y, radius)) {
        const a = verts[eid * 2];
        const bIdx = verts[eid * 2 + 1];
        const ia = a * 3;
        const ib = bIdx * 3;
        const ax = pos[ia];
        const ay = pos[ia + 1];
        const az = pos[ia + 2];
        const bx = pos[ib];
        const by = pos[ib + 1];
        const bz = pos[ib + 2];
        const pa = project(ax, ay, az);
        const pb = project(bx, by, bz);
        if (!pa || !pb) continue;
        if (
          Math.min(pa[0], pb[0]) > x + radius ||
          Math.max(pa[0], pb[0]) < x - radius ||
          Math.min(pa[1], pb[1]) > y + radius ||
          Math.max(pa[1], pb[1]) < y - radius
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
        if (d2 > r2) continue;
        candidates.push({ model, eid, a, b: bIdx, ax, ay, az, bx, by, bz, pa, pb, t, d2 });
      }
    }
    candidates.sort((u, v) => u.d2 - v.d2);
    for (const c of candidates) {
      const pxw = c.ax + (c.bx - c.ax) * c.t;
      const pyw = c.ay + (c.by - c.ay) * c.t;
      const pzw = c.az + (c.bz - c.az) * c.t;
      const bvh = this.bvhIndex(c.model);
      if (bvh) {
        const dx = pxw - ox;
        const dy = pyw - oy;
        const dz = pzw - oz;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > 0) {
          const hit = bvh.raycast([ox, oy, oz], [dx / dist, dy / dist, dz / dist]);
          const tolerance = Math.max(dist * 1e-5, c.model.mesh.radius * 1e-8);
          if (hit && hit.t < dist - tolerance) continue;
        }
      }
      const state = this.edges.get(c.model.id);
      if (!state?.data) continue;
      const data = state.data;
      const start = data.edgeFaceOffsets[c.eid];
      const end = data.edgeFaceOffsets[c.eid + 1];
      const adjacentFaces: AdjacentFaceInfo[] = [];
      for (let k = start; k < end; k++) adjacentFaces.push(this.describeFace(c.model.mesh, data.edgeFaces[k]));
      adjacentFaces.sort((u, v) => u.faceIndex - v.faceIndex);
      return {
        pick: {
          kind: 'edge',
          modelId: c.model.id,
          edgeIndex: c.eid,
          endpoints: [c.a, c.b],
          point: [pxw, pyw, pzw],
          length: Math.hypot(c.bx - c.ax, c.by - c.ay, c.bz - c.az),
          boundary: data.edgeBoundary[c.eid] === 1,
          adjacentFaces,
        },
        dist: Math.sqrt(c.d2),
        pending,
      };
    }
    return { pick: null, dist: Infinity, pending };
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
      const e = this.meshEdgePick(models, camera, width, height, x, y);
      const info = e.pick && (!r.pick || e.dist <= r.dist) ? e.pick : r.pick;
      return { info, pending: e.pending };
    }

    // Auto: surfaces first when present; otherwise edges / points / vertices near the cursor.
    const faceRes = this.faceRayPick(models, ray);
    if (faceRes.pick) return { info: faceRes.pick, pending: false };
    const lineRes = this.linePick(models, camera, width, height, x, y);
    const edgeRes = this.meshEdgePick(models, camera, width, height, x, y);
    const pointRes = this.vertexPick(models, camera, width, height, x, y, true);
    const candidates: PickedInfo[] = [];
    const candidateDists: number[] = [];
    if (lineRes.pick) {
      candidates.push(lineRes.pick);
      candidateDists.push(lineRes.dist);
    }
    if (edgeRes.pick) {
      candidates.push(edgeRes.pick);
      candidateDists.push(edgeRes.dist);
    }
    if (pointRes.pick) {
      candidates.push(pointRes.pick);
      candidateDists.push(pointRes.dist);
    }
    if (candidates.length > 0) {
      let bestIdx = 0;
      for (let i = 1; i < candidates.length; i++) if (candidateDists[i] < candidateDists[bestIdx]) bestIdx = i;
      return { info: candidates[bestIdx], pending: faceRes.pending };
    }
    return { info: null, pending: faceRes.pending };
  }
}
