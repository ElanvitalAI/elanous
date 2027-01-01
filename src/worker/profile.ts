// WORKER-UNIFY-V2 profile (§19 · 대표 12-03 «ACP 완전 통합 · 엘란 승격 · 워커 통합») — every worker as ONE profile row.
//
// S: supervisors read workers from different lists — DSP/GUARDIAN the hand pool (seat/hand-pool-live), RUN-DOCTOR the nexus
//    worker registry rows, the active-pool cap a seat-model directive file. A hand's brain was never observed: DSP took it
//    from a directive and the seat name (HAND-CC-*/HAND-AGY-* = subscription).
// C: 12-03 — 18 ACP-brained hands opened on gcp3/aws2 (`eln --model claude:… / agy:…`, seat names HAND-17/24/…) read as eln
//    tabs on their stale directive model: DSP refused them «active_pool: grok cap reached» while 93 ready cells waited.
// Q: from any supervisor's chair, what is a worker — one row, one brain, one idle count, one stall signal?
// A: this pure projection. Hands come from the hand pool (whose pane facts now carry the OBSERVED model ⊕ host ⊕ last event
//    ⊕ the origin's stall decision); the other bodies (harness child · Elan · mission · pod · subagent) come from the nexus
//    worker registry rows. The brain → family ⊕ billing ⊕ pacing table is policy (graphs/policies/worker-fleet.yaml profile).
//    No new ledger: both inputs already exist; this file only names their common face.
//
// 세 얼굴: 관측 = `eln seat pool --json` (model · host · heartbeatAt · stalled per hand) ⊕ the registry rows · 판단 근거 = the
//          profile policy table (first matching rule) · 수복과 인계 = an unknown brain is metered ⊕ active-pool (never free ·
//          never hidden) · an unreadable policy = no brains classified (null), the rows still listed.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { liveChildrenOf } from './waiting-on-children.js';

export type WorkerBilling = 'subscription' | 'flat' | 'metered';
export type WorkerPacing = 'own-window' | 'active-pool';
const BILLINGS: readonly WorkerBilling[] = ['subscription', 'flat', 'metered'];
const PACINGS: readonly WorkerPacing[] = ['own-window', 'active-pool'];

export interface BrainRule { readonly match: string; readonly family: string; readonly billing: WorkerBilling; readonly pacedBy: WorkerPacing }

/** A body that can take a cell when it idles · `familyPrefix` = only workers whose brain family starts with it (null = any brain). */
/** WORKER-ASSIGNABLE-ALL-BODIES — one body the door offers cells to. maxActive = how many workers of this body may hold a cell at
 *  once (null = no cap · `1` on subagent = the one main thread) · kinds = the cell dispatch kinds it fits (null = any). */
export interface AssignableRule {
  readonly body: WorkerBody; readonly familyPrefix: string | null;
  readonly maxActive?: number | null; readonly kinds?: readonly string[] | null;
}

export interface WorkerProfilePolicy {
  readonly brains: readonly BrainRule[];
  readonly unknownBrain: { readonly billing: WorkerBilling; readonly pacedBy: WorkerPacing };
  readonly heartbeatStaleMin: number;
  /** profile.assignable — which idle workers the ONE idle count holds. */
  readonly assignable: readonly AssignableRule[];
}

