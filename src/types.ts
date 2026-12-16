export type RenderStyle = 'flat' | 'wireframe' | 'smooth';
export type PickMode = 'auto' | 'vertex' | 'face' | 'line';

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface ObjectStat {
  name: string;
  faces: number;
  triangles: number;
  lines: number;
  points: number;
}

export interface ParseStats {
  vertices: number;
  faces: number;
  triangles: number;
  lineRecords: number;
  lineSegments: number;
  points: number;
  polygonsOver3: number;
  maxFaceVertices: number;
  materials: string[];
  objects: ObjectStat[];
  warnings: number;
  parseMs: number;
  fileBytes: number;
  inferredPoints: boolean;
  hasColors: boolean;
}

/** Plain, structured-clone friendly representation returned by the OBJ worker. */
export interface MeshBuffers {
  positions: Float64Array;
  colors: Float32Array | null;
  vertexNormals: Float32Array;
  vertexUsed: Uint8Array;
  polygonOffsets: Uint32Array;
  polygonVertices: Uint32Array;
  triangleIndices: Uint32Array;
  triangleFace: Uint32Array;
  lineSegments: Uint32Array;
  points: Uint32Array;
  bounds: Bounds;
  center: [number, number, number];
  radius: number;
  stats: ParseStats;
}

export interface SceneModel {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
  color: string;
  visible: boolean;
  mesh: MeshBuffers;
  loadedAt: number;
  loadMs: number;
}

export interface FacePick {
  kind: 'face';
  modelId: string;
  triangleIndex: number;
  faceIndex: number;
  polygonSize: number;
  vertexIndices: number[];
  faceNormal: [number, number, number];
  faceCentroid: [number, number, number];
  area: number;
  barycentric: [number, number, number];
  point: [number, number, number];
}

export interface VertexPick {
  kind: 'vertex';
  modelId: string;
  vertexIndex: number;
  standalonePoint: boolean;
  point: [number, number, number];
}

export interface LinePick {
  kind: 'line';
  modelId: string;
  segmentIndex: number;
  endpoints: [number, number];
  point: [number, number, number];
  length: number;
}

export interface AdjacentFaceInfo {
  faceIndex: number;
  polygonSize: number;
  centroid: [number, number, number];
  normal: [number, number, number];
  area: number;
}

export interface EdgePick {
  kind: 'edge';
  modelId: string;
  edgeIndex: number;
  endpoints: [number, number];
  point: [number, number, number];
  length: number;
  /** True for an original OBJ polygon boundary, false for a triangulation diagonal. */
  boundary: boolean;
  adjacentFaces: AdjacentFaceInfo[];
}

export type PickedInfo = FacePick | VertexPick | LinePick | EdgePick;

export interface ColorPreset {
  name: string;
  hex: string;
}

export interface BVHData {
  bounds: Float64Array;
  left: Int32Array;
  right: Int32Array;
  start: Int32Array;
  count: Int32Array;
  order: Uint32Array;
}

export interface EdgeTopologyData {
  /** Unique triangulation edge endpoints: 2 vertex indices per edge. */
  edgeVerts: Uint32Array;
  /** CSR offsets into edgeFaces (unique adjacent original polygon faces per edge). */
  edgeFaceOffsets: Uint32Array;
  edgeFaces: Uint32Array;
  /** 1 when the edge belongs to the boundary of an original OBJ polygon, 0 for a diagonal. */
  edgeBoundary: Uint8Array;
}

export interface OpenFileEntry {
  path: string;
  name: string;
  size: number;
  data: Uint8Array | ArrayBuffer;
  error?: string;
}

export interface DesktopBridge {
  isDesktop: boolean;
  platform: string;
  openObjDialog(): Promise<OpenFileEntry[]>;
  readObjPath(path: string): Promise<OpenFileEntry>;
  getLaunchFile(): Promise<string>;
  getLaunchFiles(): Promise<string[]>;
  pickObjPathsForNewProject(): Promise<string[]>;
  savePng(bytes: Uint8Array, defaultName: string): Promise<{ saved: boolean; path?: string; error?: string }>;
  writeClipboard(text: string): Promise<boolean>;
  getPathForFile(file: File): string;
  getAppInfo(): Promise<{ version: string; electron: string; chrome: string; node: string; platform: string }>;
  /** Opens a fresh, independent project window, optionally preloaded with OBJ paths. */
  newProjectWindow(filePaths?: string[]): Promise<boolean>;
}
