import type { Mark } from '../audit/kernel';
import type { MeshBuffers, RenderStyle, SceneModel } from '../types';
import { hexToRgb, relativeLuminance, type RGB } from '../geometry/format';
import { computePolygonNormal, makeNormalScratch } from '../geometry/objGeometry';
import { OrbitCamera } from './camera';
import {
  BACKGROUND_FS,
  BACKGROUND_VS,
  DEPTH_FS,
  DEPTH_VS,
  FLAT_FS,
  FLAT_VS,
  GRID_FS,
  GRID_VS,
  POINT_FS,
  POINT_VS,
  SMOOTH_FS,
  SMOOTH_VS,
  STROKE_VS,
  WIRE_FS,
  WIRE_VS,
} from './shaders';

export interface SelectionOverlay {
  modelId: string;
  kind: 'face' | 'line' | 'edge';
  faceIndex?: number;
  segmentIndex?: number;
  vertexA?: number;
  vertexB?: number;
}

export interface RenderSettings {
  style: RenderStyle;
  wireOverlay: boolean;
  showGrid: boolean;
  backlight: boolean;
  backgroundColor: string;
  pointSize: number;
  selection: SelectionOverlay | null;
  marks: readonly Mark[];
}

export interface RenderStats {
  renderMs: number;
  drawCalls: number;
  /** Original polygon faces drawn (independent of the internal rasterization triangles). */
  polygons: number;
  triangles: number;
  lines: number;
  points: number;
  width: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
}

interface ProgramInfo {
  program: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

interface GpuModel {
  id: string;
  vbo: WebGLBuffer;
  triIbo: WebGLBuffer;
  edgeIbo: WebGLBuffer | null;
  lineIbo: WebGLBuffer | null;
  pointIbo: WebGLBuffer | null;
  vaoFill: WebGLVertexArrayObject;
  vaoEdge: WebGLVertexArrayObject;
  vaoLine: WebGLVertexArrayObject | null;
  vaoPoint: WebGLVertexArrayObject | null;
  polygonCount: number;
  triCount: number;
  edgeIndexCount: number;
  /** Optional expanded fill buffer with one normal per original polygon corner. */
  polyVbo: WebGLBuffer | null;
  polyIbo: WebGLBuffer | null;
  polyVao: WebGLVertexArrayObject | null;
  polyUnit: number;
  lineIndexCount: number;
  pointCount: number;
  anchor: [number, number, number];
  unit: number;
}

const ATTR_STRIDE = 12 * 4; // posHi(3) + posLo(3) + normal(3) + color(3)
const POLY_FLAT_MAX_CORNERS = 4_000_000;
const GRID_STRIDE = 7 * 4; // position(3) + rgba(4)

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixColor(a: RGB, b: RGB, t: number): RGB {
  return { r: mix(a.r, b.r, t), g: mix(a.g, b.g, t), b: mix(a.b, b.b, t) };
}

function split3(v: readonly number[]): [[number, number, number], [number, number, number]] {
  const hx = Math.fround(v[0]);
  const hy = Math.fround(v[1]);
  const hz = Math.fround(v[2]);
  return [
    [hx, hy, hz],
    [Math.fround(v[0] - hx), Math.fround(v[1] - hy), Math.fround(v[2] - hz)],
  ];
}

function niceGridStep(target: number): number {
  if (!(target > 0) || !Number.isFinite(target)) return 1;
  const mag = 10 ** Math.floor(Math.log10(target));
  const f = target / mag;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
}

function normalizedMod(value: number, divisor: number): number {
  const m = value % divisor;
  return m < 0 ? m + divisor : m;
}

// Mesh and stroke buffers must use identical relative coordinates at extreme zoom.
function storePosition(out: Float32Array, o: number, dx: number, dy: number, dz: number): void {
  const hx = Math.fround(dx), hy = Math.fround(dy), hz = Math.fround(dz);
  out[o] = hx;
  out[o + 1] = hy;
  out[o + 2] = hz;
  out[o + 3] = dx - hx;
  out[o + 4] = dy - hy;
  out[o + 5] = dz - hz;
}

export class MeshRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  private readonly surfaceFlat: ProgramInfo;
  private readonly surfaceSmooth: ProgramInfo;
  private readonly depth: ProgramInfo;
  private readonly stroke: ProgramInfo;
  private readonly wire: ProgramInfo;
  private readonly point: ProgramInfo;
  private readonly grid: ProgramInfo;
  private readonly background: ProgramInfo;
  private readonly bgVao: WebGLVertexArrayObject;
  private readonly selVbo: WebGLBuffer;
  private readonly selVao: WebGLVertexArrayObject;
  private readonly gridVbo: WebGLBuffer;
  private readonly gridVao: WebGLVertexArrayObject;
  private readonly markBuffers = new Map<Uint32Array, { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; unit: number }>();
  private readonly gpuModels = new Map<string, GpuModel>();
  private readonly proj = new Float32Array(16);

  private unit = 1;
  private cssWidth = 1;
  private cssHeight = 1;
  private dpr = 1;
  private gridVertexCount = 0;
  private gridSignature = '';
  private selSignature = '';
  private selVertexCount = 0;
  private selAnchor: [number, number, number] = [0, 0, 0];
  /** One-shot WebGL setup timings exposed for startup diagnostics. */
  readonly initTiming: Record<string, number> = {};

