/** A running set keeps its rendering page alive when its window is closed. */
export function weaveWindowLifecycle(hide: (() => void) | undefined) {
  let active = false;
  return {
    isActive() { return active; },
    observe(action: string) {
      if (action === 'weave started') active = true;
      if (action === 'weave completed' || action === 'weave failed') active = false;
    },
    close(event: { preventDefault(): void }) {
      if (active && hide) { event.preventDefault(); hide(); }
    },
  };
}
