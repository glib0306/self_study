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
}

declare global {
  interface Window {
    licenseGenerator?: Bridge;
    __lgNavigate?: (page: string, params?: Record<string, unknown>) => void;
  }
}

function bridge(): Bridge {
  if (typeof window === 'undefined' || !window.licenseGenerator) throw new Error('The QR License Number Generator must run inside its desktop application.');
  return window.licenseGenerator;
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
