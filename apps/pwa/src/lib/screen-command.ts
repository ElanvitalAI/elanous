export interface ScreenCommandPermissionGate {
  readonly missing: readonly string[];
  readonly waitForMissing: (ids: readonly string[], run: () => Promise<void> | void) => Promise<'ran' | 'not-run'>;
  readonly onRefused?: () => void;
}

/** The native request door. When a caller already knows a permission is missing, the door opens the shared page,
 * waits for the same doctor flow, and invokes the request once. Closed, skipped and timed out walks never invoke it. */
export function requestScreenCommand(action: string, windowHost: Pick<Window, 'open'> = window,
  gate?: ScreenCommandPermissionGate, run?: () => Promise<void> | void) {
  if (gate?.missing.length && run) {
    windowHost.open('elanous://skydive-permissions', '_blank');
    void gate.waitForMissing(gate.missing, run).then(result => { if (result === 'not-run') gate.onRefused?.(); });
    return;
  }
  windowHost.open('elanous://screen-command/' + action, '_blank');
}
