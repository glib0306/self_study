/**
 * Typed client for the main-process API. Types come from electron/api.ts
 * (type-only import, nothing from the main process is bundled).
 */
import type { ApiHandlers } from '../../electron/api';

type Promisify<F> = F extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;

export type RemoteApi = {
  [G in keyof ApiHandlers]: { [M in keyof ApiHandlers[G]]: Promisify<ApiHandlers[G][M]> };
};

interface Bridge {
  invoke(channel: string, args: unknown[]): Promise<{ ok: boolean; value?: unknown; error?: string }>;
  on(event: string, callback: (payload: unknown) => void): () => void;
}

declare global {
  interface Window {
    problemEditor?: Bridge;
    __peNavigate?: (page: string) => void;
  }
}

function bridge(): Bridge {
  if (typeof window === 'undefined' || !window.problemEditor) throw new Error('The Problem Editor must run inside its desktop application.');
  return window.problemEditor;
}

export const api = new Proxy({} as RemoteApi, {
  get: (_target, group: string) =>
    new Proxy(
      {},
      {
        get: (_t, method: string) => async (...args: unknown[]) => {
          const result = await bridge().invoke(group + '.' + method, args);
          if (!result.ok) throw new Error(result.error || 'Unknown error');
          return result.value;
        }
      }
    )
});

export function onEvent<T>(event: string, callback: (payload: T) => void): () => void {
  return bridge().on(event, (p) => callback(p as T));
}

export function newId(): string {
  const c = window.crypto as Crypto & { randomUUID?: () => string };
  if (c.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => (x < 16 ? '0' : '') + x.toString(16)).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}
