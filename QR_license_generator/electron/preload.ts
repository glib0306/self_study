/**
 * Preload bridge (runs sandboxed with context isolation). The page gets only
 * this one function; it has no Node.js or Electron access of its own.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('licenseGenerator', {
  invoke: (channel: string, args: unknown[]): Promise<unknown> => ipcRenderer.invoke('lg:api', channel, args)
});
