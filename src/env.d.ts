import type { DesktopBridge } from './types';

declare global {
  interface Window {
    meshview?: DesktopBridge;
    __meshview?: unknown;
  }
}

export {};
