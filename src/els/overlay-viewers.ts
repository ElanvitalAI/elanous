// Live overlay-watch connections, scoped to the lifetime of one registry.
// This is presence only: a viewer ID is not an authorization credential.
export function createOverlayViewerTracker(onLastDisconnect?: (viewerId: string) => void, graceMs = 0) {
  const connections = new Map<string, number>();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let disposed = false;
  return {
    connect(viewerId: string): () => void {
      if (disposed) return () => {};
      const timeout = pending.get(viewerId);
      if (timeout !== undefined) clearTimeout(timeout);
      pending.delete(viewerId);
      connections.set(viewerId, (connections.get(viewerId) ?? 0) + 1);
      let connected = true;
      return () => {
        if (!connected || disposed) return;
        connected = false;
        const count = connections.get(viewerId) ?? 0;
        if (count <= 1) {
          connections.delete(viewerId);
          if (graceMs <= 0) onLastDisconnect?.(viewerId);
          else {
            const timeout = setTimeout(() => {
              pending.delete(viewerId);
              if (!disposed && !connections.has(viewerId)) onLastDisconnect?.(viewerId);
            }, graceMs);
            timeout.unref?.();
            pending.set(viewerId, timeout);
          }
        } else connections.set(viewerId, count - 1);
      };
    },
    isConnected(viewerId: string): boolean { return connections.has(viewerId); },
    dispose(): void {
      disposed = true;
      for (const timeout of pending.values()) clearTimeout(timeout);
      pending.clear();
      connections.clear();
    },
  };
}
