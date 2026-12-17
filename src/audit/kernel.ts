import type { MeshBuffers } from '../types';

// Order matches native/bindings/wasm.cpp report(). Indices always address the
// original position buffer, including for welded and duplicated triangles.
export const checks = [
  ['boundary', '边界边', 'edges', '#ffd138', '只有一个入射面的边'],
  ['holes', '孔洞', 'edges', '#ff9e38', '边界环，含外轮廓。非流形边处分开追踪'],
  ['overlap', '重叠面片', 'faces', '#ff5070', '有正面积共面重叠的三角面，每面只计一次'],
  ['repeated', '索引重复面片', 'faces', '#ce91ff', '同组三个原始顶点索引，不计顺序。只计多余副本，高亮整组'],
  ['duplicates', '重复顶点', 'points', '#36faff', '坐标完全相同的顶点，只计多余副本'],
  ['normals', '不一致的法线', 'faces', '#649fff', '按面绕序检查。开放分量取少数方向，封闭壳按内外层判断'],
  ['crossings', '自相交', 'faces', '#ff6ce2', '相交的非共面三角形对，排除仅共享顶点或边的情况'],
  ['badEdges', '非流形边', 'edges', '#ff4459', '三个及以上面共边，或两个面沿共享边同向'],
  ['badVertices', '非流形点', 'points', '#f1ff62', '相邻面无法组成单一扇区，或顶点位于多面共边处'],
  ['collapsed', '退化面片', 'points', '#ffffff', '三个顶点共线或重合的三角面，标记其顶点'],
] as const;
export type Check = typeof checks[number][0];
export type Mode = 'full' | 'boundary' | 'overlap';
export type Job = Pick<MeshBuffers, 'positions' | 'triangleIndices'> & { mode: Mode };
export interface Finding { count: number; indices: Uint32Array }
export type Report = Record<Check, Finding>;
export interface Summary { topologyErrors: boolean; watertight: boolean }
export interface AuditResult { report: Report; summary?: Summary }
export interface Mark {
  modelId: string;
  indices: Uint32Array;
  kind: typeof checks[number][2];
  color: string;
}

interface Kernel {
  memory: WebAssembly.Memory;
  _initialize(): void;
  prepare(vertices: number, triangles: number): number;
  report(index: number, field: number): number;
  analyze(mode: number): number;
  summary(): number;
}

export async function audit(bytes: Uint8Array<ArrayBuffer>, job: Job): Promise<AuditResult> {
  const { positions, triangleIndices, mode } = job;
  if (!triangleIndices.length || triangleIndices.length % 3 || positions.length % 3) {
    throw new Error('缺少有效三角面');
  }
  const { instance } = await WebAssembly.instantiate(bytes, {
    wasi_snapshot_preview1: {
      random_get(offset: number, length: number) {
        crypto.getRandomValues(new Uint8Array(api.memory.buffer, offset, length));
        return 0;
      },
    },
  });
  const api = instance.exports as unknown as Kernel;
  api._initialize();
  const address = api.prepare(positions.length / 3, triangleIndices.length / 3) >>> 0;
  new Float64Array(api.memory.buffer, address, positions.length).set(positions);
  new Uint32Array(api.memory.buffer, api.report(-1, 0) >>> 0, triangleIndices.length).set(triangleIndices);
  const error = api.analyze(mode === 'full' ? 0 : mode === 'boundary' ? 1 : 2);
  if (error) throw new Error(error === 1 ? '坐标超出审核范围' : '无效顶点索引');
  const result = {} as Report;
  checks.forEach(([id], index) => {
    if (mode !== 'full' && id !== mode) {
      result[id] = { count: 0, indices: new Uint32Array() };
      return;
    }
    const count = new Float64Array(api.memory.buffer, api.report(index, 0) >>> 0, 1)[0];
    const indices = new Uint32Array(api.memory.buffer, api.report(index, 2) >>> 0, api.report(index, 1)).slice();
    result[id] = { count, indices };
  });
  if (mode !== 'full') return { report: result };
  const flags = api.summary();
  return { report: result, summary: { topologyErrors: !!(flags & 1), watertight: !!(flags & 2) } };
}
