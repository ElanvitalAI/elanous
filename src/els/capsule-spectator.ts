import { isLoopTabTitle } from './loop-agents.js';
// CAPSULE-VISIBLE-IN-ELS-TAB (대표 12-02 «자식 하니스도 화면에 붙으면 보이지 않나요? els 탭으로 보이게끔 설계 필요»):
// Capsules (child harness · sub-agent · elan organ) run headless by default (minimum memory — no PTY tab created on spawn),
// appear in the els left list (indented under parent · state · tier/체급 · elapsed/경과) for every worker-registry row, and
// open an on-demand read-only spectator tab ("관전 탭") rendering live telemetry (`eln agent --json` · tools · stage),
// worktree diff, and logs. Closing the spectator tab never stops or kills the capsule. Talking on the tab dispatches worker
// contract `send`/`steer`; attaching promotes the capsule into a real hand PTY tab; completion leaves the result envelope and
// receipt summary with zero debris.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { classifyElsGhost, elsGhostPolicy, liveParentPane, PARENT_GONE, parentPaneId, workerParentAliases, type ElsGhost } from '../nexus/worker-registry/subagent-ux.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerKind, WorkerRow, WorkerWatchEvent } from '../nexus/worker-registry/types.js';
import type { CapsuleStatus } from '../turn-capsule/contract.js';
import type { WorkerState } from '../worker/contract.js';
import type { ElsResult } from './core.js';
import type { PaneState, SpaceJournal } from './space.js';
import { finishedPastGrace, loadLoopAgentBodies, loadSideWorkersPolicy, workerKindLabel, type LoopAgentBodies, type SideWorkersPolicy } from './side-workers.js';

export const CAPSULE_PANE_PREFIX = 'capsule:';

export interface CapsuleSpectatorPolicy {
  readonly maxStreamEvents: number;
  readonly maxLogLines: number;
  readonly maxDiffChars: number;
}

/** Fallback only when graphs/policies/els-capsule-spectator.yaml is absent or invalid — the YAML is the source. */
const fallbackSpectatorPolicy: CapsuleSpectatorPolicy = { maxStreamEvents: 120, maxLogLines: 80, maxDiffChars: 4000 };

export const capsuleSpectatorPolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'els-capsule-spectator.yaml');

const positiveIntOf = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;

