// A listener exists only for one approved activation; CDP's normal page message pump feeds it.
export interface FileChooserEvent { backendNodeId?: number; frameId?: string; mode?: string }
const listeners = new WeakMap<object, (event: FileChooserEvent) => void>();
export function fileChooserOpened(owner: object, event: FileChooserEvent): void { listeners.get(owner)?.(event); }
export function listenForFileChooser(owner: object, listener: (event: FileChooserEvent) => void): () => void {
  if (listeners.has(owner)) throw Error('Another file selection is already running.');
  listeners.set(owner, listener);
  return () => { if (listeners.get(owner) === listener) listeners.delete(owner); };
}
