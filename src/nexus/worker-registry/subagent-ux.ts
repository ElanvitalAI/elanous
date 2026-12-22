// SUBAGENT-WORKING-UX — One canonical projection over Nexus WorkerRegistryStore for all 4 UX surfaces:
//   (1) Parent tab header badge ("N subagents running") + per-subagent 1-line (goal · currentTool · elapsed · tier)
//   (2) els left list indented rows under parent (braille spinner · status color · click opens spectator tab)
//   (3) Desktop / PWA Agents list (parent badge · WIP > 0 · subagent rows · click-to-spectate)
//   (4) eln TUI status bar (parent running subagents count · active rows · collapsed done · red failed + reason)
//
// Single source of truth: all 4 surfaces read ONLY this projection — zero separate state stores, zero duplicate formatters,
// all product copy in English.
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { WorkerRegistryStore } from './store.js';
import type { WorkerRegistrySnapshot, WorkerRow, WorkerState, WorkerWatchEvent } from './types.js';

export type ElsGhost = 'stalled' | 'hidden';

export interface ElsGhostPolicy {
  readonly ghost_after_min: number;
  readonly hide_after_hours: number;
}

let cachedGhostPolicy: ElsGhostPolicy | undefined;
export function elsGhostPolicy(): ElsGhostPolicy {
  if (cachedGhostPolicy) return cachedGhostPolicy;
  const raw = parseYaml(readFileSync(new URL('../../../graphs/policies/els-capsule-spectator.yaml', import.meta.url), 'utf8')) as ElsGhostPolicy;
  if (!Number.isFinite(raw?.ghost_after_min) || raw.ghost_after_min <= 0
    || !Number.isFinite(raw.hide_after_hours) || raw.hide_after_hours * 60 <= raw.ghost_after_min) {
    throw new Error('Invalid ELS ghost policy: ghost_after_min / hide_after_hours');
  }
  return cachedGhostPolicy = raw;
}

export const PARENT_GONE = 'stalled · parent gone';

export function liveParentPane(pane: { pid?: unknown; state?: unknown; kind?: unknown }): boolean {
  return typeof pane.pid === 'number' && pane.pid > 0 && pane.state !== 'exited' && pane.kind !== 'shell' && pane.kind !== 'harness-child';
}

/** The registry records worker heartbeats in updatedAt. A listed live PTY is process evidence. */
export function classifyElsGhost(input: {
  readonly state: WorkerState;
  readonly lastActivityMs: number;
  readonly nowMs: number;
  readonly parent?: Pick<WorkerRow, 'actualState' | 'updatedAt'>;
  readonly parentHasLivePane?: boolean;
  readonly policy: ElsGhostPolicy;
}): ElsGhost | undefined {
  const { state, lastActivityMs, nowMs, parent, parentHasLivePane, policy } = input;
  if (state !== 'working' && state !== 'stalled') return undefined;
  const age = nowMs - lastActivityMs;
  const ghostMs = policy.ghost_after_min * 60_000;
  if (!Number.isFinite(age) || age <= ghostMs) return undefined;
  if (parentHasLivePane) return undefined;
  if (parent && parent.actualState !== 'done' && parent.actualState !== 'failed' && parent.actualState !== 'stalled') {
    const heartbeatAge = nowMs - Date.parse(parent.updatedAt);
    if (heartbeatAge >= 0 && heartbeatAge <= ghostMs) return undefined;
  }
  return age > policy.hide_after_hours * 3_600_000 ? 'hidden' : 'stalled';
}

export function workerParentAliases(rows: readonly WorkerRow[]): ReadonlyMap<string, WorkerRow> {
  const aliases = new Map<string, WorkerRow>();
  for (const row of rows) {
    aliases.set(row.id, row);
    if (row.paneId) aliases.set(row.paneId, row);
  }
  return aliases;
}

export function parentPaneId(parent: string): string {
  return parent.startsWith('worker-') ? parent.slice(7) : parent;
}

export type SubagentStatusColor = 'green' | 'red' | 'yellow' | 'dim';

/** Shared braille spinner frames (matches src/tui/chat/working-row.ts). */
export const SUBAGENT_SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;