  constructor(canvas: HTMLCanvasElement) {
    const initStarted = performance.now();
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
      failIfMajorPerformanceCaveat: false,
    });
    if (!gl) throw new Error('当前环境不支持 WebGL 2，无法启动高精度视图。');
    this.gl = gl;
    this.initTiming.contextMs = performance.now() - initStarted;

    const programsStarted = performance.now();
    // Issue every shader compile / program link before querying any status, so the driver
    // can compile the programs concurrently instead of serializing each one.
    const programs = this.createProgramBatch([
      { name: 'flat', vsSource: FLAT_VS, fsSource: FLAT_FS, uniforms: ['uViewRotHi', 'uViewRotLo', 'uTransHi', 'uTransLo', 'uProj', 'uBaseColor', 'uBacklight'] },
      { name: 'smooth', vsSource: SMOOTH_VS, fsSource: SMOOTH_FS, uniforms: ['uViewRotHi', 'uViewRotLo', 'uTransHi', 'uTransLo', 'uProj', 'uBaseColor', 'uBacklight'] },
      { name: 'depth', vsSource: DEPTH_VS, fsSource: DEPTH_FS, uniforms: ['uViewRotHi', 'uViewRotLo', 'uTransHi', 'uTransLo', 'uProj'] },
      { name: 'wire', vsSource: WIRE_VS, fsSource: WIRE_FS, uniforms: ['uViewRotHi', 'uViewRotLo', 'uTransHi', 'uTransLo', 'uProj', 'uColor'] },
      { name: 'stroke', vsSource: STROKE_VS, fsSource: WIRE_FS, uniforms: ['uViewRotHi', 'uViewRotLo', 'uTransHi', 'uTransLo', 'uProj', 'uColor', 'uViewport', 'uWidth'] },
      { name: 'point', vsSource: POINT_VS, fsSource: POINT_FS, uniforms: ['uViewRotHi', 'uViewRotLo', 'uTransHi', 'uTransLo', 'uProj', 'uPointSize', 'uDepthBias', 'uColor'] },
      { name: 'grid', vsSource: GRID_VS, fsSource: GRID_FS, uniforms: ['uViewRot', 'uOffsetHi', 'uOffsetLo', 'uProj'] },
      { name: 'background', vsSource: BACKGROUND_VS, fsSource: BACKGROUND_FS, uniforms: ['uBgCenter', 'uBgMid', 'uBgEdge'] },
    ]);
    this.surfaceFlat = programs.flat;
    this.surfaceSmooth = programs.smooth;
    this.depth = programs.depth;
    this.wire = programs.wire;
    this.stroke = programs.stroke;
    this.point = programs.point;
    this.grid = programs.grid;
    this.background = programs.background;
    this.initTiming.programsMs = performance.now() - programsStarted;

    const bgVao = gl.createVertexArray();
    const selVao = gl.createVertexArray();
    const selVbo = gl.createBuffer();
    const gridVao = gl.createVertexArray();
    const gridVbo = gl.createBuffer();
    if (!bgVao || !selVao || !selVbo || !gridVao || !gridVbo) throw new Error('无法创建 WebGL 渲染资源。');
    this.bgVao = bgVao;
    this.selVao = selVao;
    this.selVbo = selVbo;
    this.gridVao = gridVao;
    this.gridVbo = gridVbo;

    this.configureStroke(selVao, selVbo);
    gl.bindVertexArray(gridVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gridVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, GRID_STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, GRID_STRIDE, 12);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.initTiming.totalMs = performance.now() - initStarted;
  }

  getRendererInfo(): { renderer: string; vendor: string; version: string; maxTextureSize: number } {
    const gl = this.gl;
    let renderer = String(gl.getParameter(gl.RENDERER) ?? 'WebGL 2');
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      try {
        renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? renderer);
      } catch {
        /* ignore */
      }
    }
    return {
      renderer,
      vendor: String(gl.getParameter(gl.VENDOR) ?? ''),
      version: String(gl.getParameter(gl.VERSION) ?? ''),
      maxTextureSize: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) ?? 0),
    };
  }

  /** Release this WebGL context (used when closing a secondary split view). */
  dispose(): void {
    try {
      this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      /* ignore */
    }
  }

  resize(width: number, height: number, dpr: number): boolean {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const ratio = Math.max(0.5, Math.min(2, dpr || 1));
    const pw = Math.max(1, Math.round(w * ratio));
    const ph = Math.max(1, Math.round(h * ratio));
    const changed = this.canvas.width !== pw || this.canvas.height !== ph || this.cssWidth !== w || this.cssHeight !== h || this.dpr !== ratio;
    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = ratio;
    if (this.canvas.width !== pw) this.canvas.width = pw;
    if (this.canvas.height !== ph) this.canvas.height = ph;
    this.gridSignature = '';
    return changed;
  }

  get viewportWidth(): number {
    return this.cssWidth;
  }

  get viewportHeight(): number {
    return this.cssHeight;
  }

  get pixelRatio(): number {
    return this.dpr;
  }

  get sceneUnit(): number {
    return this.unit;
  }

  disposeModel(id: string): void {
    const g = this.gpuModels.get(id);
    if (!g) return;
    const gl = this.gl;
    gl.deleteBuffer(g.vbo);
    gl.deleteBuffer(g.triIbo);
    if (g.edgeIbo) gl.deleteBuffer(g.edgeIbo);
    this.deletePolygonFlatBuffers(g);
    if (g.lineIbo) gl.deleteBuffer(g.lineIbo);
    if (g.pointIbo) gl.deleteBuffer(g.pointIbo);
    gl.deleteVertexArray(g.vaoFill);
    gl.deleteVertexArray(g.vaoEdge);
    if (g.vaoLine) gl.deleteVertexArray(g.vaoLine);
    if (g.vaoPoint) gl.deleteVertexArray(g.vaoPoint);
    this.gpuModels.delete(id);
  }

  private createProgramBatch(
    specs: Array<{ name: string; vsSource: string; fsSource: string; uniforms: string[] }>,
  ): Record<string, ProgramInfo> {
    const gl = this.gl;
    const pending = specs.map((spec) => {
      const compile = (type: number, src: string): WebGLShader => {
        const shader = gl.createShader(type);
        if (!shader) throw new Error(`无法创建着色器 (${spec.name})`);
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        return shader;
      };
      const vs = compile(gl.VERTEX_SHADER, spec.vsSource);
      const fs = compile(gl.FRAGMENT_SHADER, spec.fsSource);
      const program = gl.createProgram();
      if (!program) throw new Error(`无法创建着色器程序 (${spec.name})`);
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      return { spec, vs, fs, program };
    });
    const result: Record<string, ProgramInfo> = {};
    for (const item of pending) {
      const { spec, vs, fs, program } = item;
      if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(vs) ?? 'unknown shader error';
        throw new Error(`着色器编译失败 (${spec.name}): ${log}`);
      }
      if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(fs) ?? 'unknown shader error';
        throw new Error(`着色器编译失败 (${spec.name}): ${log}`);
      }
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(program) ?? 'unknown link error';
        gl.deleteProgram(program);
        throw new Error(`着色器链接失败 (${spec.name}): ${log}`);
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      const u: Record<string, WebGLUniformLocation | null> = {};
      for (const name of spec.uniforms) u[name] = gl.getUniformLocation(program, name);
      result[spec.name] = { program, u };
    }
    return result;
  }

  private fillVertexData(mesh: MeshBuffers, anchor: readonly number[], unit: number): Float32Array {
    const vCount = mesh.stats.vertices;
    const out = new Float32Array(vCount * 12);
    const inv = 1 / unit;
    const ax = anchor[0];
    const ay = anchor[1];
    const az = anchor[2];
    const pos = mesh.positions;
    const normals = mesh.vertexNormals;
    const colors = mesh.colors;
    for (let i = 0; i < vCount; i++) {
      const p = i * 3;
      const dx = (pos[p] - ax) * inv;
      const dy = (pos[p + 1] - ay) * inv;
      const dz = (pos[p + 2] - az) * inv;
      const o = i * 12;
      storePosition(out, o, dx, dy, dz);
      out[o + 6] = normals[p] ?? 0;
      out[o + 7] = normals[p + 1] ?? 0;
      out[o + 8] = normals[p + 2] ?? 1;
      if (colors) {
        out[o + 9] = colors[p];
        out[o + 10] = colors[p + 1];
        out[o + 11] = colors[p + 2];
      } else {
        out[o + 9] = 1;
        out[o + 10] = 1;
        out[o + 11] = 1;
      }
    }
    return out;
  }

  private createVao(vbo: WebGLBuffer, ibo: WebGLBuffer | null): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('无法创建 VAO');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, ATTR_STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, ATTR_STRIDE, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, ATTR_STRIDE, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, ATTR_STRIDE, 36);
    if (ibo) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bindVertexArray(null);
    return vao;
  }

  private createIndexBuffer(indices: Uint32Array): WebGLBuffer | null {
    if (indices.length === 0) return null;
    const gl = this.gl;
    const ibo = gl.createBuffer();
    if (!ibo) throw new Error('无法创建 GPU 索引缓冲区');
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    return ibo;
  }

  private createGpuModel(model: SceneModel): GpuModel {
    const gl = this.gl;
    const mesh = model.mesh;
    const unit = this.unit;
    const anchor: [number, number, number] = [mesh.center[0], mesh.center[1], mesh.center[2]];
    const vbo = gl.createBuffer();
    const triIbo = gl.createBuffer();
    if (!vbo || !triIbo) throw new Error('无法创建 GPU 顶点缓冲区');
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.fillVertexData(mesh, anchor, unit), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.triangleIndices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    const lineIbo = this.createIndexBuffer(mesh.lineSegments);
    const pointIbo = this.createIndexBuffer(mesh.points);
    const vaoFill = this.createVao(vbo, triIbo);
    const vaoEdge = this.createVao(vbo, null);
    const vaoLine = lineIbo ? this.createVao(vbo, lineIbo) : null;
    const vaoPoint = pointIbo ? this.createVao(vbo, pointIbo) : null;
    const gpu: GpuModel = {
      id: model.id,
      vbo,
      triIbo,
      edgeIbo: null,
      lineIbo,
      pointIbo,
      vaoFill,
      vaoEdge,
      vaoLine,
      vaoPoint,
      polygonCount: mesh.stats.faces,
      triCount: mesh.stats.triangles,
      edgeIndexCount: 0,
      polyVbo: null,
      polyIbo: null,
      polyVao: null,
      polyUnit: 0,
      lineIndexCount: mesh.lineSegments.length,
      pointCount: mesh.points.length,
      anchor,
      unit,
    };
    return gpu;
  }

  private uploadGeometry(g: GpuModel, mesh: MeshBuffers): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.fillVertexData(mesh, g.anchor, this.unit), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.deletePolygonFlatBuffers(g);
    g.unit = this.unit;
  }

  private deletePolygonFlatBuffers(g: GpuModel): void {
    const gl = this.gl;
    if (g.polyVbo) gl.deleteBuffer(g.polyVbo);
    if (g.polyIbo) gl.deleteBuffer(g.polyIbo);
    if (g.polyVao) gl.deleteVertexArray(g.polyVao);
    g.polyVbo = null;
    g.polyIbo = null;
    g.polyVao = null;
    g.polyUnit = 0;
  }

  /**
   * Builds a flat polygon fill VAO lazily for meshes that must show planar polygon faces
   * (OBJ `s off` or explicit flat display). Each original polygon corner gets that polygon's
   * Newell normal, so shading stays constant over a concave 22-gon instead of leaking the
   * internal rasterization triangle normal. Returns false when a mesh is too large to justify
   * the extra expanded buffer; callers then use the legacy per-triangle flat shader.
   */
  private ensurePolygonFlatFill(g: GpuModel, mesh: MeshBuffers): boolean {
    if (g.polyVao && g.polyUnit === this.unit) return true;
    const offsets = mesh.polygonOffsets;
    const verts = mesh.polygonVertices;
    const cornerCount = verts.length;
    if (cornerCount === 0 || cornerCount > POLY_FLAT_MAX_CORNERS) return false;
    const gl = this.gl;
    const anchor = g.anchor;
    const inv = 1 / this.unit;
    const pos = mesh.positions;
    const colors = mesh.colors;
    const data = new Float32Array(cornerCount * 12);
    const normalScratch = makeNormalScratch();
    for (let f = 0; f + 1 < offsets.length; f++) {
      const start = offsets[f];
      const end = offsets[f + 1];
      const n = end - start;
      const normal = n >= 3 ? computePolygonNormal(pos, verts, start, n, normalScratch) : normalScratch;
      const nx = normal.valid ? normal.nx : 0;
      const ny = normal.valid ? normal.ny : 0;
      const nz = normal.valid ? normal.nz : 1;
      for (let i = 0; i < n; i++) {
        const vi = verts[start + i];
        const p = vi * 3;
        const o = (start + i) * 12;
        storePosition(data, o, (pos[p] - anchor[0]) * inv, (pos[p + 1] - anchor[1]) * inv, (pos[p + 2] - anchor[2]) * inv);
        data[o + 6] = nx;
        data[o + 7] = ny;
        data[o + 8] = nz;
        data[o + 9] = colors ? colors[p] : 1;
        data[o + 10] = colors ? colors[p + 1] : 1;
        data[o + 11] = colors ? colors[p + 2] : 1;
      }
    }
    const triCount = Math.floor(mesh.triangleIndices.length / 3);
    const indices = new Uint32Array(triCount * 3);
    for (let t = 0; t < triCount; t++) {
      const face = mesh.triangleFace[t];
      const start = offsets[face];
      const end = offsets[face + 1];
      for (let k = 0; k < 3; k++) {
        const vi = mesh.triangleIndices[t * 3 + k];
        let corner = -1;
        for (let i = start; i < end; i++) {
          if (verts[i] === vi) {
            corner = i;
            break;
          }
        }
        indices[t * 3 + k] = corner >= 0 ? corner : start;
      }
    }
    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();
    if (!vbo || !ibo) return false;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    this.deletePolygonFlatBuffers(g);
    g.polyVbo = vbo;
    g.polyIbo = ibo;
    g.polyVao = this.createVao(vbo, ibo);
    g.polyUnit = this.unit;
    return true;
  }

  /** Synchronize GPU resources with the scene. Called at the start of each frame. */
  syncModels(models: SceneModel[]): void {
    let maxR = 0;
    for (const m of models) {
      if (!m.visible) continue;
      if (Number.isFinite(m.mesh.radius) && m.mesh.radius > maxR) maxR = m.mesh.radius;
    }
    const nextUnit = maxR > 0 && Number.isFinite(maxR) ? maxR : 1;
    const unitChanged = nextUnit !== this.unit;
    this.unit = nextUnit;

    const alive = new Set<string>();
    for (const model of models) {
      alive.add(model.id);
      if (!model.visible) continue;
      let g = this.gpuModels.get(model.id);
      if (!g) {
        g = this.createGpuModel(model);
        this.gpuModels.set(model.id, g);
      } else if (g.unit !== this.unit) {
        this.uploadGeometry(g, model.mesh);
      }
    }
    for (const id of [...this.gpuModels.keys()]) {
      if (!alive.has(id)) this.disposeModel(id);
    }
    if (unitChanged) {
      this.gridSignature = '';
      this.selSignature = '';
    }
  }

  private ensureEdgeBuffer(g: GpuModel, mesh: MeshBuffers): void {
    if (g.edgeIbo) return;
    const gl = this.gl;
    // Draw the ORIGINAL polygon loops. Never expose the internal rasterization diagonals
    // (which WebGL needs to fill n-gons) as wireframe / overlay / selectable mesh edges.
    const offsets = mesh.polygonOffsets;
    const verts = mesh.polygonVertices;
    const edges = new Uint32Array(verts.length * 2);
    let o = 0;
    for (let f = 0; f + 1 < offsets.length; f++) {
      const start = offsets[f];
      const end = offsets[f + 1];
      const n = end - start;
      if (n < 3) continue;
      for (let i = 0; i < n; i++) {
        const a = verts[start + i];
        const b = verts[start + ((i + 1) % n)];
        if (a === b) continue;
        edges[o++] = a;
        edges[o++] = b;
      }
    }
    const ibo = gl.createBuffer();
    if (!ibo) throw new Error('无法创建线框索引缓冲区');
    gl.bindVertexArray(g.vaoEdge);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, edges.subarray(0, o), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    g.edgeIbo = ibo;
    g.edgeIndexCount = o;
  }

  private useTransform(
    p: ProgramInfo,
    viewRotHi: Float32Array,
    viewRotLo: Float32Array,
    transHi: readonly number[],
    transLo: readonly number[],
  ): void {
    const gl = this.gl;
    gl.useProgram(p.program);
    gl.uniformMatrix3fv(p.u.uViewRotHi, false, viewRotHi);
    gl.uniformMatrix3fv(p.u.uViewRotLo, false, viewRotLo);
    gl.uniformMatrix4fv(p.u.uProj, false, this.proj);
    gl.uniform3f(p.u.uTransHi, transHi[0], transHi[1], transHi[2]);
    gl.uniform3f(p.u.uTransLo, transLo[0], transLo[1], transLo[2]);
  }

  private drawFindings(marks: readonly Mark[], models: SceneModel[], camera: OrbitCamera,
    rotation: Float32Array, rotationLo: Float32Array): number {
    if (!marks.length && !this.markBuffers.size) return 0;
    const gl = this.gl;
    gl.bindVertexArray(null);
    for (const [indices, buffer] of this.markBuffers) {
      if (buffer.unit === this.unit && marks.some(m => m.indices === indices)) continue;
      gl.deleteVertexArray(buffer.vao);
      gl.deleteBuffer(buffer.buffer);
      this.markBuffers.delete(indices);
    }
    let draws = 0;
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // Reuse the high/low position buffer. Draw small features over filled faces.
    for (const kind of ['faces', 'edges', 'points'] as const) {
      for (const mark of marks) {
        if (mark.kind !== kind) continue;
        const model = models.find(m => m.id === mark.modelId && m.visible);
        if (!model) continue;
        const g = this.gpuModels.get(mark.modelId);
        if (!g) continue;
        let buffer = this.markBuffers.get(mark.indices);
        if (!buffer) {
          gl.bindVertexArray(null);
          if (kind === 'edges') {
            const vao = gl.createVertexArray();
            const vbo = gl.createBuffer();
            if (!vao || !vbo) throw new Error('无法创建高亮缓冲区');
            this.configureStroke(vao, vbo);
            gl.bufferData(gl.ARRAY_BUFFER, this.strokeData(mark.indices, model.mesh), gl.STATIC_DRAW);
            buffer = { vao, buffer: vbo, unit: this.unit };
          } else {
            const ibo = this.createIndexBuffer(mark.indices);
            if (!ibo) continue;
            buffer = { buffer: ibo, vao: this.createVao(g.vbo, ibo), unit: this.unit };
          }
          this.markBuffers.set(mark.indices, buffer);
        }
        const [hi, lo] = split3(camera.viewTranslation(g.anchor, this.unit));
        const program = kind === 'points' ? this.point : kind === 'edges' ? this.stroke : this.wire;
        this.useTransform(program, rotation, rotationLo, hi, lo);
        if (kind === 'points') {
          gl.uniform1f(program.u.uPointSize, 11 * this.dpr);
          gl.uniform1f(program.u.uDepthBias, 0);
        }
        const { r, g: green, b } = hexToRgb(mark.color);
        gl.uniform4f(program.u.uColor, r, green, b, kind === 'faces' ? 0.91 : 1);
        if (kind === 'edges') {
          this.drawStroke(buffer.vao, mark.indices.length);
        } else {
          if (kind === 'faces') {
            // Resolve coplanar rasterization ties without a camera-scale offset.
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset(0, -1);
          }
          gl.bindVertexArray(buffer.vao);
          gl.drawElements(kind === 'faces' ? gl.TRIANGLES : gl.POINTS, mark.indices.length, gl.UNSIGNED_INT, 0);
          if (kind === 'faces') gl.disable(gl.POLYGON_OFFSET_FILL);
        }
        draws++;
      }
    }
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    return draws;
  }

  private rebuildSelection(signature: string, model: SceneModel, sel: SelectionOverlay): void {
    const gl = this.gl;
    const mesh = model.mesh;
    let indices: number[] = [];
    if (sel.kind === 'face' && sel.faceIndex !== undefined && sel.faceIndex >= 0 && sel.faceIndex + 1 < mesh.polygonOffsets.length) {
      const start = mesh.polygonOffsets[sel.faceIndex];
      const end = mesh.polygonOffsets[sel.faceIndex + 1];
      const n = end - start;
      for (let i = 0; i < n; i++) {
        indices.push(mesh.polygonVertices[start + i], mesh.polygonVertices[start + ((i + 1) % n)]);
      }
    } else if (sel.kind === 'line' && sel.segmentIndex !== undefined && sel.segmentIndex * 2 + 1 < mesh.lineSegments.length) {
      indices = [mesh.lineSegments[sel.segmentIndex * 2], mesh.lineSegments[sel.segmentIndex * 2 + 1]];
    } else if (sel.kind === 'edge' && sel.vertexA !== undefined && sel.vertexB !== undefined) {
      indices = [sel.vertexA, sel.vertexB];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.selVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.strokeData(indices, mesh), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.selVertexCount = indices.length;
    this.selAnchor = [...mesh.center];
    this.selSignature = signature;
  }

  private configureStroke(vao: WebGLVertexArrayObject, buffer: WebGLBuffer): void {
    const gl = this.gl;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // A high, A low, B high, B low. Each instance consumes one pair.
    for (let attr = 0; attr < 4; attr++) {
      gl.enableVertexAttribArray(attr);
      gl.vertexAttribPointer(attr, 3, gl.FLOAT, false, 48, attr * 12);
      gl.vertexAttribDivisor(attr, 1);
    }
  }

  private drawStroke(vao: WebGLVertexArrayObject, vertexCount: number): void {
    const gl = this.gl;
    gl.uniform2f(this.stroke.u.uViewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform1f(this.stroke.u.uWidth, 2.6 * this.dpr);
    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, vertexCount / 2);
  }

  private strokeData(indices: ArrayLike<number>, mesh: MeshBuffers): Float32Array {
    const data = new Float32Array(indices.length * 6);
    const inv = 1 / this.unit;
    const anchor = mesh.center;
    for (let i = 0; i < indices.length; i++) {
      const p = indices[i] * 3;
      const dx = (mesh.positions[p] - anchor[0]) * inv;
      const dy = (mesh.positions[p + 1] - anchor[1]) * inv;
      const dz = (mesh.positions[p + 2] - anchor[2]) * inv;
      storePosition(data, i * 6, dx, dy, dz);
    }
    return data;
  }

  private drawBackground(settings: RenderSettings): void {
    const gl = this.gl;
    const bg = hexToRgb(settings.backgroundColor);
    const lum = relativeLuminance(settings.backgroundColor);
    let center: RGB;
    let mid: RGB;
    let edge: RGB;
    if (lum < 0.5) {
      center = mixColor(bg, { r: 0.7, g: 0.8, b: 1.0 }, 0.065);
      mid = mixColor(bg, { r: 0, g: 0, b: 0 }, 0.035);
      edge = mixColor(bg, { r: 0, g: 0, b: 0 }, 0.24);
    } else {
      center = mixColor(bg, { r: 1, g: 1, b: 1 }, 0.16);
      mid = bg;
      edge = mixColor(bg, { r: 0.2, g: 0.24, b: 0.3 }, 0.12);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.useProgram(this.background.program);
    gl.uniform3f(this.background.u.uBgCenter, center.r, center.g, center.b);
    gl.uniform3f(this.background.u.uBgMid, mid.r, mid.g, mid.b);
    gl.uniform3f(this.background.u.uBgEdge, edge.r, edge.g, edge.b);
    gl.bindVertexArray(this.bgVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true);
  }

  private drawGrid(
    models: SceneModel[],
    camera: OrbitCamera,
    viewRot: Float32Array,
    settings: RenderSettings,
    lum: number,
  ): number {
    const gl = this.gl;
    let gridZ = Infinity;
    for (const m of models) {
      if (m.visible && m.mesh.bounds.min[2] < gridZ) gridZ = m.mesh.bounds.min[2];
    }
    if (!Number.isFinite(gridZ)) return 0;
    if (camera.distance < camera.sceneRadius * 0.008) return 0;

    const D = camera.distance;
    const tanHalf = Math.tan(camera.fovY / 2);
    const halfWidth = D * tanHalf * camera.aspect;
    const halfHeight = D * tanHalf;
    const spacing = niceGridStep((2 * Math.max(halfWidth, halfHeight)) / 10);
    if (!(spacing > 0) || !Number.isFinite(spacing)) return 0;
    const halfCells = Math.max(4, Math.min(52, Math.ceil((Math.max(halfWidth, halfHeight) * 1.35) / spacing) + 1));
    const anchorX = camera.target[0] - normalizedMod(camera.target[0], spacing);
    const anchorY = camera.target[1] - normalizedMod(camera.target[1], spacing);
    const dark = lum < 0.55;
    const sig = `${spacing}|${halfCells}|${dark ? 1 : 0}|${gridZ === 0 ? 0 : 1}`;
    if (sig !== this.gridSignature) {
      this.gridSignature = sig;
      const n = halfCells * 2 + 1;
      const data = new Float32Array(n * 2 * 2 * 7);
      let o = 0;
      const minor = dark ? [0.56, 0.66, 0.80] : [0.18, 0.25, 0.34];
      const major = dark ? [0.70, 0.80, 0.93] : [0.14, 0.20, 0.28];
      const alphaMinor = dark ? 0.042 : 0.060;
      const alphaMajor = dark ? 0.095 : 0.115;
      const addVertex = (x: number, y: number, r: number, g: number, b: number, a: number): void => {
        data[o++] = x;
        data[o++] = y;
        data[o++] = 0;
        data[o++] = r;
        data[o++] = g;
        data[o++] = b;
        data[o++] = a;
      };
      const invUnit = 1 / this.unit;
      for (let i = -halfCells; i <= halfCells; i++) {
        const isMajor = i % 5 === 0;
        const lineAlpha = isMajor ? alphaMajor : alphaMinor;
        const c = isMajor ? major : minor;
        const fade = Math.max(0.05, 1 - (Math.abs(i) / halfCells) ** 4);
        const worldY = anchorY + i * spacing;
        const worldX = anchorX + i * spacing;
        const nearXAxis = Math.abs(worldY) < spacing * 0.25;
        const nearYAxis = Math.abs(worldX) < spacing * 0.25;
        // Line of constant Y (parallel to X axis)
        const c1 = nearXAxis ? (dark ? [0.95, 0.45, 0.42] : [0.72, 0.20, 0.18]) : c;
        const a1 = nearXAxis ? (dark ? 0.30 : 0.28) : lineAlpha;
        addVertex(-halfCells * spacing * invUnit, i * spacing * invUnit, c1[0], c1[1], c1[2], a1 * fade);
        addVertex(halfCells * spacing * invUnit, i * spacing * invUnit, c1[0], c1[1], c1[2], a1 * fade);
        // Line of constant X (parallel to Y axis)
        const c2 = nearYAxis ? (dark ? [0.43, 0.82, 0.58] : [0.16, 0.48, 0.28]) : c;
        const a2 = nearYAxis ? (dark ? 0.30 : 0.28) : lineAlpha;
        addVertex(i * spacing * invUnit, -halfCells * spacing * invUnit, c2[0], c2[1], c2[2], a2 * fade);
        addVertex(i * spacing * invUnit, halfCells * spacing * invUnit, c2[0], c2[1], c2[2], a2 * fade);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.gridVbo);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this.gridVertexCount = n * 4;
    }
    if (this.gridVertexCount === 0) return 0;

    const trans = camera.viewTranslation([anchorX, anchorY, gridZ], this.unit);
    const [hi, lo] = split3(trans);
    gl.useProgram(this.grid.program);
    gl.uniformMatrix3fv(this.grid.u.uViewRot, false, viewRot);
    gl.uniformMatrix4fv(this.grid.u.uProj, false, this.proj);
    gl.uniform3f(this.grid.u.uOffsetHi, hi[0], hi[1], hi[2]);
    gl.uniform3f(this.grid.u.uOffsetLo, lo[0], lo[1], lo[2]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.gridVao);
    gl.drawArrays(gl.LINES, 0, this.gridVertexCount);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    return 1;
  }

  render(models: SceneModel[], camera: OrbitCamera, settings: RenderSettings): RenderStats {
    const t0 = performance.now();
    const gl = this.gl;
    this.syncModels(models);
    const unit = this.unit;
    camera.aspect = Math.max(0.05, this.cssWidth / Math.max(1, this.cssHeight));
    camera.updateClip();
    camera.projectionMatrix(this.proj, unit);
    const rotation = camera.viewRotationParts();
    const viewRot = rotation.hi;
    const viewRotLo = rotation.lo;
    const bgLum = relativeLuminance(settings.backgroundColor);
    const dark = bgLum < 0.55;
    const stats: RenderStats = {
      renderMs: 0,
      drawCalls: 0,
      polygons: 0,
      triangles: 0,
      lines: 0,
      points: 0,
      width: this.cssWidth,
      height: this.cssHeight,
      pixelWidth: this.canvas.width,
      pixelHeight: this.canvas.height,
    };

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.drawBackground(settings);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    if (settings.showGrid) stats.drawCalls += this.drawGrid(models, camera, viewRot, settings, bgLum);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    const wireOverlayColor: [number, number, number, number] = dark
      ? [0.86, 0.92, 1, 0.37]
      : [0.07, 0.14, 0.22, 0.45];
    const pureWireColor: [number, number, number, number] = dark
      ? [0.56, 0.85, 0.91, 0.94]
      : [0.04, 0.34, 0.42, 0.94];
    const featureLineColor: [number, number, number, number] = dark
      ? [1.0, 0.71, 0.38, 1.0]
      : [0.62, 0.29, 0.04, 1.0];
    const pointColor: [number, number, number, number] = dark
      ? [1.0, 0.79, 0.48, 1.0]
      : [0.66, 0.31, 0.04, 1.0];
    const selectionColor: [number, number, number, number] = dark
      ? [1.0, 0.83, 0.27, 1.0]
      : [1.0, 0.37, 0.02, 1.0];

    for (const model of models) {
      if (!model.visible) continue;
      const g = this.gpuModels.get(model.id);
      if (!g) continue;
      const mesh = model.mesh;
      const trans = camera.viewTranslation(g.anchor, unit);
      const [hi, lo] = split3(trans);
      const hasFaces = g.triCount > 0;
      const wantWire = settings.style === 'wireframe';
      const wantOverlay = settings.wireOverlay && hasFaces;
      let fillDrawn = false;
      if (hasFaces) stats.polygons += g.polygonCount;

      if (hasFaces && !wantWire) {
        // An explicit OBJ `s off` means polygon faces are intended to be flat. Keep the
        // user's smooth display choice for meshes with no such directive (legacy default).
        let p = settings.style === 'smooth' && mesh.smoothShading ? this.surfaceSmooth : this.surfaceFlat;
        let fillVao = g.vaoFill;
        // For polygon meshes in flat shading, use per-polygon normals. The expanded fill is
        // built lazily and leaves smooth shading for non-`s off` meshes untouched.
        if (
          (settings.style === 'flat' || !mesh.smoothShading) &&
          mesh.stats.polygonsOver3 > 0 &&
          this.ensurePolygonFlatFill(g, mesh) &&
          g.polyVao
        ) {
          p = this.surfaceSmooth;
          fillVao = g.polyVao;
        }
        this.useTransform(p, viewRot, viewRotLo, hi, lo);
        const base = hexToRgb(model.color);
        gl.uniform3f(p.u.uBaseColor, base.r, base.g, base.b);
        gl.uniform1f(p.u.uBacklight, settings.backlight ? 1 : 0);
        if (wantOverlay) {
          gl.enable(gl.POLYGON_OFFSET_FILL);
          gl.polygonOffset(1.0, 1.0);
        } else {
          gl.disable(gl.POLYGON_OFFSET_FILL);
        }
        gl.bindVertexArray(fillVao);
        gl.drawElements(gl.TRIANGLES, g.triCount * 3, gl.UNSIGNED_INT, 0);
        gl.disable(gl.POLYGON_OFFSET_FILL);
        stats.drawCalls++;
        stats.triangles += g.triCount;
        fillDrawn = true;
      }

      if (hasFaces && wantWire) {
        this.useTransform(this.depth, viewRot, viewRotLo, hi, lo);
        gl.colorMask(false, false, false, false);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(1.0, 1.0);
        gl.bindVertexArray(g.vaoFill);
        gl.drawElements(gl.TRIANGLES, g.triCount * 3, gl.UNSIGNED_INT, 0);
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.colorMask(true, true, true, true);
        stats.drawCalls++;
        stats.triangles += g.triCount;

        this.ensureEdgeBuffer(g, mesh);
        this.useTransform(this.wire, viewRot, viewRotLo, hi, lo);
        gl.uniform4f(this.wire.u.uColor, pureWireColor[0], pureWireColor[1], pureWireColor[2], pureWireColor[3]);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(g.vaoEdge);
        gl.drawElements(gl.LINES, g.edgeIndexCount, gl.UNSIGNED_INT, 0);
        gl.disable(gl.BLEND);
        stats.drawCalls++;
        stats.lines += g.edgeIndexCount / 2;
      } else if (hasFaces && wantOverlay) {
        this.ensureEdgeBuffer(g, mesh);
        this.useTransform(this.wire, viewRot, viewRotLo, hi, lo);
        gl.uniform4f(this.wire.u.uColor, wireOverlayColor[0], wireOverlayColor[1], wireOverlayColor[2], wireOverlayColor[3]);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(g.vaoEdge);
        gl.drawElements(gl.LINES, g.edgeIndexCount, gl.UNSIGNED_INT, 0);
        gl.disable(gl.BLEND);
        stats.drawCalls++;
        stats.lines += g.edgeIndexCount / 2;
      }

      if (g.lineIndexCount > 0 && g.vaoLine) {
        this.useTransform(this.wire, viewRot, viewRotLo, hi, lo);
        gl.uniform4f(this.wire.u.uColor, featureLineColor[0], featureLineColor[1], featureLineColor[2], featureLineColor[3]);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(g.vaoLine);
        gl.drawElements(gl.LINES, g.lineIndexCount, gl.UNSIGNED_INT, 0);
        gl.disable(gl.BLEND);
        stats.drawCalls++;
        stats.lines += g.lineIndexCount / 2;
      }

      if (g.pointCount > 0 && g.vaoPoint) {
        this.useTransform(this.point, viewRot, viewRotLo, hi, lo);
        gl.uniform1f(this.point.u.uPointSize, Math.max(1, settings.pointSize) * this.dpr);
        gl.uniform1f(this.point.u.uDepthBias, fillDrawn || wantWire ? 0.0006 : 0.0);
        gl.uniform4f(this.point.u.uColor, pointColor[0], pointColor[1], pointColor[2], pointColor[3]);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.bindVertexArray(g.vaoPoint);
        gl.drawElements(gl.POINTS, g.pointCount, gl.UNSIGNED_INT, 0);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        stats.drawCalls++;
        stats.points += g.pointCount;
      }
    }

    stats.drawCalls += this.drawFindings(settings.marks, models, camera, viewRot, viewRotLo);

    // Pick outlines share the scene depth and stroke width of audit edges.
    const sel = settings.selection;
    if (sel) {
      const model = models.find((m) => m.id === sel.modelId && m.visible);
      if (model) {
        const signature = `${unit}|${sel.modelId}|${sel.kind}|${sel.faceIndex ?? -1}|${sel.segmentIndex ?? -1}|${sel.vertexA ?? -1}|${sel.vertexB ?? -1}`;
        if (signature !== this.selSignature) this.rebuildSelection(signature, model, sel);
        if (this.selVertexCount > 0) {
          const trans = camera.viewTranslation(this.selAnchor, unit);
          const [hi, lo] = split3(trans);
          this.useTransform(this.stroke, viewRot, viewRotLo, hi, lo);
          gl.uniform4fv(this.stroke.u.uColor, selectionColor);
          gl.depthMask(false);
          gl.disable(gl.BLEND);
          this.drawStroke(this.selVao, this.selVertexCount);
          gl.depthMask(true);
          stats.drawCalls++;
        }
      } else {
        this.selSignature = '';
        this.selVertexCount = 0;
      }
    } else if (this.selSignature) {
      this.selSignature = '';
      this.selVertexCount = 0;
    }

    gl.bindVertexArray(null);
    gl.useProgram(null);
    gl.disable(gl.BLEND);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    stats.renderMs = performance.now() - t0;
    return stats;
  }
}
