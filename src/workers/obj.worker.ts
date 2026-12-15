/// <reference lib="webworker" />
import { meshTransferables, parseObj } from '../geometry/objParser';

interface ParseRequest {
  type: 'parse';
  requestId: number;
  buffer: ArrayBuffer;
}

const ctx = self as unknown as Worker;

ctx.onmessage = (event: MessageEvent<ParseRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'parse') return;
  const requestId = msg.requestId;
  const started = performance.now();
  try {
    let lastProgressPost = 0;
    const mesh = parseObj(new Uint8Array(msg.buffer), (progress) => {
      const now = performance.now();
      if (now - lastProgressPost > 35 || progress >= 1) {
        lastProgressPost = now;
        ctx.postMessage({
          type: 'progress',
          requestId,
          progress,
          elapsed: now - started,
        });
      }
    });
    ctx.postMessage(
      {
        type: 'done',
        requestId,
        mesh,
        elapsed: performance.now() - started,
      },
      meshTransferables(mesh),
    );
  } catch (err) {
    ctx.postMessage({
      type: 'error',
      requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
