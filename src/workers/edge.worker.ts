/// <reference lib="webworker" />
import { buildEdgeTopology, edgeTopologyTransferables } from '../geometry/edgeTopology';

interface EdgeBuildRequest {
  type: 'build';
  requestId: number;
  vertexCount: number;
  triangleIndices: Uint32Array;
  triangleFace: Uint32Array;
  polygonOffsets: Uint32Array;
  polygonVertices: Uint32Array;
}

const ctx = self as unknown as Worker;

ctx.onmessage = (event: MessageEvent<EdgeBuildRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'build') return;
  try {
    const started = performance.now();
    const data = buildEdgeTopology(
      msg.vertexCount,
      msg.triangleIndices,
      msg.triangleFace,
      msg.polygonOffsets,
      msg.polygonVertices,
    );
    ctx.postMessage(
      { type: 'done', requestId: msg.requestId, data, elapsed: performance.now() - started },
      edgeTopologyTransferables(data),
    );
  } catch (err) {
    ctx.postMessage({
      type: 'error',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
