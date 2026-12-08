// ELS-SIDE-WORKER-GROUPS (대표 12-03 13:5x «워커 행이 탭 사이에 섞이고 DSP·BRD 도 pane-agent 라고 표시된다»):
// the els side list draws worker-registry rows that are not a pane of this server (loop scale-out capsules · harness children ·
// missions · Elans · rows of other hosts' panes) as ONE folded line per parent — «JUDGE-BUTLER ▸ 8 e4-run capsules (2 running)» —
// in their own section under the tabs, labels each row with its real body (hand · loop agent · elan · capsule · harness child ·
// mission · pod) instead of the registry wire word «pane-agent», and lets a finished row leave the list after a grace period
// (graphs/policies/els-side-workers.yaml). The registry keeps every record; this is display only. No timer: the server
// computes it on each listing the attach view already asks for.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { WorkerRow } from '../nexus/worker-registry/types.js';

export interface SideWorkersPolicy {
  /** A done/failed worker row leaves the side list this long after it finished (its registry record stays). */
  readonly finishedGraceMs: number;
  /** ELS-SIDEBAR-HUMAN-FIRST: the whole worker section starts as ONE folded summary line («40 tasks · 1 running»). */
  readonly workersCollapsedByDefault: boolean;
}

/** Fallback only when graphs/policies/els-side-workers.yaml is absent or invalid — the YAML is the source. */
const fallbackSideWorkersPolicy: SideWorkersPolicy = { finishedGraceMs: 5 * 60_000, workersCollapsedByDefault: true };

export const sideWorkersPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'els-side-workers.yaml');

export function loadSideWorkersPolicy(path = sideWorkersPolicyPath()): SideWorkersPolicy {
  try {
    if (existsSync(path)) {
      const parsed = parseYaml(readFileSync(path, 'utf8')) as { finished_grace_minutes?: unknown; workers_collapsed_by_default?: unknown } | null;
      const minutes = parsed?.finished_grace_minutes;
      const collapsed = parsed?.workers_collapsed_by_default;
      const graceMs = typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0 ? Math.round(minutes * 60_000) : fallbackSideWorkersPolicy.finishedGraceMs;
      return { finishedGraceMs: graceMs, workersCollapsedByDefault: typeof collapsed === 'boolean' ? collapsed : true };
    }
  } catch { /* fallback stands */ }
  return fallbackSideWorkersPolicy;
}

/** The body words the side list shows (user-facing English). */
export type WorkerBodyLabel = 'hand' | 'loop agent' | 'elan' | 'capsule' | 'harness child' | 'mission' | 'pod' | 'subagent' | 'TA run'
  | 'script' | 'shell' | 'browser' | 'cli' | 'agent';

/** Loop agents by address/id (UPPERCASE) → «loop agent», or «elan» for a resident Elan (its agent.yaml carries an `elan:` block). */
export type LoopAgentBodies = ReadonlyMap<string, 'loop agent' | 'elan'>;

export const loopAgentsDir = (repoRoot = resolve(import.meta.dir, '../..')): string => join(repoRoot, 'graphs', 'loop-agents');

/** Read graphs/loop-agents/<dir>/agent.yaml once (server start) — identity.id · identity.address → body. Unreadable files are skipped. */
export function loadLoopAgentBodies(dir = loopAgentsDir()): LoopAgentBodies {
  const out = new Map<string, 'loop agent' | 'elan'>();
  let names: string[] = [];
  try { names = existsSync(dir) ? readdirSync(dir) : []; } catch { return out; }
  for (const name of names) {
    if (name.startsWith('_')) continue;
    const file = join(dir, name, 'agent.yaml');
    try {
      if (!existsSync(file)) continue;
      const doc = parseYaml(readFileSync(file, 'utf8')) as { identity?: { id?: unknown; address?: unknown }; elan?: unknown } | null;
      const body = doc && typeof doc === 'object' && doc.elan && typeof doc.elan === 'object' ? 'elan' as const : 'loop agent' as const;
      for (const key of [doc?.identity?.id, doc?.identity?.address]) if (typeof key === 'string' && key.trim()) out.set(key.trim().toLocaleUpperCase(), body);
    } catch { /* one bad file never hides the others */ }
  }
  return out;
}

const FLEET_DRIVER_LABEL: Readonly<Record<string, WorkerBodyLabel>> = {
  subagent: 'subagent', hand: 'hand', 'child-harness': 'harness child', ta: 'TA run', elan: 'elan',
};
const REGISTRY_KIND_LABEL: Readonly<Record<string, WorkerBodyLabel>> = {
  'inline-agent': 'subagent', 'pane-agent': 'agent', script: 'script', shell: 'shell', browser: 'browser', cli: 'cli', elan: 'elan',
};
const ELS_PANE_ROW = 'worker-';
const LOOP_TAB_LEAD = '↻ ';

const fleetDriverOf = (capabilitiesJson: string | null | undefined): string | undefined => {
  if (!capabilitiesJson) return undefined;
  try {
    const cap = JSON.parse(capabilitiesJson) as { fleet?: { driver?: unknown } };
    return typeof cap.fleet?.driver === 'string' ? cap.fleet.driver : undefined;
  } catch { return undefined; }
};

export type WorkerLabelInput = Pick<WorkerRow, 'id' | 'kind' | 'goal' | 'owner' | 'paneId' | 'eventId' | 'capabilitiesJson'>;