/** Parse graphs/policies/els-capsule-spectator.yaml; a missing or invalid field falls back to fallbackSpectatorPolicy. */
export function loadCapsuleSpectatorPolicy(path = capsuleSpectatorPolicyPath()): CapsuleSpectatorPolicy {
  let raw: { max_stream_events?: unknown; max_log_lines?: unknown; max_diff_chars?: unknown } = {};
  try {
    if (existsSync(path)) {
      const parsed = parseYaml(readFileSync(path, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object') raw = parsed as typeof raw;
    }
  } catch { /* fallback stands */ }
  return {
    maxStreamEvents: positiveIntOf(raw.max_stream_events, fallbackSpectatorPolicy.maxStreamEvents),
    maxLogLines: positiveIntOf(raw.max_log_lines, fallbackSpectatorPolicy.maxLogLines),
    maxDiffChars: positiveIntOf(raw.max_diff_chars, fallbackSpectatorPolicy.maxDiffChars),
  };
}

export type CapsuleStreamEntry =
  | {
      readonly kind: 'agent-json';
      readonly at: number;
      readonly sessionId?: string;
      readonly provider?: string;
      readonly model?: string;
      readonly reply?: string;
      readonly summary?: string;
    }
  | {
      readonly kind: 'tool';
      readonly at: number;
      readonly name: string;
      readonly phase: 'start' | 'end';
      readonly ok?: boolean;
      readonly summary?: string;
    }
  | {
      readonly kind: 'stage';
      readonly at: number;
      readonly stage: string;
      readonly detail?: string;
    }
  | {
      readonly kind: 'state';
      readonly at: number;
      readonly state: WorkerState;
      readonly message?: string;
    }
  | {
      readonly kind: 'steer';
      readonly at: number;
      readonly from: string;
      readonly input: string;
    };

export interface CapsuleEnvelopeSummary {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly correlationId?: string;
  readonly body: string;
}

export interface CapsuleReceiptSummary {
  readonly ok: boolean;
  readonly exitCode?: number | null;
  readonly digest?: string;
  readonly changedFiles?: readonly string[];
  readonly durationMs?: number;
}

export interface CapsuleCompletionRecord {
  readonly status: CapsuleStatus;
  readonly summary: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly envelope?: CapsuleEnvelopeSummary;
  readonly receipt?: CapsuleReceiptSummary;
}

export interface RegisterCapsuleInput {
  readonly workerId: string;
  readonly kind?: WorkerKind | string;
  readonly label?: string;
  readonly owner?: string | null;
  readonly parentPane?: string | null;
  readonly parentWorkerId?: string | null;
  readonly ws?: string | null;
  readonly cwd?: string | null;
  readonly worktreePath?: string | null;
  readonly tier?: string | null;
  readonly stage?: string | null;
  readonly startedAt?: number;
  readonly state?: WorkerState;
  readonly promoteCommand?: readonly string[];
  readonly steerHandler?: (input: string, from: string) => void | Promise<void>;
  readonly onPromote?: (ctx: { readonly workerId: string; readonly paneId: string; readonly cwd: string }) => void;
}

export interface CapsuleSidebarRow {
  readonly workerId: string;
  readonly kind: string;
  readonly title: string;
  readonly state: WorkerState;
  readonly ghost?: ElsGhost | null;
  readonly tier?: string;
  readonly elapsedMs: number;
  readonly elapsedLabel: string;
  readonly parentPane?: string;
  readonly parentWorkerId?: string;
  readonly owner?: string;
  readonly wsId?: string;
  readonly workspace?: string;
  readonly cwd?: string;
  readonly spectatorPane?: string;
  readonly promotedPane?: string;
  readonly headless: boolean;
  readonly hasResult: boolean;
  /** ELS-SIDE-WORKER-GROUPS: the row's real body (hand · loop agent · elan · capsule · harness child · mission · pod …) — never «pane-agent». */
  readonly kindLabel: string;
  /** ELS-SIDE-WORKER-GROUPS: set when the parent is not a pane of this server — the side list folds rows by this (parent id · owner · '' = none). */
  readonly group?: string;
  /** Unresolved owner/parent hints preserved so the attach view can validate them against the federated seat roster. */
  readonly groupCandidates?: readonly string[];
  /** ELS-SIDEBAR-HUMAN-FIRST: display name of that group — the parent's goal (or its owner seat) instead of a raw hex id. */
  readonly groupLabel?: string;
  /** The registry fanout word (a scale-out lease's work kind: e4-run · security-review …). */
  readonly fanout?: string;
}

export interface CapsuleCorePort {
  list(): ElsResult;
  openVirtual(input: {
    readonly ws: string;
    readonly cwd: string;
    readonly title: string;
    readonly text: string;
    readonly parentPane?: string;
    readonly ownerSeat?: string;
    readonly capsuleWorkerId?: string;
  }): ElsResult;
  patchVirtual(paneId: string, patch: { readonly text?: string; readonly title?: string; readonly state?: PaneState }): ElsResult;
  closeVirtual(paneId: string): ElsResult;
  newPane(input: {
    readonly ws?: string;
    readonly cwd: string;
    readonly command: readonly string[];
    readonly title?: string;
    readonly ownerSeat?: string;
    readonly parentPane?: string;
  }): ElsResult;
}

export interface CapsuleSpectatorOpts {
  readonly core: CapsuleCorePort;
  readonly store?: WorkerRegistryStore;
  readonly now?: () => number;
  /** ELS-SIDE-WORKER-GROUPS: tests pass these; the server reads graphs/policies/els-side-workers.yaml and graphs/loop-agents once. */
  readonly sideWorkersPolicy?: SideWorkersPolicy;
  readonly loopAgentBodies?: LoopAgentBodies;
  readonly defaultPromoteCommand?: readonly string[];
}

interface InternalCapsuleState {
  workerId: string;
  kind: string;
  label: string;
  owner: string | null;
  parentPane: string | null;
  parentWorkerId: string | null;
  ws: string | null;
  cwd: string;
  worktreePath: string | null;
  tier: string | null;
  stage: string;
  startedAt: number;
  state: WorkerState;
  events: CapsuleStreamEntry[];
  logs: string[];
  worktreeDiff: string | null;
  completion: CapsuleCompletionRecord | null;
  spectatorPane: string | null;
  promotedPane: string | null;
  promoteCommand?: readonly string[];
  steerHandler?: (input: string, from: string) => void | Promise<void>;
  onPromote?: (ctx: { readonly workerId: string; readonly paneId: string; readonly cwd: string }) => void;
}

const VALID_REGISTRY_KINDS = new Set<string>(['shell', 'script', 'inline-agent', 'pane-agent', 'cli', 'browser']);

/** Compact elapsed text matching els's age convention: now under 10s, then 12s · 3m · 2h · 1d. */
export function formatElapsedLabel(elapsedMs: number): string {
  const s = Math.max(0, Math.floor(elapsedMs / 1000));
  if (s < 10) return s === 0 ? 'now' : `${s}s`;
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Extract capsule tier (체급: rifle · tank · opus · sonnet · harness · etc.) from WorkerRow metadata. */
export function extractWorkerTier(row: Pick<WorkerRow, 'capabilitiesJson' | 'risk' | 'budget'>): string | undefined {
  if (row.capabilitiesJson) {
    try {
      const cap = JSON.parse(row.capabilitiesJson) as Record<string, unknown>;
      for (const key of ['tier', 'modelTier', 'class', 'chegeup', 'model'] as const) {
        const v = cap[key];
        if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 24);
      }
    } catch { /* ignore malformed capabilities json */ }
  }
  if (row.budget) {
    try {
      const b = JSON.parse(row.budget) as Record<string, unknown>;
      if (typeof b.tier === 'string' && b.tier.trim()) return b.tier.trim().slice(0, 24);
    } catch {
      const m = /(?:tier|class)=([A-Za-z0-9._-]+)/u.exec(row.budget);
      if (m?.[1]) return m[1].slice(0, 24);
    }
  }
  if (typeof row.risk === 'string' && row.risk.startsWith('tier:')) {
    const val = row.risk.slice(5).trim();
    if (val) return val.slice(0, 24);
  }
  return undefined;
}

const toVirtualPaneState = (state: WorkerState): PaneState =>
  state === 'working' ? 'working' : state === 'needs-approval' || state === 'stalled' ? 'blocked' : state === 'idle' ? 'idle' : 'done';

const pushBounded = <T>(list: T[], item: T, max: number): void => {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
};

const safeGitDiff = (worktreePath: string, maxDiffChars = loadCapsuleSpectatorPolicy().maxDiffChars): string | null => {
  if (!worktreePath || !existsSync(worktreePath)) return null;
  try {
    const stat = execFileSync('git', ['-C', worktreePath, 'diff', '--stat'], { encoding: 'utf8', timeout: 1500 }).trim();
    const diff = execFileSync('git', ['-C', worktreePath, 'diff', '--no-color'], { encoding: 'utf8', timeout: 1500 }).trim();
    const combined = [stat, diff].filter(Boolean).join('\n\n');
    if (!combined) return '(clean worktree · no unstaged diff)';
    return combined.length > maxDiffChars ? `${combined.slice(0, maxDiffChars)}\n… (truncated)` : combined;
  } catch {
    return null;
  }
};

function resolveParentPaneRef(
  rawParent: string | null | undefined,
  ptyPaneIds: ReadonlySet<string>,
  spectatorByWorker: ReadonlyMap<string, string>,
): { readonly parentPane?: string; readonly parentWorkerId?: string } {
  if (!rawParent) return {};
  const stripped = rawParent.startsWith('worker-') ? rawParent.slice(7) : rawParent;
  if (ptyPaneIds.has(stripped)) return { parentPane: stripped, parentWorkerId: rawParent };
  const spectator = spectatorByWorker.get(rawParent) ?? spectatorByWorker.get(stripped);
  if (spectator) return { parentPane: spectator, parentWorkerId: rawParent };
  return { parentPane: `${CAPSULE_PANE_PREFIX}${rawParent}`, parentWorkerId: rawParent };
}

interface ListedCapsulePane {
  pane: string;
  kind?: string;
  state?: string;
  pid?: number;
  seat?: string | null;
  ownerSeat?: string;
  title?: string;
  address?: string;
  workspace?: string;
  cwd?: string;
  capsuleWorkerId?: string;
}

function parseListedPanes(core: CapsuleCorePort): {
  readonly workspaces: readonly { id: string; name: string }[];
  readonly panes: readonly ListedCapsulePane[];
} {
  try {
    const raw = JSON.parse(core.list().message) as {
      workspaces?: { id: string; name: string }[];
      panes?: ListedCapsulePane[];
    };
    return {
      workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
      panes: Array.isArray(raw.panes) ? raw.panes : [],
    };
  } catch {
    return { workspaces: [], panes: [] };
  }
}

export function buildSpectatorText(entry: Readonly<InternalCapsuleState>, nowMs: number, ghost?: ElsGhost | null): string {
  const elapsed = formatElapsedLabel((entry.completion?.endedAt ?? nowMs) - entry.startedAt);
  const lines: string[] = [
    `[SPECTATOR · 읽기 전용 · 프로세스 유지] ${entry.label} (${entry.workerId})`,
    `state: ${ghost ? PARENT_GONE : entry.state} · tier: ${entry.tier ?? 'standard'} · elapsed: ${elapsed} · kind: ${entry.kind}${entry.parentPane ? ` · parent: ${entry.parentPane}` : ''}${entry.promotedPane ? ` · promoted: ${entry.promotedPane}` : ''}`,
    `stage: ${ghost && (entry.stage === 'unknown' || entry.stage === 'running') ? 'stalled' : entry.stage} · cwd: ${entry.worktreePath ?? entry.cwd}`,
    '',
    '--- 이벤트 스트림 (eln agent --json · tools · steer) ---',
  ];
  if (entry.events.length === 0) {
    lines.push('(waiting for events...)');
  } else {
    for (const ev of entry.events.slice(-24)) {
      const age = formatElapsedLabel(Math.max(0, nowMs - ev.at));
      if (ev.kind === 'agent-json') {
        const head = [ev.model, ev.provider, ev.sessionId ? `sid:${ev.sessionId}` : undefined].filter(Boolean).join(' · ');
        const body = ev.reply ?? ev.summary ?? '';
        lines.push(`[${age}] json${head ? ` (${head})` : ''}: ${body}`);
      } else if (ev.kind === 'tool') {
        const tag = ev.phase === 'start' ? '▶' : ev.ok === false ? '✗' : '✓';
        lines.push(`[${age}] tool ${tag} ${ev.name}${ev.summary ? ` — ${ev.summary}` : ''}`);
      } else if (ev.kind === 'stage') {
        lines.push(`[${age}] stage → ${ev.stage}${ev.detail ? ` (${ev.detail})` : ''}`);
      } else if (ev.kind === 'steer') {
        lines.push(`[${age}] steer[${ev.from}] ⇢ ${ev.input}`);
      } else {
        lines.push(`[${age}] state → ${ev.state}${ev.message ? ` (${ev.message})` : ''}`);
      }
    }
  }
  lines.push('', '--- worktree diff ---');
  lines.push(entry.worktreeDiff ?? '(no worktree diff)');
  lines.push('', '--- logs ---');
  if (entry.logs.length === 0) lines.push('(no logs yet)');
  else lines.push(...entry.logs.slice(-20));
  if (entry.completion) {
    const c = entry.completion;
    lines.push('', '=== 결과 봉투 (Result Envelope) ===');
    if (c.envelope) {
      lines.push(`envelope: ${c.envelope.id} (${c.envelope.kind}) · ${c.envelope.from} → ${c.envelope.to}${c.envelope.correlationId ? ` · corr=${c.envelope.correlationId}` : ''}`);
      lines.push(`body: ${c.envelope.body}`);
    } else {
      lines.push(`status: ${c.status} · summary: ${c.summary}`);
    }
    lines.push('=== 영수 요약 (Receipt Summary) ===');
    const dur = formatElapsedLabel(Math.max(0, c.endedAt - c.startedAt));
    if (c.receipt) {
      lines.push(`receipt: ok=${c.receipt.ok}${c.receipt.exitCode !== undefined ? ` · exit=${String(c.receipt.exitCode)}` : ''} · duration=${dur}${c.receipt.digest ? ` · sha=${c.receipt.digest}` : ''}${c.receipt.changedFiles?.length ? ` · files=${c.receipt.changedFiles.join(',')}` : ''}`);
    } else {
      lines.push(`receipt: ok=${c.status === 'ok'} · duration=${dur} · status=${c.status}`);
    }
    lines.push('[ENDED · 잔해 0 · 탭 닫기(x) 가능]');
  } else {
    lines.push('', '[steer: ctrl+b S 또는 입력 줄] [승격 attach→손 탭: ctrl+b P] [탭 닫기(x): 관전만 종료 · 캡슐 유지]');
  }
  return lines.join('\n');
}

export function projectCapsuleSidebarRows(input: {
  readonly storeRows?: readonly WorkerRow[];
  readonly capsules?: ReadonlyMap<string, InternalCapsuleState>;
  readonly listed: ReturnType<typeof parseListedPanes>;
  readonly nowMs: number;
  /** ELS-SIDE-WORKER-GROUPS: drop done/failed rows this long after they finished (side list only); absent = keep every row. */
  readonly finishedGraceMs?: number;
  readonly staleAfterMs?: number;
  readonly loopAgentBodies?: LoopAgentBodies;
}): CapsuleSidebarRow[] {
  const ptyPanes = new Set(input.listed.panes.filter((p) => p.kind !== 'harness-child').map((p) => p.pane));
  const livePanes = new Set(input.listed.panes.filter(liveParentPane).map((p) => p.pane));
  const parents = workerParentAliases(input.storeRows ?? []);
  const paneById = new Map(input.listed.panes.map(pane => [pane.pane, pane]));
  const knownOwners = new Set(input.listed.panes.flatMap(pane =>
    [pane.seat, pane.ownerSeat, isLoopTabTitle(pane.title ?? '')].flatMap(owner => owner ? [owner.toUpperCase()] : [])));
  const resolveOwner = (parent: string | null | undefined, owner: string | null | undefined): { readonly group?: string; readonly groupCandidates?: readonly string[] } => {
    const pending = [owner, parent];
    const seen = new Set<string>();
    const remoteHints: string[] = [];
    while (pending.length) {
      const id = pending.pop()?.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const bare = parentPaneId(id);
      const pane = paneById.get(bare);
      const paneOwner = pane?.seat ?? pane?.ownerSeat ?? isLoopTabTitle(pane?.title ?? '');
      if (paneOwner) return { group: paneOwner.toUpperCase() };
      const name = id.toUpperCase();
      if (knownOwners.has(name) || input.loopAgentBodies?.has(name)) return { group: name };
      const row = parents.get(id) ?? parents.get(bare) ?? parents.get(`worker-${bare}`);
      if (row) {
        pending.push(row.goal && input.loopAgentBodies?.has(row.goal.toUpperCase()) ? row.goal : undefined, row.owner, row.parent);
      } else if (!pane) {
        // Only the attach view has the federated seat roster and can validate these hints.
        remoteHints.push(name);
      }
    }
    const candidates = [...new Set(remoteHints)];
    return {
      ...(candidates[0] ? { group: candidates[0] } : {}),
      ...(candidates.length > 1 ? { groupCandidates: candidates } : {}),
    };
  };

  const spectatorByWorker = new Map<string, string>();
  for (const p of input.listed.panes) {
    if (p.capsuleWorkerId) spectatorByWorker.set(p.capsuleWorkerId, p.pane);
  }
  if (input.capsules) {
    for (const c of input.capsules.values()) {
      if (c.spectatorPane && input.listed.panes.some((p) => p.pane === c.spectatorPane)) {
        spectatorByWorker.set(c.workerId, c.spectatorPane);
      }
    }
  }
  const seen = new Set<string>();
  const rawList: {
    workerId: string; kind: string; title: string; state: WorkerState; tier?: string;
    startedAt: number; lastActivityMs: number; endedAt?: number; rawParent?: string | null; owner?: string | null; ws?: string | null; cwd?: string | null;
    promotedPane?: string | null; hasResult: boolean; kindLabel: string; finishedAt?: number; fanout?: string | null;
  }[] = [];

  for (const row of input.storeRows ?? []) {
    const strippedId = row.id.startsWith('worker-') ? row.id.slice(7) : row.id;
    if (ptyPanes.has(strippedId) || (row.paneId && ptyPanes.has(row.paneId))) continue;
    seen.add(row.id);
    const live = input.capsules?.get(row.id);
    rawList.push({
      workerId: row.id,
      kind: live?.kind ?? row.kind,
      title: live?.label ?? row.goal ?? row.command ?? row.id,
      state: live?.state ?? row.actualState,
      tier: live?.tier ?? extractWorkerTier(row),
      startedAt: live?.startedAt ?? (Date.parse(row.createdAt) || input.nowMs),
      lastActivityMs: Math.max(Date.parse(row.updatedAt) || Date.parse(row.createdAt) || input.nowMs, live?.events.at(-1)?.at ?? -Infinity),
      endedAt: live?.completion?.endedAt,
      rawParent: live?.parentPane ?? live?.parentWorkerId ?? row.parent,
      owner: live?.owner ?? row.owner,
      ws: live?.ws ?? null,
      cwd: live?.worktreePath ?? live?.cwd ?? null,
      promotedPane: live?.promotedPane ?? null,
      hasResult: Boolean(live?.completion),
      kindLabel: workerKindLabel(row, input.loopAgentBodies, live?.kind),
      finishedAt: live?.completion?.endedAt ?? (Date.parse(row.updatedAt) || undefined),
      fanout: row.fanout,
    });
  }
  if (input.capsules) {
    for (const c of input.capsules.values()) {
      if (seen.has(c.workerId)) continue;
      if (c.promotedPane && ptyPanes.has(c.promotedPane)) continue;
      rawList.push({
        workerId: c.workerId,
        kind: c.kind,
        title: c.label,
        state: c.state,
        ...(c.tier ? { tier: c.tier } : {}),
        startedAt: c.startedAt,
        lastActivityMs: c.events.at(-1)?.at ?? c.startedAt,
        endedAt: c.completion?.endedAt,
        rawParent: c.parentPane ?? c.parentWorkerId,
        owner: c.owner,
        ws: c.ws,
        cwd: c.worktreePath ?? c.cwd,
        promotedPane: c.promotedPane,
        hasResult: Boolean(c.completion),
        kindLabel: VALID_REGISTRY_KINDS.has(c.kind) ? workerKindLabel({ id: c.workerId, kind: c.kind as WorkerKind, goal: c.label, owner: c.owner, paneId: null, eventId: null, capabilitiesJson: null }, input.loopAgentBodies) : c.kind.replace(/-/gu, ' '),
        ...(c.completion ? { finishedAt: c.completion.endedAt } : {}),
      });
    }
  }

  const grace = input.finishedGraceMs;
  const shown = rawList.flatMap(item => {
    const expiresAt = item.lastActivityMs + (input.staleAfterMs ?? Infinity);
    if (item.state === 'working' && input.nowMs >= expiresAt) {
      return grace !== undefined && input.nowMs - expiresAt >= grace ? []
        : [{ ...item, state: 'stalled' as const, endedAt: expiresAt }];
    }
    return grace !== undefined && finishedPastGrace(item.state, item.finishedAt, input.nowMs, grace) ? [] : [item];
  });
  return shown.map((item) => {
    const spectatorPane = spectatorByWorker.get(item.workerId);
    const parentRef = resolveParentPaneRef(item.rawParent, ptyPanes, spectatorByWorker);
    const parentPaneRow = parentRef.parentPane ? input.listed.panes.find((p) => p.pane === parentRef.parentPane) : undefined;
    const ownerRow = item.owner ? input.listed.panes.find((p) => p.seat === item.owner) : undefined;
    const matchedWs = (item.ws ? input.listed.workspaces.find((w) => w.id === item.ws || w.name === item.ws) : undefined)
      ?? (parentPaneRow?.address ? input.listed.workspaces.find((w) => w.id === parentPaneRow.address!.split('/')[0]) : undefined)
      ?? (ownerRow?.address ? input.listed.workspaces.find((w) => w.id === ownerRow.address!.split('/')[0]) : undefined)
      ?? input.listed.workspaces[0];
    const elapsedMs = Math.max(0, (item.endedAt ?? input.nowMs) - item.startedAt);
    const parent = item.rawParent ? parents.get(item.rawParent) ?? parents.get(`worker-${item.rawParent}`) : undefined;
    const ghost = item.rawParent || item.kind === 'inline-agent' || item.kind === 'pane-agent' || item.kind === 'elan'
      ? classifyElsGhost({
          state: item.state,
          lastActivityMs: item.lastActivityMs,
          nowMs: input.nowMs,
          parent,
          parentHasLivePane: !!item.rawParent && livePanes.has(parent?.paneId ?? parentPaneId(item.rawParent)),
          policy: elsGhostPolicy(),
        })
      : undefined;
    const resolved = resolveOwner(item.rawParent, item.owner);
    const groupOf = resolved.group;
    const groupLabel = groupOf && input.loopAgentBodies?.has(groupOf) ? groupOf : 'Background';
    return {
      workerId: item.workerId,
      kind: item.kind,
      title: item.title,
      state: ghost ? 'stalled' : item.state,
      ghost: ghost ?? null,
      ...(item.tier ? { tier: item.tier } : {}),
      elapsedMs,
      elapsedLabel: formatElapsedLabel(elapsedMs),
      ...(parentRef.parentPane ? { parentPane: parentRef.parentPane } : {}),
      ...(parentRef.parentWorkerId ? { parentWorkerId: parentRef.parentWorkerId } : {}),
      ...(item.owner ? { owner: item.owner } : {}),
      wsId: matchedWs?.id ?? item.ws ?? 'CAPSULES',
      workspace: matchedWs?.name ?? item.ws ?? 'CAPSULES',
      ...(item.cwd ? { cwd: item.cwd } : {}),
      ...(spectatorPane ? { spectatorPane } : {}),
      ...(item.promotedPane ? { promotedPane: item.promotedPane } : {}),
      headless: !spectatorPane,
      hasResult: item.hasResult,
      kindLabel: item.kindLabel,
      group: groupOf ?? '',
      ...(resolved.groupCandidates ? { groupCandidates: resolved.groupCandidates } : {}),
      groupLabel,
      ...(item.fanout ? { fanout: item.fanout } : {}),
    };
  });
}

export interface CapsuleSpectatorManager {
  register(input: RegisterCapsuleInput): void;
  setStage(workerId: string, stage: string, detail?: string): void;
  recordAgentJson(workerId: string, payload: string | Omit<Extract<CapsuleStreamEntry, { kind: 'agent-json' }>, 'kind' | 'at'>): void;
  recordToolCall(workerId: string, tool: { readonly name: string; readonly phase: 'start' | 'end'; readonly ok?: boolean; readonly summary?: string }): void;
  appendLog(workerId: string, line: string): void;
  setWorktreeDiff(workerId: string, diffText: string): void;
  refreshWorktreeDiff(workerId: string): string | null;
  complete(workerId: string, completion: CapsuleCompletionRecord): void;
  sidebarRows(nowMs?: number): CapsuleSidebarRow[];
  openTab(workerIdOrPane: string, opts?: { readonly ws?: string }): ElsResult;
  closeTab(workerIdOrPane: string): ElsResult;
  onVirtualPaneClosed(paneId: string): void;
  steer(workerIdOrPane: string, input: string, from?: string): Promise<ElsResult>;
  promote(workerIdOrPane: string, opts?: { readonly ws?: string; readonly title?: string; readonly command?: readonly string[] }): ElsResult;
  renderView(workerId: string): string | null;
  isSpectatorPane(paneId: string): string | undefined;
  dispose(): void;
}

export function createCapsuleSpectatorManager(opts: CapsuleSpectatorOpts): CapsuleSpectatorManager {
  const now = opts.now ?? Date.now;
  const policy = loadCapsuleSpectatorPolicy();
  const sidePolicy = opts.sideWorkersPolicy ?? loadSideWorkersPolicy();
  const loopAgentBodies = opts.loopAgentBodies ?? loadLoopAgentBodies();
  const capsules = new Map<string, InternalCapsuleState>();
  let storeSub: (() => void) | undefined;

  const ensureEntry = (workerId: string): InternalCapsuleState => {
    const existing = capsules.get(workerId);
    if (existing) return existing;
    const row = opts.store?.getWorker(workerId);
    const entry: InternalCapsuleState = {
      workerId,
      kind: row?.kind ?? 'pane-agent',
      label: row?.goal ?? row?.command ?? workerId,
      owner: row?.owner ?? null,
      parentPane: row?.parent?.startsWith('worker-') ? row.parent.slice(7) : null,
      parentWorkerId: row?.parent ?? null,
      ws: null,
      cwd: process.cwd(),
      worktreePath: null,
      tier: row ? extractWorkerTier(row) ?? null : null,
      stage: row && row.actualState !== 'working' ? row.actualState : 'unknown',
      startedAt: row ? (Date.parse(row.createdAt) || now()) : now(),
      state: row?.actualState ?? 'working',
      events: [],
      logs: [],
      worktreeDiff: null,
      completion: null,
      spectatorPane: null,
      promotedPane: null,
    };
    capsules.set(workerId, entry);
    return entry;
  };

  const tabTitle = (entry: InternalCapsuleState): string =>
    `👁 ${entry.label}${entry.tier ? ` [${entry.tier}]` : ''}`;

  const syncOpenTab = (entry: InternalCapsuleState, ghost?: ElsGhost | null): void => {
    if (!entry.spectatorPane) return;
    const text = buildSpectatorText(entry, now(), ghost);
    const res = opts.core.patchVirtual(entry.spectatorPane, {
      text,
      title: tabTitle(entry),
      state: toVirtualPaneState(ghost ? 'stalled' : entry.state),
    });
    if (res.exitCode !== 0) entry.spectatorPane = null;
  };

  const resolveWorkerId = (workerIdOrPane: string): string | undefined => {
    const raw = workerIdOrPane.startsWith(CAPSULE_PANE_PREFIX)
      ? workerIdOrPane.slice(CAPSULE_PANE_PREFIX.length)
      : workerIdOrPane;
    if (capsules.has(raw) || opts.store?.getWorker(raw)) return raw;
    for (const c of capsules.values()) {
      if (c.spectatorPane === raw) return c.workerId;
    }
    const listed = parseListedPanes(opts.core);
    const pane = listed.panes.find((p) => p.pane === raw);
    return pane?.capsuleWorkerId;
  };

  const handleWatchEvent = (ev: WorkerWatchEvent): void => {
    if (ev.workerId.startsWith('host:')) return;
    const row = opts.store?.getWorker(ev.workerId);
    const tracked = capsules.get(ev.workerId);
    if (!tracked && (!row || ev.type === 'stopped')) return;
    const entry = tracked ?? ensureEntry(ev.workerId);
    if (ev.type === 'state' && ev.toState) {
      entry.state = ev.toState;
      pushBounded(entry.events, { kind: 'state', at: Date.parse(ev.at) || now(), state: ev.toState }, policy.maxStreamEvents);
      syncOpenTab(entry);
    } else if (ev.type === 'stopped') {
      if (entry.spectatorPane) syncOpenTab(entry);
    } else if (ev.type === 'output' || ev.type === 'tool' || ev.type === 'result') {
      syncOpenTab(entry);
    }
  };

  if (opts.store) {
    storeSub = opts.store.subscribe(handleWatchEvent);
  }

  return {
    register(input) {
      const existing = capsules.get(input.workerId);
      const startedAt = input.startedAt ?? existing?.startedAt ?? now();
      const entry: InternalCapsuleState = {
        workerId: input.workerId,
        kind: input.kind ?? existing?.kind ?? 'pane-agent',
        label: input.label ?? existing?.label ?? input.workerId,
        owner: input.owner !== undefined ? input.owner : (existing?.owner ?? null),
        parentPane: input.parentPane !== undefined ? input.parentPane : (existing?.parentPane ?? null),
        parentWorkerId: input.parentWorkerId !== undefined ? input.parentWorkerId : (existing?.parentWorkerId ?? null),
        ws: input.ws !== undefined ? input.ws : (existing?.ws ?? null),
        cwd: input.cwd ?? input.worktreePath ?? existing?.cwd ?? process.cwd(),
        worktreePath: input.worktreePath !== undefined ? input.worktreePath : (existing?.worktreePath ?? null),
        tier: input.tier !== undefined ? input.tier : (existing?.tier ?? null),
        stage: input.stage ?? existing?.stage ?? 'unknown',
        startedAt,
        state: input.state ?? existing?.state ?? 'working',
        events: existing?.events ?? [],
        logs: existing?.logs ?? [],
        worktreeDiff: existing?.worktreeDiff ?? null,
        completion: existing?.completion ?? null,
        spectatorPane: existing?.spectatorPane ?? null,
        promotedPane: existing?.promotedPane ?? null,
        promoteCommand: input.promoteCommand ?? existing?.promoteCommand,
        steerHandler: input.steerHandler ?? existing?.steerHandler,
        onPromote: input.onPromote ?? existing?.onPromote,
      };
      capsules.set(input.workerId, entry);
      if (opts.store && !opts.store.getWorker(input.workerId)) {
        const regKind: WorkerKind = VALID_REGISTRY_KINDS.has(entry.kind) ? (entry.kind as WorkerKind) : 'pane-agent';
        opts.store.registerWorker({
          id: entry.workerId,
          kind: regKind,
          goal: entry.label,
          ...(entry.owner ? { owner: entry.owner } : {}),
          ...(entry.parentWorkerId ? { parent: entry.parentWorkerId } : entry.parentPane ? { parent: `worker-${entry.parentPane}` } : {}),
          ...(entry.tier ? { capabilities: { tier: entry.tier }, risk: `tier:${entry.tier}` } : {}),
          bindings: ['els-control', 'pty'],
        });
      }
      syncOpenTab(entry);
    },

    setStage(workerId, stage, detail) {
      const entry = ensureEntry(workerId);
      entry.stage = stage;
      pushBounded(entry.events, { kind: 'stage', at: now(), stage, ...(detail ? { detail } : {}) }, policy.maxStreamEvents);
      syncOpenTab(entry);
    },

    recordAgentJson(workerId, payload) {
      const entry = ensureEntry(workerId);
      if (typeof payload === 'string') {
        try {
          const parsed = JSON.parse(payload) as Record<string, unknown>;
          pushBounded(entry.events, {
            kind: 'agent-json',
            at: now(),
            ...(typeof parsed.sessionId === 'string' ? { sessionId: parsed.sessionId } : {}),
            ...(typeof parsed.provider === 'string' ? { provider: parsed.provider } : {}),
            ...(typeof parsed.model === 'string' ? { model: parsed.model } : {}),
            ...(typeof parsed.reply === 'string' ? { reply: parsed.reply } : {}),
            summary: payload.slice(0, 200),
          }, policy.maxStreamEvents);
          if (typeof parsed.model === 'string' && !entry.tier) entry.tier = parsed.model;
        } catch {
          pushBounded(entry.events, { kind: 'agent-json', at: now(), summary: payload.slice(0, 200) }, policy.maxStreamEvents);
        }
      } else {
        pushBounded(entry.events, { kind: 'agent-json', at: now(), ...payload }, policy.maxStreamEvents);
      }
      syncOpenTab(entry);
    },

    recordToolCall(workerId, tool) {
      const entry = ensureEntry(workerId);
      pushBounded(entry.events, { kind: 'tool', at: now(), ...tool }, policy.maxStreamEvents);
      syncOpenTab(entry);
    },

    appendLog(workerId, line) {
      const entry = ensureEntry(workerId);
      pushBounded(entry.logs, line.slice(0, 500), policy.maxLogLines);
      syncOpenTab(entry);
    },

    setWorktreeDiff(workerId, diffText) {
      const entry = ensureEntry(workerId);
      entry.worktreeDiff = diffText.length > policy.maxDiffChars ? `${diffText.slice(0, policy.maxDiffChars)}\n… (truncated)` : diffText;
      syncOpenTab(entry);
    },

    refreshWorktreeDiff(workerId) {
      const entry = ensureEntry(workerId);
      if (!entry.worktreePath) return entry.worktreeDiff;
      const fresh = safeGitDiff(entry.worktreePath, policy.maxDiffChars);
      if (fresh !== null) {
        entry.worktreeDiff = fresh;
        syncOpenTab(entry);
      }
      return entry.worktreeDiff;
    },

    complete(workerId, completion) {
      const entry = ensureEntry(workerId);
      entry.completion = completion;
      entry.stage = completion.status;
      entry.state = completion.status === 'ok' ? 'done' : 'failed';
      // Zero leftover active callbacks after completion so memory stays bounded.
      entry.steerHandler = undefined;
      if (opts.store?.getWorker(workerId)) {
        try {
          if (opts.store.getWorker(workerId)?.actualState !== entry.state) {
            opts.store.setActualState(workerId, entry.state);
          }
          opts.store.appendEvent({ workerId, type: 'result', paneId: entry.spectatorPane ?? workerId });
        } catch { /* fail-soft */ }
      }
      syncOpenTab(entry);
    },

    sidebarRows(nowMs = now()) {
      return projectCapsuleSidebarRows({
        storeRows: opts.store?.listWorkers(),
        capsules,
        listed: parseListedPanes(opts.core),
        nowMs,
        finishedGraceMs: sidePolicy.finishedGraceMs,
        staleAfterMs: elsGhostPolicy().ghost_after_min * 60_000,
        loopAgentBodies,
      });
    },

    openTab(workerIdOrPane, openOpts) {
      const workerId = resolveWorkerId(workerIdOrPane);
      if (!workerId) return { exitCode: 1, message: `els capsule: unknown worker ${workerIdOrPane}` };
      const entry = ensureEntry(workerId);
      const listed = parseListedPanes(opts.core);
      const projected = projectCapsuleSidebarRows({
        storeRows: opts.store?.listWorkers(),
        capsules,
        listed,
        nowMs: now(),
      }).find((r) => r.workerId === workerId);
      const already = listed.panes.find((p) => p.capsuleWorkerId === workerId || p.pane === entry.spectatorPane);
      if (already) {
        entry.spectatorPane = already.pane;
        syncOpenTab(entry, projected?.ghost);
        return { exitCode: 0, message: JSON.stringify({ pane: already.pane, workerId, alreadyOpen: true }) };
      }
      if (entry.worktreePath && entry.worktreeDiff === null) {
        const diff = safeGitDiff(entry.worktreePath, policy.maxDiffChars);
        if (diff !== null) entry.worktreeDiff = diff;
      }
      const ws = openOpts?.ws ?? entry.ws ?? projected?.workspace ?? 'CAPSULES';
      const parentPane = projected?.parentPane && !projected.parentPane.startsWith(CAPSULE_PANE_PREFIX)
        ? projected.parentPane
        : undefined;
      const opened = opts.core.openVirtual({
        ws,
        cwd: entry.worktreePath ?? entry.cwd,
        title: tabTitle(entry),
        text: buildSpectatorText(entry, now(), projected?.ghost),
        ...(parentPane ? { parentPane } : {}),
        ...(entry.owner ? { ownerSeat: entry.owner } : {}),
        capsuleWorkerId: workerId,
      });
      if (opened.exitCode !== 0) return opened;
      const parsed = JSON.parse(opened.message) as { pane: string; address: string };
      entry.spectatorPane = parsed.pane;
      syncOpenTab(entry, projected?.ghost);
      return { exitCode: 0, message: JSON.stringify({ ...parsed, workerId, state: projected?.state ?? entry.state }) };
    },

    closeTab(workerIdOrPane) {
      const workerId = resolveWorkerId(workerIdOrPane);
      if (!workerId) return { exitCode: 1, message: `els capsule: unknown worker ${workerIdOrPane}` };
      const entry = capsules.get(workerId);
      const listed = parseListedPanes(opts.core);
      const paneId = entry?.spectatorPane ?? listed.panes.find((p) => p.capsuleWorkerId === workerId)?.pane;
      if (!paneId) return { exitCode: 0, message: `els capsule: ${workerId} already headless` };
      // Closing the spectator tab only closes the virtual view; the capsule worker keeps running untouched.
      const res = opts.core.closeVirtual(paneId);
      if (entry) entry.spectatorPane = null;
      return res.exitCode === 0
        ? { exitCode: 0, message: JSON.stringify({ workerId, closedPane: paneId, headless: true }) }
        : res;
    },

    onVirtualPaneClosed(paneId) {
      for (const entry of capsules.values()) {
        if (entry.spectatorPane === paneId) entry.spectatorPane = null;
      }
    },

    async steer(workerIdOrPane, input, from = 'operator') {
      if (typeof input !== 'string' || !input.trim()) {
        return { exitCode: 2, message: 'els capsule steer: non-empty input is required' };
      }
      const workerId = resolveWorkerId(workerIdOrPane);
      if (!workerId) return { exitCode: 1, message: `els capsule steer: unknown worker ${workerIdOrPane}` };
      const entry = ensureEntry(workerId);
      if (entry.state === 'done' || entry.state === 'failed') {
        return { exitCode: 1, message: `els capsule steer: ${workerId} already ${entry.state}` };
      }
      if (entry.steerHandler) {
        try { await entry.steerHandler(input, from); }
        catch (error) { return { exitCode: 1, message: `els capsule steer: handler failed: ${error instanceof Error ? error.message : String(error)}` }; }
      }
      pushBounded(entry.events, { kind: 'steer', at: now(), from, input }, policy.maxStreamEvents);
      if (opts.store?.getWorker(workerId)) {
        try {
          opts.store.appendEvent({ workerId, type: 'steer', paneId: entry.spectatorPane ?? workerId, eventId: `steer:${now()}` });
        } catch { /* fail-soft */ }
      }
      syncOpenTab(entry);
      return { exitCode: 0, message: JSON.stringify({ ok: true, workerId, steered: input }) };
    },

    promote(workerIdOrPane, promoteOpts) {
      const workerId = resolveWorkerId(workerIdOrPane);
      if (!workerId) return { exitCode: 1, message: `els capsule promote: unknown worker ${workerIdOrPane}` };
      const entry = ensureEntry(workerId);
      const listed = parseListedPanes(opts.core);
      const rows = projectCapsuleSidebarRows({
        storeRows: opts.store?.listWorkers(),
        capsules,
        listed,
        nowMs: now(),
      });
      const projected = rows.find((r) => r.workerId === workerId);
      const ws = promoteOpts?.ws ?? entry.ws ?? projected?.workspace ?? 'CAPSULES';
      const parentPane = projected?.parentPane && !projected.parentPane.startsWith(CAPSULE_PANE_PREFIX)
        ? projected.parentPane
        : undefined;
      const command = promoteOpts?.command ?? entry.promoteCommand ?? opts.defaultPromoteCommand ?? [process.env.SHELL || '/bin/sh'];
      const handTitle = promoteOpts?.title ?? (entry.owner ? `${entry.owner} · ${entry.label}` : `hand · ${entry.label}`);
      const cwd = entry.worktreePath ?? entry.cwd;
      const created = opts.core.newPane({
        ws,
        cwd,
        command,
        title: handTitle,
        ...(entry.owner ? { ownerSeat: entry.owner } : {}),
        ...(parentPane ? { parentPane } : {}),
      });
      if (created.exitCode !== 0) return created;
      const parsed = JSON.parse(created.message) as { pane: string; address: string };
      entry.promotedPane = parsed.pane;
      const oldSpectator = entry.spectatorPane;
      entry.spectatorPane = null;
      if (oldSpectator) {
        try { opts.core.closeVirtual(oldSpectator); } catch { /* already gone */ }
      }
      try { entry.onPromote?.({ workerId, paneId: parsed.pane, cwd }); } catch { /* fail-soft */ }
      return { exitCode: 0, message: JSON.stringify({ ...parsed, workerId, promoted: true }) };
    },

    renderView(workerId) {
      if (!capsules.has(workerId) && !opts.store?.getWorker(workerId)) return null;
      const entry = ensureEntry(workerId);
      const nowMs = now();
      const ghost = projectCapsuleSidebarRows({
        storeRows: opts.store?.listWorkers(),
        capsules,
        listed: parseListedPanes(opts.core),
        nowMs,
      }).find((row) => row.workerId === workerId)?.ghost;
      return buildSpectatorText(entry, nowMs, ghost);
    },

    isSpectatorPane(paneId) {
      for (const entry of capsules.values()) {
        if (entry.spectatorPane === paneId) return entry.workerId;
      }
      const listed = parseListedPanes(opts.core);
      return listed.panes.find((p) => p.pane === paneId)?.capsuleWorkerId;
    },

    dispose() {
      storeSub?.();
      storeSub = undefined;
      for (const entry of capsules.values()) {
        entry.steerHandler = undefined;
        entry.onPromote = undefined;
      }
      capsules.clear();
    },
  };
}
