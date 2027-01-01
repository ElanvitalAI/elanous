/** Shared, platform-neutral Skydive permission inventory.  This file is deliberately side-effect free so
 * the desktop process, PWA and simulation all consume the same row order and wording keys. */
export type SkydivePermissionPlatform = 'darwin' | 'win32';
export type SkydivePermissionId =
  | 'screen' | 'app-control' | 'input-monitoring' | 'microphone' | 'apple-events' | 'full-disk-access'
  | 'screen-input' | 'administrator-windows';
export type SkydivePermissionStatus = 'allowed' | 'not-yet' | 'not-checked' | 'ready';
export type SkydivePermissionOpenResult = 'allowed' | 'restart' | 'skipped' | 'closed' | 'error';

export interface SkydivePermissionRow {
  readonly id: SkydivePermissionId;
  readonly label: string;
  readonly purpose: string;
  readonly feature: string;
  readonly status: SkydivePermissionStatus;
}

const MAC_ROWS: readonly Omit<SkydivePermissionRow, 'status'>[] = [
  { id: 'screen', label: 'Screen recording', purpose: 'Find what you refer to on screen.', feature: 'Screen commands' },
  { id: 'app-control', label: 'App control', purpose: 'Read and focus windows and controls.', feature: 'Screen commands' },
  { id: 'input-monitoring', label: 'Input monitoring', purpose: 'Notice when you take control back.', feature: 'Safe handoff' },
  { id: 'microphone', label: 'Microphone', purpose: 'Hear spoken screen commands.', feature: 'Voice commands' },
  { id: 'apple-events', label: 'Control of other apps', purpose: 'Send approved commands to the app you named.', feature: 'Screen commands' },
  { id: 'full-disk-access', label: 'Full disk access', purpose: 'Read protected app state when a task needs it.', feature: 'Protected app state' },
];
const WINDOWS_ROWS: readonly Omit<SkydivePermissionRow, 'status'>[] = [
  { id: 'screen-input', label: 'Screen and input', purpose: 'Capture the screen and send input to ordinary windows.', feature: 'Screen commands' },
  { id: 'microphone', label: 'Microphone', purpose: 'Hear spoken screen commands.', feature: 'Voice commands' },
  { id: 'administrator-windows', label: 'Administrator windows', purpose: 'Use the signed helper for elevated windows after administrator approval.', feature: 'Admin window control' },
];

export const skydivePermissionRows = (platform: SkydivePermissionPlatform): readonly Omit<SkydivePermissionRow, 'status'>[] =>
  platform === 'darwin' ? MAC_ROWS : WINDOWS_ROWS;

export type SkydivePermissionSnapshot = Partial<Record<SkydivePermissionId, SkydivePermissionStatus>>;

export interface SkydivePermissionFlowDeps {
  readonly platform: SkydivePermissionPlatform;
  readonly read: () => Promise<SkydivePermissionSnapshot> | SkydivePermissionSnapshot;
  /** Open one settings page or perform one real, read-only readiness check. */
  readonly open: (id: SkydivePermissionId) => Promise<SkydivePermissionOpenResult> | SkydivePermissionOpenResult;
  readonly restart?: () => Promise<void> | void;
  /** Optional guided overlay pass. It must only point and probe; the person still changes settings. */
  readonly walk?: (ids?: readonly SkydivePermissionId[]) => Promise<void> | void;
  /** Rows the guided pass covers: what it left open is not opened a second time behind it. */
  readonly walks?: readonly SkydivePermissionId[];
  /** Rows whose state the system does not tell. «Allow all» leaves them to their own button instead of throwing open one settings page after another. */
  readonly unreadable?: readonly SkydivePermissionId[];
  /** After an update, restrict the walk to permissions the doctor marked as lost. */
  readonly scope?: () => readonly SkydivePermissionId[] | undefined;
  /** Durable cursor. A cursor is written only after the person starts the walk. */
  readonly progress?: {
    load: () => { started: boolean; nextIndex: number } | undefined;
    save: (value: { started: boolean; nextIndex: number }) => void;
    clear?: () => void;
  };
}

export interface SkydivePermissionWalkResult {
  readonly complete: boolean;
  readonly skipped: readonly SkydivePermissionId[];
  readonly rows: readonly SkydivePermissionRow[];
}

const normalize = (status: unknown): SkydivePermissionStatus =>
  status === 'allowed' || status === 'ready' || status === 'not-yet' || status === 'not-checked' ? status : 'not-checked';