export interface SubagentRowModel {
  readonly workerId: string;
  readonly parentId: string;
  readonly paneId: string | null;
  /** Click target on all surfaces to open/focus a spectator tab. */
  readonly spectatorPaneId: string;
  readonly kind: 'inline-agent' | 'pane-agent';
  readonly goal: string;
  readonly state: WorkerState;
  readonly glyph: string;
  readonly color: SubagentStatusColor;
  readonly currentTool: string | null;
  readonly elapsedMs: number;
  readonly elapsedText: string;
  readonly tier: string;
  readonly resultSummary: string | null;
  readonly failureReason: string | null;
  readonly collapsed: boolean;
  /** Single-line summary shared across surfaces. */
  readonly summaryLine: string;
  readonly line: string;
}

export interface ParentSubagentGroup {
  readonly parentId: string;
  readonly runningCount: number;
  readonly doneCount: number;
  readonly failedCount: number;
  readonly totalCount: number;
  /** Always >= 1 while any subagent is running (prevents SUBAGENT-WIP-INVISIBLE on waiting parents). */
  readonly wipCount: number;
  /** English badge text for parent tab header & list (e.g. "2 subagents running"). */
  readonly badgeText: string;
  readonly headerLine: string;
  readonly children: readonly SubagentRowModel[];
}

export interface SubagentUxProjection {
  readonly revision: number;
  readonly at: string;
  readonly groupsByParent: ReadonlyMap<string, ParentSubagentGroup>;
  readonly allGroups: readonly ParentSubagentGroup[];
  elsGhosts?(livePanes: ReadonlySet<string>): ReadonlyMap<string, ElsGhost>;
  parentGroup(parentOrPaneId: string): ParentSubagentGroup | undefined;
  elsLeftRows(parentOrPaneId: string): readonly {
    readonly workerId: string;
    readonly text: string;
    readonly color: SubagentStatusColor;
    readonly spectatorPaneId: string;
    readonly collapsed: boolean;
    readonly state: WorkerState;
  }[];
  parentTabHeader(parentOrPaneId: string): {
    readonly badgeText: string;
    readonly wipCount: number;
    readonly rows: readonly {
      readonly workerId: string;
      readonly text: string;
      readonly color: SubagentStatusColor;
      readonly spectatorPaneId: string;
    }[];
  } | null;
  tuiStatusLines(parentOrPaneId: string): {
    readonly wipCount: number;
    readonly runningChildrenCount: number;
    readonly badgeText: string;
    readonly lines: readonly {
      readonly workerId: string;
      readonly text: string;
      readonly color: SubagentStatusColor;
    }[];
  } | null;
  spectatorScreen(paneOrWorkerId: string): string | null;
}

