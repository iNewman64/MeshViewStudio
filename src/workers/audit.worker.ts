import wasm from '../audit/mesh.wasm?inline&url';
import { audit, type Job } from '../audit/kernel';

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const bytes = wasm.startsWith('data:')
      ? Uint8Array.from(atob(wasm.split(',')[1]), c => c.charCodeAt(0))
      : new Uint8Array(await (await fetch(wasm)).arrayBuffer());
    const result = await audit(bytes, data);
    self.postMessage(result, { transfer: Object.values(result.report).map(f => f.indices.buffer) });
  } catch (error) {
    const message = error instanceof WebAssembly.RuntimeError ? '计算中断，请检查模型规模和可用内存'
      : error instanceof Error ? error.message : String(error);
    self.postMessage({ error: message });
  }
};