export function createSkydivePermissionFlow(deps: SkydivePermissionFlowDeps) {
  const definitions = skydivePermissionRows(deps.platform);
  let rows: SkydivePermissionRow[] = definitions.map(row => ({ ...row, status: 'not-checked' }));
  let busy = false;
  const refresh = async (): Promise<readonly SkydivePermissionRow[]> => {
    let snapshot: SkydivePermissionSnapshot = {};
    try { snapshot = await deps.read(); } catch { /* unknown is deliberately not allowed */ }
    rows = definitions.map(row => ({ ...row, status: normalize(snapshot[row.id]) }));
    return rows;
  };
  const missing = (ids?: readonly SkydivePermissionId[]) =>
    rows.filter(row => (!ids || ids.includes(row.id)) && row.status !== 'allowed' && row.status !== 'ready');
  const allowAll = async (hooks: { onAllowed?: (id: SkydivePermissionId) => void } = {}): Promise<SkydivePermissionWalkResult> => {
    if (busy) return { complete: false, skipped: [], rows };
    busy = true;
    const skipped: SkydivePermissionId[] = [];
    try {
      await refresh();
      const scope = deps.scope?.();
      const saved = deps.progress?.load();
      let index = saved?.started ? Math.max(0, Math.min(saved.nextIndex, rows.length)) : 0;
      deps.progress?.save({ started: true, nextIndex: index });
      let walked = false;
      if (!saved?.started && deps.walk) { try { await deps.walk(scope); walked = true; } catch { /* row actions remain available */ } await refresh(); }
      while (index < rows.length) {
        const row = rows[index]!;
        if (scope && !scope.includes(row.id)) { index++; deps.progress?.save({ started: true, nextIndex: index }); continue; }
        if (row.status === 'allowed' || row.status === 'ready') { index++; deps.progress?.save({ started: true, nextIndex: index }); continue; }
        if ((walked && deps.walks?.includes(row.id)) || deps.unreadable?.includes(row.id)) { skipped.push(row.id); index++; deps.progress?.save({ started: true, nextIndex: index }); continue; }
        const outcome = await deps.open(row.id);
        if (outcome === 'restart') {
          // The process can disappear inside restart(). Keep the current row, and re-check it
          // on the next launch before advancing. A restart is never evidence of a grant.
          deps.progress?.save({ started: true, nextIndex: index });
          await deps.restart?.();
          await refresh();
          return { complete: false, skipped, rows };
        }
        await refresh();
        const current = rows[index]!;
        if (outcome === 'allowed' && current.status !== 'allowed' && current.status !== 'ready') {
          // Test doubles and some settings panes report success before the next probe. Keep the OS probe authoritative;
          // a success result is accepted only when the subsequent read agrees.
          skipped.push(row.id);
        } else if (current.status === 'allowed' || current.status === 'ready') {
          hooks.onAllowed?.(row.id);
        } else {
          skipped.push(row.id);
        }
        index++;
        deps.progress?.save({ started: true, nextIndex: index });
      }
      const complete = missing(scope).length === 0;
      deps.progress?.clear?.(); // the walk reached its end: the next press starts a new one, also when rows were skipped
      return { complete, skipped, rows };
    } finally { busy = false; }
  };
  const waitForMissing = async (ids: readonly SkydivePermissionId[], run: () => Promise<void> | void,
    options: { allow?: () => Promise<SkydivePermissionOpenResult> | SkydivePermissionOpenResult } = {}) => {
    await refresh();
    // A permission from another platform (or an invalid runtime value) cannot be verified here.
    if (ids.some(id => !definitions.some(row => row.id === id))) return 'not-run' as const;
    if (!missing(ids).length) { await run(); return 'ran' as const; }
    const allow = options.allow ?? (() => deps.open(ids.find(id => missing(ids).some(row => row.id === id))!));
    let outcome: SkydivePermissionOpenResult;
    try { outcome = await allow(); } catch { outcome = 'error'; }
    await refresh();
    if (outcome === 'allowed' && !missing(ids).length) { await run(); return 'ran' as const; }
    return 'not-run' as const;
  };
  /** What the trial found not working. The system may still call it allowed (a grant that went stale), and the way there must open all the same. */
  let found: readonly SkydivePermissionId[] = [];
  const trialFound = (ids: readonly SkydivePermissionId[]) => { found = [...ids]; };
  const allowOne = async (id: SkydivePermissionId): Promise<SkydivePermissionWalkResult> => {
    await refresh();
    const row = rows.find(item => item.id === id);
    if (!row || (!found.includes(id) && (row.status === 'allowed' || row.status === 'ready'))) return { complete: missing().length === 0, skipped: [], rows };
    let outcome: SkydivePermissionOpenResult;
    try { outcome = await deps.open(id); } catch { outcome = 'error'; }
    await refresh();
    const current = rows.find(item => item.id === id);
    const skipped = current && current.status !== 'allowed' && current.status !== 'ready' ? [id] : [];
    return { complete: missing().length === 0, skipped, rows };
  };
  return { refresh, allowAll, allowOne, trialFound, waitForMissing, rows: () => rows.slice(), missing: (ids?: readonly SkydivePermissionId[]) => missing(ids) };
}