const cleanOneLine = (text: string, max = 96): string => {
  const flat = text.replace(/[\x00-\x1f\x7f]/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(1, max - 1))}…`;
};

export function formatSubagentElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`.replace(/ 0s$/u, '');
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`.replace(/ 0m$/u, '');
}

export function extractWorkerTier(budget: string | null): string {
  if (!budget || !budget.trim()) return 'inherit';
  try {
    const parsed = JSON.parse(budget) as { tier?: unknown; model?: unknown };
    if (typeof parsed.tier === 'string' && parsed.tier.trim()) return parsed.tier.trim();
    if (typeof parsed.model === 'string' && parsed.model.trim()) return parsed.model.trim();
    return 'inherit';
  } catch {
    return cleanOneLine(budget, 24) || 'inherit';
  }
}

export function formatSubagentBadge(runningCount: number, doneCount = 0, failedCount = 0): string {
  if (runningCount > 0) {
    return `${runningCount} ${runningCount === 1 ? 'subagent' : 'subagents'} running`;
  }
  if (failedCount > 0) {
    return `${failedCount} ${failedCount === 1 ? 'subagent' : 'subagents'} failed`;
  }
  if (doneCount > 0) {
    return `${doneCount} ${doneCount === 1 ? 'subagent' : 'subagents'} done`;
  }
  return '';
}

function colorOfState(state: WorkerState): SubagentStatusColor {
  if (state === 'working') return 'green';
  if (state === 'failed') return 'red';
  if (state === 'needs-approval' || state === 'stalled') return 'yellow';
  return 'dim';
}

function glyphOfState(state: WorkerState, spinnerTick: number): string {
  if (state === 'working') return SUBAGENT_SPINNER_FRAMES[((spinnerTick % SUBAGENT_SPINNER_FRAMES.length) + SUBAGENT_SPINNER_FRAMES.length) % SUBAGENT_SPINNER_FRAMES.length]!;
  if (state === 'done') return '✓';
  if (state === 'failed') return '✗';
  if (state === 'stalled') return '⏸';
  if (state === 'needs-approval') return '?';
  return '·';
}

interface WatchParsed {
  currentTool: string | null;
  resultSummary: string | null;
  failureReason: string | null;
}

function parseToolEvent(event: WorkerWatchEvent): { name: string; phase?: string } | null {
  if (event.detail) {
    try {
      const parsed = JSON.parse(event.detail) as { name?: unknown; phase?: unknown };
      if (typeof parsed.name === 'string' && parsed.name.trim()) {
        return { name: parsed.name.trim(), ...(typeof parsed.phase === 'string' ? { phase: parsed.phase } : {}) };
      }
    } catch { /* fall back to eventId */ }
  }
  if (event.eventId && event.eventId.startsWith('tool:')) {
    const parts = event.eventId.split(':');
    if (parts.length >= 3 && parts[2]) {
      return { name: parts[2], ...(parts[3] ? { phase: parts[3] } : {}) };
    }
  }
  return null;
}

/** What the screens keep of the watch ledger: one small record per worker, and how far the ledger was read. */
export interface WatchFold { seq: number; readonly byWorker: Map<string, WatchParsed>; readonly lastAt: Map<string, number> }
const emptyFold = (): WatchFold => ({ seq: 0, byWorker: new Map(), lastAt: new Map() });

function foldEvents(fold: WatchFold, events: readonly WorkerWatchEvent[]): WatchFold {
  const { byWorker, lastAt } = fold;
  for (const ev of events) {
    fold.seq = Math.max(fold.seq, ev.seq);
    const at = Date.parse(ev.at);
    if (Number.isFinite(at)) lastAt.set(ev.workerId, Math.max(at, lastAt.get(ev.workerId) ?? -Infinity));
    let cur = byWorker.get(ev.workerId);
    if (!cur) {
      cur = { currentTool: null, resultSummary: null, failureReason: null };
      byWorker.set(ev.workerId, cur);
    }
    if (ev.type === 'tool') {
      const parsed = parseToolEvent(ev);
      if (parsed) cur.currentTool = parsed.phase === 'end' ? null : parsed.name;
    } else if (ev.type === 'result') {
      const detail = ev.detail ? cleanOneLine(ev.detail, 80) : null;
      if (ev.toState === 'failed') {
        cur.failureReason = detail || 'execution failed';
      } else {
        cur.resultSummary = detail || 'completed';
      }
    } else if (ev.type === 'stopped') {
      const detail = ev.detail ? cleanOneLine(ev.detail, 80) : null;
      cur.failureReason = detail || 'stopped';
    }
  }
  return fold;
}

function buildRow(row: WorkerRow, parentId: string, parsed: WatchParsed | undefined, nowMs: number, spinnerTick: number): SubagentRowModel {
  const createdMs = Date.parse(row.createdAt);
  const updatedMs = Date.parse(row.updatedAt);
  const terminal = row.actualState === 'done' || row.actualState === 'failed';
  const endMs = terminal && Number.isFinite(updatedMs) ? updatedMs : nowMs;
  const elapsedMs = Number.isFinite(createdMs) ? Math.max(0, endMs - createdMs) : 0;
  const elapsedText = formatSubagentElapsed(elapsedMs);
  const goal = cleanOneLine(row.goal ?? row.id, 48);
  const tier = extractWorkerTier(row.budget);
  const glyph = glyphOfState(row.actualState, spinnerTick);
  const color = colorOfState(row.actualState);
  const currentTool = parsed?.currentTool ?? null;
  const resultSummary = row.actualState === 'done' ? (parsed?.resultSummary ?? 'completed') : null;
  const failureReason = row.actualState === 'failed' ? (parsed?.failureReason ?? 'failed') : null;
  const collapsed = row.actualState === 'done';
  const spectatorPaneId = row.paneId ?? `spectate:${row.id}`;

  let summaryLine: string;
  if (row.actualState === 'failed') {
    summaryLine = `${goal} · ${elapsedText} · ${tier} · failed: ${failureReason}`;
  } else if (row.actualState === 'done') {
    summaryLine = `${goal} · ${elapsedText} · ${tier} · ${resultSummary}`;
  } else {
    summaryLine = `${goal} · ${currentTool ?? 'thinking'} · ${elapsedText} · ${tier}`;
  }

  return {
    workerId: row.id,
    parentId,
    paneId: row.paneId,
    spectatorPaneId,
    kind: row.kind === 'pane-agent' ? 'pane-agent' : 'inline-agent',
    goal,
    state: row.actualState,
    glyph,
    color,
    currentTool,
    elapsedMs,
    elapsedText,
    tier,
    resultSummary,
    failureReason,
    collapsed,
    summaryLine,
    line: `${glyph} ${summaryLine}`,
  };
}

const isSubagentKind = (kind: WorkerRow['kind']): boolean => kind === 'inline-agent' || kind === 'pane-agent';

export function projectSubagentUx(input: {
  readonly snapshot: WorkerRegistrySnapshot;
  readonly events?: readonly WorkerWatchEvent[];
  /** A fold the caller keeps between reads, in place of `events`. */
  readonly fold?: WatchFold;
  readonly nowMs?: number;
  readonly spinnerTick?: number;
}): SubagentUxProjection {
  const nowMs = input.nowMs ?? Date.parse(input.snapshot.at) ?? Date.now();
  const spinnerTick = input.spinnerTick ?? Math.floor(nowMs / 100);
  const { byWorker: folded, lastAt: lastEvent } = input.fold ?? foldEvents(emptyFold(), input.events ?? []);

  // Bidirectional aliases (paneId <-> workerId) so parent groups keyed by either id resolve identically on TUI/els/PWA.
  const paneToWorkerId = new Map<string, string>();
  const workerToPaneId = new Map<string, string>();
  for (const w of input.snapshot.workers) {
    if (w.paneId) {
      paneToWorkerId.set(w.paneId, w.id);
      workerToPaneId.set(w.id, w.paneId);
    }
  }

  const childrenByParent = new Map<string, WorkerRow[]>();
  for (const w of input.snapshot.workers) {
    if (!isSubagentKind(w.kind) || !w.parent) continue;
    const canonicalParent = paneToWorkerId.get(w.parent) ?? w.parent;
    const list = childrenByParent.get(canonicalParent) ?? [];
    list.push(w);
    childrenByParent.set(canonicalParent, list);
  }

  const groupsByParent = new Map<string, ParentSubagentGroup>();
  const allGroups: ParentSubagentGroup[] = [];

  for (const [parentId, childrenRows] of childrenByParent) {
    const children = childrenRows
      .slice()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((row) => buildRow(row, parentId, folded.get(row.id), nowMs, spinnerTick));
    const runningCount = children.filter((c) => c.state === 'working').length;
    const doneCount = children.filter((c) => c.state === 'done').length;
    const failedCount = children.filter((c) => c.state === 'failed').length;
    const badgeText = formatSubagentBadge(runningCount, doneCount, failedCount);
    const parentRow = input.snapshot.workers.find((w) => w.id === parentId || w.paneId === parentId);
    const parentOwnActive = parentRow?.actualState === 'working' ? 1 : 0;
    const wipCount = parentOwnActive + runningCount;
    const group: ParentSubagentGroup = {
      parentId,
      runningCount,
      doneCount,
      failedCount,
      totalCount: children.length,
      wipCount,
      badgeText,
      headerLine: badgeText ? `${badgeText} · ${children.map((c) => c.line).join(' | ')}` : '',
      children,
    };
    groupsByParent.set(parentId, group);
    allGroups.push(group);
  }

  const resolveDirectOrAlias = (key: string): ParentSubagentGroup | undefined => {
    const direct = groupsByParent.get(key);
    if (direct) return direct;
    const workerId = paneToWorkerId.get(key);
    if (workerId) {
      const hit = groupsByParent.get(workerId);
      if (hit) return hit;
    }
    const paneId = workerToPaneId.get(key);
    if (paneId) {
      const hit = groupsByParent.get(paneId);
      if (hit) return hit;
    }
    return undefined;
  };

  const lookup = (parentOrPaneId: string): ParentSubagentGroup | undefined => {
    const first = resolveDirectOrAlias(parentOrPaneId);
    if (first) return first;
    const alt = parentOrPaneId.startsWith('worker-') ? parentOrPaneId.slice(7) : `worker-${parentOrPaneId}`;
    return resolveDirectOrAlias(alt);
  };

  return {
    revision: input.snapshot.revision,
    at: input.snapshot.at,
    groupsByParent,
    allGroups,
    elsGhosts: (livePanes) => {
      const ghosts = new Map<string, ElsGhost>();
      const parents = workerParentAliases(input.snapshot.workers);
      const policy = elsGhostPolicy();
      for (const row of input.snapshot.workers) {
        if (!isSubagentKind(row.kind)) continue;
        const parent = row.parent ? parents.get(row.parent) ?? parents.get(`worker-${row.parent}`) : undefined;
        const ghost = classifyElsGhost({
          state: row.actualState,
          lastActivityMs: Math.max(Date.parse(row.updatedAt), lastEvent.get(row.id) ?? -Infinity),
          nowMs,
          parent,
          parentHasLivePane: !!row.parent && livePanes.has(parent?.paneId ?? parentPaneId(row.parent)),
          policy,
        });
        if (ghost) ghosts.set(row.id, ghost);
      }
      return ghosts;
    },
    parentGroup: lookup,
    elsLeftRows: (parentOrPaneId) => {
      const g = lookup(parentOrPaneId);
      if (!g) return [];
      return g.children.map((c) => ({
        workerId: c.workerId,
        text: `  ↳ ${c.line}`,
        color: c.color,
        spectatorPaneId: c.spectatorPaneId,
        collapsed: c.collapsed,
        state: c.state,
      }));
    },
    parentTabHeader: (parentOrPaneId) => {
      const g = lookup(parentOrPaneId);
      if (!g || g.children.length === 0) return null;
      return {
        badgeText: g.badgeText,
        wipCount: g.wipCount,
        rows: g.children.map((c) => ({
          workerId: c.workerId,
          text: c.line,
          color: c.color,
          spectatorPaneId: c.spectatorPaneId,
        })),
      };
    },
    tuiStatusLines: (parentOrPaneId) => {
      const g = lookup(parentOrPaneId);
      if (!g || g.children.length === 0) return null;
      return {
        wipCount: g.wipCount,
        runningChildrenCount: g.runningCount,
        badgeText: g.badgeText,
        lines: g.children.map((c) => ({
          workerId: c.workerId,
          text: c.line,
          color: c.color,
        })),
      };
    },
    spectatorScreen: (paneOrWorkerId) => {
      const id = paneOrWorkerId.startsWith('spectate:') ? paneOrWorkerId.slice('spectate:'.length) : paneOrWorkerId;
      const child = allGroups.flatMap((g) => g.children).find((c) => c.workerId === id || c.paneId === id || c.spectatorPaneId === paneOrWorkerId);
      if (!child) return null;
      const tail = child.failureReason ? `\nFailure: ${child.failureReason}` : child.resultSummary ? `\nResult: ${child.resultSummary}` : '';
      return `[spectator · ${child.workerId}]\nParent: ${child.parentId}\nState: ${child.state}\nGoal: ${child.goal}\nTool: ${child.currentTool ?? 'thinking'}\nElapsed: ${child.elapsedText}\nTier: ${child.tier}${tail}`;
    },
  };
}

// SUBAGENT-UX-INCREMENTAL: a side screen asks once a second, and each ask read the whole ledger (12-22 HQ: 274k rows, about 0.15 s of
// CPU). The fold stays with the open store and only rows after the last read one are added.
const folds = new WeakMap<WorkerRegistryStore, WatchFold>();

/** Reads the snapshot and the watch events that are new since this store's previous read. */
export function readSubagentUxFromStore(
  store: WorkerRegistryStore,
  opts?: { readonly nowMs?: number; readonly spinnerTick?: number },
): SubagentUxProjection {
  const snapshot = store.snapshot();
  let fold = folds.get(store);
  if (!fold || snapshot.revision < fold.seq) folds.set(store, fold = emptyFold()); // a ledger that went back was replaced: read it afresh
  return projectSubagentUx({
    snapshot,
    fold: foldEvents(fold, store.eventsSince(fold.seq)),
    ...(opts?.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
    ...(opts?.spinnerTick !== undefined ? { spinnerTick: opts.spinnerTick } : {}),
  });
}