/**
 * The body a worker row really is, from what its writer recorded (the registry `kind` is the wire word — every leased
 * capsule, harness child, mission and els pane writes «pane-agent»). First match wins:
 * fleet driver (capabilities.fleet.driver) → kind elan → a lease (`lease:` event) = capsule → a Pod (`pod:` goal · cli els
 * pane) → a mission pane (`mission-`) → a loop agent / Elan by address → an els pane row = hand (`↻` loop tab = loop agent) →
 * a harness run (its own pane id, no event) → a capsule-spectator kind word → the registry kind word («agent», never «pane-agent»).
 */
export function workerKindLabel(row: WorkerLabelInput, bodies: LoopAgentBodies = new Map(), liveKind?: string): string {
  const driver = fleetDriverOf(row.capabilitiesJson);
  if (driver && FLEET_DRIVER_LABEL[driver]) return FLEET_DRIVER_LABEL[driver]!;
  if (row.kind === 'elan') return 'elan';
  if (row.eventId?.startsWith('lease:')) return 'capsule';
  if (row.kind === 'cli' && (row.goal?.startsWith('pod:') || row.id.startsWith(ELS_PANE_ROW))) return 'pod';
  if (row.paneId?.startsWith('mission-')) return 'mission';
  const bare = row.id.startsWith(ELS_PANE_ROW) ? row.id.slice(ELS_PANE_ROW.length) : row.id;
  const goal = row.goal?.startsWith(LOOP_TAB_LEAD) ? row.goal.slice(LOOP_TAB_LEAD.length) : row.goal;
  for (const key of [bare, goal, row.owner]) {
    const body = key ? bodies.get(key.trim().toLocaleUpperCase()) : undefined;
    if (body) return body;
  }
  if (row.id.startsWith(ELS_PANE_ROW)) return row.goal?.startsWith(LOOP_TAB_LEAD) ? 'loop agent' : 'hand';
  if (row.kind === 'pane-agent' && row.paneId === row.id && !row.eventId) return 'harness child';
  if (liveKind && !REGISTRY_KIND_LABEL[liveKind] && liveKind !== row.kind) return liveKind.replace(/-/gu, ' ');
  return REGISTRY_KIND_LABEL[row.kind] ?? 'agent';
}

/** A finished (done/failed) row past the grace period no longer belongs in the side list. */
export function finishedPastGrace(state: string, finishedAtMs: number | undefined, nowMs: number, graceMs: number): boolean {
  if (state !== 'done' && state !== 'failed') return false;
  if (finishedAtMs === undefined || !Number.isFinite(finishedAtMs)) return true;
  return nowMs - finishedAtMs >= graceMs;
}

// ---- client side: the grouped section of the side list ----------------------------------------------------------------

/** The fold key of one worker group (the attach view's group folds — same toggle as a space group). */
export const workerGroupKey = (group: string): string => `workers:${group}`;
/** ELS-SIDEBAR-HUMAN-FIRST: the fold key of the WHOLE worker section («40 tasks · 1 running» one line, folded by default). */
export const WORKER_SECTION_KEY = 'workers-section';
/** Worker groups start folded: one line per parent until the person opens it. */
export const WORKER_GROUP_FOLDED_BY_DEFAULT = true;
/** The heading of rows that have no parent and no owner. */
export const UNPARENTED_GROUP = 'OTHER';

const pluralOf = (label: string, n: number): string => n === 1 ? label : label.endsWith('child') ? `${label}ren` : `${label}s`;

export interface WorkerGroupMember {
  readonly state: string;
  readonly kindLabel?: string;
  readonly fanout?: string;
}

/** The two parts of a group line: «8 e4-run capsules» and « (2 running)» (empty when none runs — a narrow list cuts the first, never the second). */
export function workerGroupSummaryParts(members: readonly WorkerGroupMember[]): { readonly main: string; readonly running: string; readonly mixed: boolean } {
  const n = members.length;
  const kinds = new Set(members.map((m) => m.kindLabel ?? 'worker'));
  const kind = kinds.size === 1 ? [...kinds][0]! : 'worker';
  const fanouts = new Set(members.map((m) => m.fanout ?? ''));
  const fanout = fanouts.size === 1 ? [...fanouts][0]! : '';
  const running = members.filter((m) => m.state === 'working').length;
  return { main: `${n} ${fanout ? `${fanout} ` : ''}${pluralOf(kind, n)}`, running: running > 0 ? ` (${running} running)` : '', mixed: kinds.size > 1 };
}

/** «8 e4-run capsules (2 running)» — one kind word when all members share it (else «workers»), the shared fanout word before it. */
export function workerGroupSummary(members: readonly WorkerGroupMember[]): string {
  const parts = workerGroupSummaryParts(members);
  return `${parts.main}${parts.running}`;
}

/**
 * ELS-SIDEBAR-HUMAN-FIRST: the ONE folded line for the whole worker section — «40 tasks · 1 running» — counts the rows the
 * section holds (not the groups): the person asked «do all of these need to show?» and the answer is one line until they open it.
 */
export function workerSectionSummary(members: readonly WorkerGroupMember[]): string {
  const n = members.length;
  const running = members.filter((m) => m.state === 'working').length;
  return `${n} ${n === 1 ? 'task' : 'tasks'}${running > 0 ? ` · ${running} running` : ''}`;
}

/**
 * Group display name — ELS-SIDEBAR-HUMAN-FIRST: the server's `groupLabel` (the parent's goal · «OP 서브에이전트» · a short id) first;
 * without one the parent id as written (UPPERCASE for display only), «OTHER» for none.
 */
export const workerGroupName = (group: string, label?: string): string =>
  (label ?? '').trim() ? label!.trim() : group.trim() ? group.trim().toLocaleUpperCase() : UNPARENTED_GROUP;
