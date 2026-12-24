/** A complete, ordered window observation. Higher z is closer to the user. */
export interface WindowObservation {
  readonly id: string;
  readonly app: string;
  readonly approvedApp: string;
  readonly modal: boolean | 'unknown';
  readonly z: number;
  readonly bounds: readonly [number, number, number, number];
  /** Device-side identity match for the window the person approved. */
  readonly approvedTarget?: boolean;
}

export type ModalSelection = { readonly kind: 'modal'; readonly window: WindowObservation }
  | { readonly kind: 'dry-run'; readonly reason: string };
export type ModalIntent = { readonly x: number; readonly y: number };
export type ModalPlan = { readonly mode: 'action'; readonly windowId: string; readonly intent: ModalIntent }
  | { readonly mode: 'dry-run'; readonly reason: string };

/** Only an unambiguously topmost modal of the approved app can receive input. */
export function selectActiveModal(windows: readonly WindowObservation[]): ModalSelection {
  if (!windows.length || windows.some(w => !w || typeof w.id !== 'string' || !w.id || typeof w.app !== 'string' || !w.app
    || typeof w.approvedApp !== 'string' || !w.approvedApp || typeof w.modal !== 'boolean' || !Number.isFinite(w.z)
    || !Array.isArray(w.bounds) || w.bounds.length !== 4 || w.bounds.some(n => !Number.isFinite(n)) || w.bounds[2] <= 0 || w.bounds[3] <= 0))
    return { kind: 'dry-run', reason: 'Screen observation is incomplete.' };
  const topZ = Math.max(...windows.map(w => w.z));
  const top = windows.filter(w => w.z === topZ);
  if (top.length !== 1) return { kind: 'dry-run', reason: 'The top window is ambiguous.' };
  const window = top[0]!;
  if (!window.modal || window.app !== window.approvedApp || windows.some(w => w.approvedApp !== window.approvedApp))
    return { kind: 'dry-run', reason: 'Unexpected screen.' };
  return { kind: 'modal', window };
}

/** A background click is never retargeted: it becomes a dry-run. */
export function planModalAction(selection: ModalSelection, intent: ModalIntent): ModalPlan {
  if (selection.kind === 'dry-run') return { mode: 'dry-run', reason: selection.reason };
  const [x, y, width, height] = selection.window.bounds;
  if (!Number.isFinite(intent.x) || !Number.isFinite(intent.y) || intent.x < x || intent.x >= x + width || intent.y < y || intent.y >= y + height)
    return { mode: 'dry-run', reason: 'Action is outside the top modal.' };
  return { mode: 'action', windowId: selection.window.id, intent };
}
