/// <reference lib="webworker" />
import { buildBVHData, bvhTransferables } from '../geometry/bvh';

interface BuildRequest {
  type: 'build';
  requestId: number;
  positions: Float64Array;
  triangleIndices: Uint32Array;
}

self.onmessage = (event: MessageEvent<BuildRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'build') return;
  try {
    const t0 = performance.now();
    const data = buildBVHData(msg.positions, msg.triangleIndices);
    const elapsed = performance.now() - t0;
    (self as unknown as Worker).postMessage(
      { type: 'done', requestId: msg.requestId, data, elapsed },
      bvhTransferables(data),
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({
      type: 'error',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
