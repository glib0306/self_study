/**
 * Preload bridge (runs sandboxed with context isolation). The page gets only
 * these two functions; it has no Node.js or Electron access of its own.
 */
import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('learningExplorer', {
  invoke: (channel: string, args: unknown[]): Promise<unknown> => ipcRenderer.invoke('le:api', channel, args),
  on: (event: string, callback: (payload: unknown) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, name: string, payload: unknown) => {
      if (name === event) callback(payload);
    };
    ipcRenderer.on('le:event', listener);
    return () => ipcRenderer.removeListener('le:event', listener);
  }
});