export const workerProfilePolicyPath = (repoRoot = resolve(import.meta.dir, '../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'worker-fleet.yaml');

/** Parse the `profile:` block of worker-fleet.yaml. Every problem is listed; an invalid block is no policy (never a guess). */
export function parseWorkerProfilePolicy(text: string): { policy: WorkerProfilePolicy | null; errors: string[] } {
  const errors: string[] = [];
  let raw: Record<string, unknown> = {};
  try {
    const v = parseYaml(text) as { profile?: unknown } | null;
    if (v && typeof v.profile === 'object' && v.profile) raw = v.profile as Record<string, unknown>;
    else errors.push('worker-fleet profile: missing');
  } catch (error) { errors.push(`worker-fleet profile: ${error instanceof Error ? error.message : String(error)}`); }
  const brains: BrainRule[] = [];
  (Array.isArray(raw.brains) ? raw.brains : []).forEach((value: unknown, i: number) => {
    const r = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const match = typeof r.match === 'string' ? r.match.trim().toLowerCase() : '';
    const family = typeof r.family === 'string' ? r.family.trim() : '';
    if (!match) errors.push(`profile.brains[${i}].match: required`);
    if (!family) errors.push(`profile.brains[${i}].family: required`);
    if (!BILLINGS.includes(r.billing as WorkerBilling)) errors.push(`profile.brains[${i}].billing: one of ${BILLINGS.join('|')}`);
    if (!PACINGS.includes(r.paced_by as WorkerPacing)) errors.push(`profile.brains[${i}].paced_by: one of ${PACINGS.join('|')}`);
    brains.push({ match, family, billing: r.billing as WorkerBilling, pacedBy: r.paced_by as WorkerPacing });
  });
  if (brains.length === 0) errors.push('profile.brains: a non-empty list is required');
  const u = (raw.unknown_brain && typeof raw.unknown_brain === 'object' ? raw.unknown_brain : {}) as Record<string, unknown>;
  if (!BILLINGS.includes(u.billing as WorkerBilling)) errors.push(`profile.unknown_brain.billing: one of ${BILLINGS.join('|')}`);
  if (!PACINGS.includes(u.paced_by as WorkerPacing)) errors.push(`profile.unknown_brain.paced_by: one of ${PACINGS.join('|')}`);
  const stale = raw.heartbeat_stale_min;
  if (typeof stale !== 'number' || !Number.isFinite(stale) || stale <= 0) errors.push('profile.heartbeat_stale_min: a positive number is required');
  const assignable: AssignableRule[] = [];
  (Array.isArray(raw.assignable) ? raw.assignable : []).forEach((value: unknown, i: number) => {
    const r = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    if (!BODIES.includes(r.body as WorkerBody)) errors.push(`profile.assignable[${i}].body: one of ${BODIES.join('|')}`);
    const prefix = r.family_prefix;
    if (prefix !== undefined && (typeof prefix !== 'string' || !prefix.trim())) errors.push(`profile.assignable[${i}].family_prefix: a non-empty string when given`);
    const max = r.max_active;
    if (max !== undefined && (typeof max !== 'number' || !Number.isInteger(max) || max < 1)) errors.push(`profile.assignable[${i}].max_active: a positive integer when given`);
    const kinds = r.kinds;
    if (kinds !== undefined && (!Array.isArray(kinds) || kinds.length === 0 || kinds.some((k) => typeof k !== 'string' || !k.trim())))
      errors.push(`profile.assignable[${i}].kinds: a non-empty list of dispatch kinds when given`);
    assignable.push({ body: r.body as WorkerBody, familyPrefix: typeof prefix === 'string' && prefix.trim() ? prefix.trim() : null,
      maxActive: typeof max === 'number' ? max : null, kinds: Array.isArray(kinds) ? kinds.filter((k): k is string => typeof k === 'string').map((k) => k.trim()) : null });
  });
  if (assignable.length === 0) errors.push('profile.assignable: a non-empty list is required');
  return errors.length ? { policy: null, errors } : {
    policy: { brains, unknownBrain: { billing: u.billing as WorkerBilling, pacedBy: u.paced_by as WorkerPacing }, heartbeatStaleMin: stale as number, assignable },
    errors,
  };
}

/** The live profile policy · null when the file or its `profile:` block is unreadable (callers degrade to «brain unknown»). */
export function loadWorkerProfilePolicy(path = workerProfilePolicyPath()): WorkerProfilePolicy | null {
  try { return existsSync(path) ? parseWorkerProfilePolicy(readFileSync(path, 'utf8')).policy : null; } catch { return null; }
}

export interface WorkerBrain {
  /** The observed model id, as the worker runs it (`claude:claude-sonnet-5-5` · `gpt-6.1-terra` · `z-ai/glm-5.3`). */
  readonly model: string;
  /** The name supervisors count by (`acp:claude` · `acp:agy` · `codex` · `grok` · `glm` …). */
  readonly family: string;
  readonly billing: WorkerBilling;
  readonly pacedBy: WorkerPacing;
}

/** A model id → its brain (first matching rule on the whole id, then on the part after the last «/») · null = no model. */
export function brainOf(model: string | undefined | null, policy: WorkerProfilePolicy): WorkerBrain | null {
  const id = (model ?? '').trim();
  if (!id) return null;
  const low = id.toLowerCase();
  const tail = low.split('/').pop() ?? low;
  const rule = policy.brains.find((r) => low.startsWith(r.match)) ?? policy.brains.find((r) => tail.startsWith(r.match));
  if (rule) return { model: id, family: rule.family, billing: rule.billing, pacedBy: rule.pacedBy };
  const word = /^[a-z][a-z0-9]*/.exec(tail)?.[0] ?? tail;
  return { model: id, family: word, billing: policy.unknownBrain.billing, pacedBy: policy.unknownBrain.pacedBy };
}

/** Which body a worker runs in — the cost/isolation layer of §19 (the profile itself is the same for every body). */
export type WorkerBody = 'hand' | 'seat-tab' | 'subagent' | 'harness-child' | 'ta' | 'elan' | 'mission' | 'pod' | 'cli' | 'shell' | 'browser';
const BODIES: readonly WorkerBody[] = ['hand', 'seat-tab', 'subagent', 'harness-child', 'ta', 'elan', 'mission', 'pod', 'cli', 'shell', 'browser'];
export type WorkerProfileState = 'idle' | 'working' | 'needs-approval' | 'stalled' | 'done' | 'failed' | 'no-pane';

export interface WorkerProfile {
  /** A hand's seat · otherwise the registry row id. */
  readonly id: string;
  readonly body: WorkerBody;
  /** Original registry contract kind; absent for hand-pool-only profiles. */
  readonly kind?: string;
  /** Registry identity of a hand whose ELS pane row was deduplicated into this profile. */
  readonly registryId?: string;
  readonly seat: string | null;
  readonly brain: WorkerBrain | null;
  readonly host: string | null;
  /** The space it belongs to (a hand's home coordinator · a registry row's owner). */
  readonly area: string | null;
  readonly state: WorkerProfileState;
  readonly cell: string | null;
  /** Epoch ms of the last thing the worker did (pane event · registry write) · null = never seen. */
  readonly heartbeatAt: number | null;
  /** Start of the current registry state, when known; distinct from heartbeat. */
  readonly stateSince?: number | null;
  /** Raw registry state, before heartbeat-based stall inference. */
  readonly reportedState?: string;
  readonly stalled: boolean;
  readonly parent: string | null;
  /** WORKER-UNIFY census: a hand's live pane address (`<host>:<local>`) — the handle run-doctor reads the screen through. */
  readonly address?: string;
  /** Where the brain came from: `pane` = observed (els origin model) · `directive` = the seat-model directive (desired — the
   *  pane reported none). Absent = no brain. */
  readonly brainFrom?: 'pane' | 'directive';
  /** A hand's pane-state start (epoch ms) — idle minutes and the longest-idle order read it. */
  readonly since?: number;
  /** SUBAGENT-WIP-INVISIBLE — live children (subagents · harness children) this worker waits on; > 0 = `working`, never idle. */
  readonly waitingOn?: number;
}

/** The hand-pool facts a profile reads (seat/hand-pool.ts HandPoolEntry — kept structural so this file imports no seat code). */
export interface HandFacts {
  readonly seat: string;
  readonly home: string;
  readonly state: 'idle' | 'working' | 'no-pane';
  readonly cell?: string;
  readonly host?: string;
  readonly model?: string;
  readonly heartbeatAt?: number;
  readonly stalled?: boolean;
  readonly address?: string;
  /** Epoch ms the current pane state began (idle since · working since). */
  readonly since?: number;
  /** The seat-model directive's model — the brain only when the pane reported none (brainFrom «directive»). */
  readonly directiveModel?: string;
}

/** The registry facts a profile reads (nexus/worker-registry/types.ts WorkerRow, structural). */
export interface RegistryFacts {
  readonly id: string;
  readonly kind: string;
  readonly host: string | null;
  readonly owner: string | null;
  readonly parent: string | null;
  readonly capabilitiesJson: string | null;
  readonly actualState: string;
  readonly updatedAt: string;
  readonly stateSince?: string | null;
  /** Who wrote the row, when the id does not say (agent-mission: paneId `mission-<branch>` · els pod tab: goal `pod:<run>` ·
   *  federation mirror: goal `remote-tab:<host>`). */
  readonly goal?: string | null;
  readonly paneId?: string | null;
}

const up = (s: string): string => s.trim().toUpperCase();
/** els owns one row per pty pane (src/els/worker-ledger-live.ts paneWorkerId) — for a hand that row IS the hand's tab. */
const ELS_PANE_ROW = /^worker-/;

export function handProfile(hand: HandFacts, policy: WorkerProfilePolicy | null): WorkerProfile {
  const stalled = hand.stalled === true && hand.state !== 'no-pane';
  const from = hand.model ? 'pane' as const : hand.directiveModel ? 'directive' as const : null;
  const brain = policy && from ? brainOf(from === 'pane' ? hand.model : hand.directiveModel, policy) : null;
  return {
    id: up(hand.seat), body: 'hand', seat: up(hand.seat), brain,
    host: hand.host ?? null, area: hand.home ? up(hand.home) : null,
    state: stalled ? 'stalled' : hand.state, cell: hand.cell ?? null, heartbeatAt: hand.heartbeatAt ?? null, stalled, parent: null,
    ...(hand.address ? { address: hand.address } : {}), ...(brain && from ? { brainFrom: from } : {}),
    ...(hand.since !== undefined ? { since: hand.since } : {}),
  };
}

function capabilities(row: RegistryFacts): { driver?: string; cellId?: string; model?: string } {
  try {
    const c = JSON.parse(row.capabilitiesJson ?? '{}') as { fleet?: { driver?: unknown }; cellId?: unknown; model?: unknown };
    return {
      ...(typeof c.fleet?.driver === 'string' ? { driver: c.fleet.driver } : {}),
      ...(typeof c.cellId === 'string' ? { cellId: c.cellId } : {}),
      ...(typeof c.model === 'string' ? { model: c.model } : {}),
    };
  } catch { return {}; }
}

function bodyOf(row: RegistryFacts, driver: string | undefined): WorkerBody {
  if (row.kind === 'elan' || driver === 'elan') return 'elan';
  if (driver === 'subagent' || row.kind === 'inline-agent') return 'subagent';
  if (driver === 'ta') return 'ta';
  if (driver === 'hand') return 'seat-tab';
  if (driver === 'child-harness') return 'harness-child';
  // WORKER-UNIFY-V2 census: the writers that leave no driver mark — agent-mission (driver.ts) · els pod tab (pod-tab-worker.ts)
  // · the federation's remote-tab mirror (federation.ts) — are named by the marks they do leave.
  if ((row.paneId ?? '').startsWith('mission-')) return 'mission';
  if ((row.goal ?? '').startsWith('pod:')) return 'pod';
  if ((row.goal ?? '').startsWith('remote-tab:')) return 'seat-tab';
  if (ELS_PANE_ROW.test(row.id)) return row.kind === 'cli' ? 'cli' : 'seat-tab';
  if (row.kind === 'cli') return 'cli';
  if (row.kind === 'shell' || row.kind === 'script') return 'shell';
  if (row.kind === 'browser') return 'browser';
  return 'harness-child';
}

const PROFILE_STATES: readonly string[] = ['idle', 'working', 'needs-approval', 'stalled', 'done', 'failed'];

export function registryProfile(row: RegistryFacts, policy: WorkerProfilePolicy | null, nowMs: number): WorkerProfile {
  const caps = capabilities(row);
  const body = bodyOf(row, caps.driver);
  const at = Date.parse(row.updatedAt);
  const heartbeatAt = Number.isFinite(at) ? at : null;
  const staleMs = (policy?.heartbeatStaleMin ?? Number.POSITIVE_INFINITY) * 60_000;
  // els tabs/shells do not emit periodic heartbeats; only explicit `stalled` marks them stalled.
  const hasHeartbeat = body !== 'seat-tab' && body !== 'cli' && body !== 'shell' && body !== 'browser';
  const stalled = row.actualState === 'stalled'
    || (hasHeartbeat && row.actualState === 'working' && heartbeatAt !== null && nowMs - heartbeatAt > staleMs);
  const state = (stalled ? 'stalled' : PROFILE_STATES.includes(row.actualState) ? row.actualState : 'working') as WorkerProfileState;
  return {
    id: row.id, body, kind: row.kind, seat: null, brain: policy ? brainOf(caps.model, policy) : null,
    host: row.host, area: row.owner ? up(row.owner) : null, state, cell: caps.cellId ?? null, heartbeatAt, stalled, parent: row.parent,
    reportedState: row.actualState,
    ...(row.stateSince !== undefined ? { stateSince: row.stateSince && Number.isFinite(Date.parse(row.stateSince)) ? Date.parse(row.stateSince) : null } : {}),
  };
}

/**
 * All workers, one row each: the hand pool's hands, then every registry row that is not a hand's own els pane row (that row
 * is the same tab — listing it twice would count one hand as two workers). Ended rows (done · failed) stay listed: a
 * supervisor reading results reads them here too.
 */
export function workerProfiles(input: { readonly hands: readonly HandFacts[]; readonly registry: readonly RegistryFacts[];
  readonly policy: WorkerProfilePolicy | null; readonly now: number }): WorkerProfile[] {
  const hands = input.hands.map((h) => {
    const profile = handProfile(h, input.policy);
    const rows = input.registry.filter(r => ELS_PANE_ROW.test(r.id) && r.owner && up(r.owner) === profile.id);
    if (rows.length !== 1) return profile;
    const row = rows[0]!;
    // Older hand-pool readers did not carry the origin stall bit. In that case the
    // pane row is the only explicit signal; do not let the deduplication hide it.
    const stalled = profile.stalled || (profile.state !== 'no-pane' && row.actualState === 'stalled');
    return { ...profile, kind: row.kind, registryId: row.id, reportedState: row.actualState,
      ...(stalled ? { state: 'stalled' as const, stalled } : {}),
      stateSince: row.stateSince && Number.isFinite(Date.parse(row.stateSince)) ? Date.parse(row.stateSince) : null, parent: row.parent };
  });
  const handSeats = new Set(hands.map((h) => h.id));
  const rest = input.registry
    .filter((row) => !(ELS_PANE_ROW.test(row.id) && row.owner !== null && handSeats.has(up(row.owner))))
    .map((row) => registryProfile(row, input.policy, input.now));
  return [...hands, ...rest].map((p) => waitingProfile(p, input));
}

/**
 * SUBAGENT-WIP-INVISIBLE — an idle worker with live children in the registry is `working · waiting on N subagents` (a hand's
 * keys = its seat ⊕ its own els pane rows). No policy = no heartbeat clock = no hold (the pre-fix reading, never a guess).
 */
function waitingProfile(p: WorkerProfile, input: { readonly registry: readonly RegistryFacts[]; readonly policy: WorkerProfilePolicy | null; readonly now: number }): WorkerProfile {
  if (p.state !== 'idle' || !input.policy) return p;
  const keys = p.body === 'hand'
    ? [p.id, ...input.registry.filter((r) => ELS_PANE_ROW.test(r.id) && r.owner !== null && up(r.owner) === p.id).map((r) => r.id)]
    : [p.id];
  const w = liveChildrenOf(input.registry, keys, { nowMs: input.now, staleMin: input.policy.heartbeatStaleMin });
  return w.waitingOn > 0 ? { ...p, state: 'working', waitingOn: w.waitingOn } : p;
}

/** Hands only — the rule when no profile policy can be read (a brain is unknown then, so no ACP body can be told apart). */
const HANDS_ONLY: readonly AssignableRule[] = [{ body: 'hand', familyPrefix: null }];

/**
 * THE idle predicate (census KPI line · its byBody/byBrain/byHost tables · the assignment order · DSP idle_hands_with_ready_cells
 * · GUARDIAN ready-per-idle): idle, no cell, not stalled, in a body profile.assignable names.
 * Every count of «idle» goes through here — never a second `state === 'idle'` test.
 */
export function isIdleWorker(p: WorkerProfile, policy: Pick<WorkerProfilePolicy, 'assignable'> | null): boolean {
  if (p.state !== 'idle' || p.cell !== null || p.stalled) return false;
  return isAssignableBody(p, policy);
}
/** A worker in a body profile.assignable names — whatever its state. The set the
 *  «일하는 손 비율» KPI counts over (census workingHandsKpi). */
export function isAssignableBody(p: WorkerProfile, policy: Pick<WorkerProfilePolicy, 'assignable'> | null): boolean {
  return (policy?.assignable ?? HANDS_ONLY).some((r) => r.body === p.body
    && (r.familyPrefix === null || (p.brain?.family ?? '').startsWith(r.familyPrefix)));
}

/** The profile.assignable rule a worker falls under (the first that names its body and brain) · null = not assignable. */
export function assignableRuleOf(p: Pick<WorkerProfile, 'body' | 'brain'>, policy: Pick<WorkerProfilePolicy, 'assignable'> | null): AssignableRule | null {
  return (policy?.assignable ?? HANDS_ONLY).find((r) => r.body === p.body
    && (r.familyPrefix === null || (p.brain?.family ?? '').startsWith(r.familyPrefix))) ?? null;
}

/**
 * WORKER-ASSIGNABLE-ALL-BODIES — may this idle worker take a cell of this dispatch kind now? Its rule's kinds fit the cell
 * (no kinds = any · a cell with no kind fits any rule) and fewer than maxActive workers of its body hold a cell (`activeByBody`
 * = the door's count of busy workers per body). Every body the policy names is offered the same way — no body is special.
 */
export function bodyTakes(p: Pick<WorkerProfile, 'body' | 'brain'>, cellKind: string | undefined, activeByBody: ReadonlyMap<WorkerBody, number>,
  policy: Pick<WorkerProfilePolicy, 'assignable'> | null): boolean {
  const rule = assignableRuleOf(p, policy);
  if (!rule) return false;
  if (rule.kinds && cellKind && !rule.kinds.includes(cellKind)) return false;
  return rule.maxActive == null || (activeByBody.get(p.body) ?? 0) < rule.maxActive;
}

/** The ONE idle set (see isIdleWorker). */
export function idleWorkers(profiles: readonly WorkerProfile[], policy: Pick<WorkerProfilePolicy, 'assignable'> | null): WorkerProfile[] {
  return profiles.filter((p) => isIdleWorker(p, policy));
}

/** Outside the eln tab cap of hands.yaml active_pool: the brain's own subscription window paces it. */
export function pacedByOwnWindow(profile: Pick<WorkerProfile, 'brain'>): boolean {
  return profile.brain?.pacedBy === 'own-window';
}

/**
 * The ONE stall signal: each stall episode (worker id ⊕ its last heartbeat) signals once. `seen` is the caller's memory of
 * signalled episodes (a supervisor's state file) — a worker that beats again and stalls again is a new episode.
 */
export function stallSignals(profiles: readonly WorkerProfile[], seen: ReadonlySet<string>): { signals: WorkerProfile[]; seen: Set<string> } {
  const next = new Set<string>();
  const signals: WorkerProfile[] = [];
  for (const p of profiles) {
    if (!p.stalled) continue;
    const key = `${p.id}@${p.heartbeatAt ?? 'never'}`;
    next.add(key);
    if (!seen.has(key)) signals.push(p);
  }
  return { signals, seen: next };
}

/** One count per brain family ⊕ billing — the KPI line every supervisor prints the same way. */
/** idle = isIdleWorker · parked = idle-state but not assignable (holds a cell · a body profile.assignable does not name, e.g. a
 *  pod tab) · stalled · working = the rest. idle ⊕ parked ⊕ working ⊕ stalled = every live worker; idle = the ONE idle count. */
export interface WorkerCounts { idle: number; working: number; stalled: number; parked: number }
export type WorkerBucket = keyof WorkerCounts;

export const isLiveWorker = (p: WorkerProfile): boolean => p.state !== 'no-pane' && p.state !== 'done' && p.state !== 'failed';

export function bucketOf(p: WorkerProfile, policy: Pick<WorkerProfilePolicy, 'assignable'> | null): WorkerBucket {
  if (p.stalled) return 'stalled';
  if (isIdleWorker(p, policy)) return 'idle';
  return p.state === 'idle' ? 'parked' : 'working';
}

/** Live workers counted per `<family>/<billing>` — the same buckets as the census KPI (one idle definition). */
export function profileCounts(profiles: readonly WorkerProfile[], policy: Pick<WorkerProfilePolicy, 'assignable'> | null): Record<string, WorkerCounts> {
  const out: Record<string, WorkerCounts> = {};
  for (const p of profiles) {
    if (!isLiveWorker(p)) continue;
    const key = `${p.brain?.family ?? 'unknown'}/${p.brain?.billing ?? 'unknown'}`;
    (out[key] ??= { idle: 0, working: 0, stalled: 0, parked: 0 })[bucketOf(p, policy)] += 1;
  }
  return out;
}
