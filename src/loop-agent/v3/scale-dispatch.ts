// JUDGE-SCALE-OUT-WIRE (0.4.3 P0 · 대표 12-01 17:3x «판정 일이 많아졌을 때 원격 포함 어떤 식으로 동작하는지» · 17:4x «리뷰 루프도
// 스케일 · 수호자와 연계» · «리뷰·구현 LLM 은 수호자가 일괄 공급») — the `loop-scale-out.dispatch` node of ANY loop agent whose
// agent.yaml declares `scale:` (judge-butler · review-loop).
//
// S: the shared executor existed, but no body ran it — the butler's graph had no dispatch node and the shared door ran only the
//    entry node, so a failed butler tick (retry-wait) stopped everything behind it.
// C: one dispatch per wake, after the body (ok OR fail), every number from agent.yaml / the guardian: host room = the guardian's
//    live host facts (kit/stage-slots liveLaneHosts ⊕ hostRoom) registered in worker_hosts · budget = the GUARDIAN resource door
//    (graphs/policies/res-budget.yaml · res spend) · LLM supply lanes = the guardian's supply plan (adapter below · TODO cell
//    GUARDIAN-LLM-SUPPLY) · security-review concurrency = the guardian's review slot cap minus what the review loop holds.
// A: `scaleDispatchOnce` (pure over its deps · the sim and the live door run the same code) ⊕ `liveScaleDispatch` (the live deps).
//    Its state lives in the table next to WorkerRegistryStore (kit/loop-scale-out saveScaleState). Plan · lease · persist · card
//    only — the body that runs a leased capsule's work remotely is cell CAPSULE-EXECUTOR (existing remote doors).
//
// 세 얼굴: 관측 = <stateRoot>/loop-agents/<id>/last-scale.json (loop dump «scale» line) / 판단 근거 = agent.yaml scale: ⊕ the guardian
//   facts above / 수복과 인계 = a budget-refusal episode → ONE L0 card (deduped by episode key) · an unreadable source = that input
//   is empty this wake (the dispatcher still reaps and re-leases what it holds).
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadScaleState,
  saveScaleState,
  type GuardianBudgetGate,
  type ScaleHostCapacity,
  type ScaleL0Card,
  type ScaleOutStatus,
  type ScaleSupplyLane,
  type ScaleWorkItem,
  type ScaleWorkKind,
} from '../../kit/loop-scale-out/index.js';
import {
  createFileCapsuleSignSink,
  createLiveCapsuleDoorRunner,
  executeLeasedCapsules,
  liveFleetPolicy,
  type CapsuleDoorBuilderOpts,
  type CapsuleDoorRunner,
  type CapsuleReceipt,
  type CapsuleSignSink,
} from '../../kit/loop-scale-out/capsule-executor.js';
import type { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import type { AgentScalePolicy, CompiledAgent } from './agent-yaml.js';
import { createAgentScaleOutExecutor, runScaleOutDispatchTick } from './scale-out-kind.js';

export interface ScaleDispatchDeps {
  readonly agent: CompiledAgent;
  readonly registry: WorkerRegistryStore;
  readonly nowMs: number;
  /** waiting work now (the queue snapshot of the agent's own body) — items already queued / leased / committed coalesce */
  incoming(): readonly ScaleWorkItem[] | null;
  /** Current board owner, read when considering a queued item for a lease. */
  cellOwner?(cell: string): string | null;
  /** SCALE-POISON-PARK: reconcile the persisted queue with incoming() (only when it returned a snapshot, not null) */
  readonly reconcile?: boolean;
  /** SCALE-POISON-PARK breaker: max new capsules this wake (null = closed) — the live dep reads capsule_success_ratio_min */
  breakerProbe?(): number | null;
  /** SCALE-HEAD-GATE: keep-predicate over the whole queue (open PR at the same head) · null = no fresh snapshot */
  keepItem?(): ((item: ScaleWorkItem) => boolean) | null;
  /** the guardian's live host facts (freeSlots = live free count · our capsules already in it) */
  hosts(): readonly ScaleHostCapacity[];
  readonly budgetGate: GuardianBudgetGate;
  /** the guardian's LLM supply plan · null = no lane bound */
  supplyLanes(): readonly ScaleSupplyLane[] | null;
  /** per-kind concurrent caps (security-review ← review slot cap − the review loop's in-flight reviews) */
  kindCaps(): Partial<Record<ScaleWorkKind, number>>;
  postCard(card: ScaleL0Card): void;
}

export function guardianBudgetGate(readRefusal: () => string | null): GuardianBudgetGate {
  let refusal: string | null;
  try { refusal = readRefusal(); } catch { refusal = 'guardian-budget: unavailable'; }
  return { authorize: () => refusal ? { ok: false as const, reason: refusal } : { ok: true as const } };
}

export function withReviewSlots(runner: CapsuleDoorRunner, slots: import('../../kit/stage-ledger/review.js').ReviewSlotPort): CapsuleDoorRunner {
  return { async run(ctx) {
    const item = ctx.lease.item;
    if (item.kind !== 'security-review') return runner.run(ctx);
    if (!item.pr) return { ok: false, exitCode: 1, summary: 'security review requires a PR', verdict: 'HOLD' };
    const slot = slots.acquire({ pr: String(item.pr), head: item.head, seat: 'scale-out', engine: ctx.lease.lane ?? 'scale-out' });
    // CAPSULE-OUTCOME-CLASS: a busy review slot is the slot's, not the PR's — infra (no attempt spent)
    if (slot.status !== 'acquired' || !slot.token) return { ok: false, exitCode: 1, summary: `review slot unavailable: ${slot.reason ?? slot.status}`, verdict: 'HOLD', outcomeClass: 'infra' };
    let outcome: Record<string, unknown> = { status: 'failed' };
    try {
      const result = await runner.run({ ...ctx, invocation: { ...ctx.invocation, env: { ...ctx.invocation.env, ELANOUS_REVIEW_SLOT_TOKEN: slot.token } } });
      outcome = { status: result.ok ? 'done' : 'failed', reason: result.reason ?? result.summary };
      return result;
    } finally { slots.release(slot.token, outcome); }
  } };
}

export interface ScaleDispatchResult { readonly status: ScaleOutStatus; readonly leased: number; readonly hostsRegistered: readonly string[]; readonly cards: number }

export interface ScaleDispatchExecuteDeps extends ScaleDispatchDeps {
  readonly runner: CapsuleDoorRunner;
  readonly signSink: CapsuleSignSink;
  readonly doorOpts?: CapsuleDoorBuilderOpts;
  readonly renewIntervalMs?: number;
  readonly ledgerPath?: string;
  readonly now?: () => number;
}

export interface ScaleDispatchExecuteResult extends ScaleDispatchResult {
  readonly executed: readonly CapsuleReceipt[];
  readonly signed: number;
  readonly fenced: number;
  readonly failed: number;
  readonly peakConcurrent: number;
  readonly renewals: number;
}

/** Apply the board boundary to new and persisted queued items before acquiring leases. */
function dispatchKeep(d: ScaleDispatchDeps): ((item: ScaleWorkItem) => boolean) | null {
  const keep = d.keepItem?.() ?? null;
  if (d.agent.policies.scope_assignments !== 1) return keep;
  return item => Boolean(d.agent.space) && (keep?.(item) ?? true) && d.cellOwner?.(item.cell) === d.agent.space;
}

/** One dispatch wake: load state → register hosts → enqueue → reap ⊕ lease → cards → save. */
export function scaleDispatchOnce(d: ScaleDispatchDeps): ScaleDispatchResult {
  const ex = createAgentScaleOutExecutor(d.agent, { registry: d.registry, now: () => d.nowMs });
  ex.importState(loadScaleState(d.registry, d.agent.id));
  const hosts = d.hosts();
  // worker_hosts is the canonical host registry — a lease on an unregistered host is refused («unknown host»)
  const hostsRegistered: string[] = [];
  for (const h of hosts) if (!d.registry.getHost(h.name)) { d.registry.upsertHost({ name: h.name }); hostsRegistered.push(h.name); }
  ex.setLanes(d.supplyLanes());
  for (const [k, n] of Object.entries(d.kindCaps())) ex.setKindCap(k as ScaleWorkKind, n ?? null);
  const leased = runScaleOutDispatchTick(ex, { incoming: d.incoming(), hosts, budgetGate: d.budgetGate, nowMs: d.nowMs, ...(d.reconcile ? { reconcile: true } : {}), breakerProbe: d.breakerProbe?.() ?? null, keep: dispatchKeep(d) }).length;
  const cards = ex.drainL0Cards();
  for (const c of cards) d.postCard(c);
  saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(d.nowMs));
  return { status: ex.status(d.nowMs), leased, hostsRegistered, cards: cards.length };
}

/**
 * CAPSULE-EXECUTOR: full scale-out wake — plan ⊕ lease → persist active leases → execute all leased capsules
 * concurrently through existing remote doors with D1 renewal and generation-fenced signing → persist final state.
 */
export async function scaleDispatchAndExecute(d: ScaleDispatchExecuteDeps): Promise<ScaleDispatchExecuteResult> {
  const clock = d.now ?? (() => d.nowMs);
  const ex = createAgentScaleOutExecutor(d.agent, { registry: d.registry, now: clock });
  ex.importState(loadScaleState(d.registry, d.agent.id));
  const hosts = d.hosts();
  const hostsRegistered: string[] = [];
  for (const h of hosts) if (!d.registry.getHost(h.name)) { d.registry.upsertHost({ name: h.name }); hostsRegistered.push(h.name); }
  const lanes = d.supplyLanes();
  ex.setLanes(lanes);
  for (const [k, n] of Object.entries(d.kindCaps())) ex.setKindCap(k as ScaleWorkKind, n ?? null);
  const leasedCapsules = runScaleOutDispatchTick(ex, { incoming: d.incoming(), hosts, budgetGate: d.budgetGate, nowMs: clock(), ...(d.reconcile ? { reconcile: true } : {}), breakerProbe: d.breakerProbe?.() ?? null, keep: dispatchKeep(d) });
  const cards = ex.drainL0Cards();
  for (const c of cards) d.postCard(c);
  // Persist active leases before launching remote doors so concurrent wakes observe the leased shards.
  saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(clock()));

  const doorOpts: CapsuleDoorBuilderOpts = {
    ...(d.doorOpts ?? {}),
    ...(lanes && !d.doorOpts?.supplyPlan ? { supplyPlan: { lanes } } : {}),
  };
  const batch = await executeLeasedCapsules({
    executor: ex,
    leases: leasedCapsules,
    runner: d.runner,
    signSink: d.signSink,
    doorOpts,
    ...(d.renewIntervalMs !== undefined ? { renewIntervalMs: d.renewIntervalMs } : {}),
    ...(d.ledgerPath ? { ledgerPath: d.ledgerPath } : {}),
    now: clock,
  });

  const endMs = clock();
  saveScaleState(d.registry, d.agent.id, ex.exportState(), new Date(endMs));
  return {
    status: ex.status(endMs),
    leased: leasedCapsules.length,
    hostsRegistered,
    cards: cards.length,
    executed: batch.receipts,
    signed: batch.signed,
    fenced: batch.fenced,
    failed: batch.failed,
    peakConcurrent: batch.peakConcurrent,
    renewals: batch.renewals,
  };
}

// ── work sources (what each scaled agent's own body already measured) ─────────────────────────────────────────────────
const REASON_KIND: Readonly<Record<string, ScaleWorkKind>> = { sign: 'judge-candidate', signable: 'judge-candidate', missing: 'e4-run', security: 'security-review' };

/** judge-butler: the queue rows its last tick wrote (last-tick.json `queue` · a failed tick leaves the previous rows = still waiting). */
/** estMs = the work estimate when the body gives none: one lease_ttl_min (the unit a live capsule renews in · the executor learns real ÷ estimate). */
export function judgeQueueItems(lastTick: unknown, nowMs: number, estMs: number): ScaleWorkItem[] {
  type QueueSnapshotRow = { cell?: string; reason?: string; since?: string; pr?: number; head?: string; evidenceCommandPresent?: boolean };
  const tick = lastTick as { scaleQueue?: readonly QueueSnapshotRow[]; queue?: readonly QueueSnapshotRow[] } | null;
  const rows = tick?.scaleQueue ?? tick?.queue ?? [];
  return rows.flatMap((r) => {
    const kind = r.reason ? REASON_KIND[r.reason] : undefined;
    if (!r.cell || !kind) return [];
    // A pre-gate snapshot cannot authorize an evidence run, even if the preceding judge tick failed.
    if (kind === 'e4-run' && r.evidenceCommandPresent !== true) return [];
    const at = r.since ? Date.parse(r.since) : NaN;
    const enq = Number.isFinite(at) ? at : nowMs;
    // Legacy queue snapshots did not carry PR facts; retain their existing shard identity.
    const head = r.head || enq.toString(16).padStart(12, '0');
    return [{ id: r.pr ? `${r.cell}:${kind}:${r.pr}:${head}` : `${r.cell}:${kind}`, kind, cell: r.cell, head, ...(r.pr ? { pr: r.pr } : {}), enqueuedAtMs: enq, estDurationMs: estMs, estCostUsd: 0 }];
  });
}

/** review-loop: review-required PR@head waits (land graph ledger ⊕ the butler's security-only requests · kit/review-loop). */
export function reviewWaitItems(waits: ReadonlyArray<{ pr: number; head: string; since: string; cell?: string }>, nowMs: number, estMs: number): ScaleWorkItem[] {
  return waits.map((w) => {
    const at = Date.parse(w.since);
    return { id: `PR#${w.pr}@${w.head.slice(0, 12)}`, kind: 'security-review' as const, cell: w.cell ?? `PR-${w.pr}`, head: w.head, pr: w.pr,
      enqueuedAtMs: Number.isFinite(at) ? at : nowMs, estDurationMs: estMs, estCostUsd: 0 };
  });
}

/**
 * GUARDIAN-LLM-SUPPLY adapter (대표 12-01 17:4x «리뷰·구현 LLM 은 수호자가 일괄 공급»): the ONE place a dispatcher asks for its LLM
 * lanes. TODO(GUARDIAN-LLM-SUPPLY): the guardian has no supply function yet → null = no lane gating (the review loop's own
 * review-mix pick still runs inside the review). Never read review-mix.yaml here.
 */
export function guardianSupplyLanes(_agentId: string): readonly ScaleSupplyLane[] | null {
  return null;
}

// ── live deps ─────────────────────────────────────────────────────────────────────────────────────────────────────────
function readJson(p: string): unknown { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } }

/** OP-PHASE (구독 확장): scale.max_parallel follows the agent's phase knob scale_max_parallel (agent.yaml phase: · REVIEW-LOOP) —
 *  per_host never above it. A non-subscriber / any error = the compiled numbers (fail-open). */
export function phaseScale(address: string, scale: AgentScalePolicy, policies: Readonly<Record<string, number>>, stateRoot: string, nowMs: number): AgentScalePolicy {
  if (process.env.ELANOUS_PHASE_OFF === '1' || policies.scale_max_parallel !== scale.maxParallel) return scale; // not $policies.scale_max_parallel
  try {
    const op = require('../../kit/op-phase/live.js') as typeof import('../../kit/op-phase/live.js');
    const v = op.phasePolicies(address, policies, stateRoot, nowMs).scale_max_parallel;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v === scale.maxParallel) return scale;
    return { ...scale, maxParallel: v, perHost: Math.min(scale.perHost, v) };
  } catch { return scale; }
}

/** The live dispatch for agent `id` (the shared door runs it as the `loop-scale-out.dispatch` node). */
export async function liveScaleDispatch(id: string, stateRoot: string, nowMs = Date.now()): Promise<ScaleDispatchResult> {
  const { lintAgentDir } = await import('./agent-yaml.js');
  const { cardsRoot } = await import('../card.js');
  const dir = join(cardsRoot(), id);
  const compiled = lintAgentDir(dir, { triggersDir: join(dir, '..', '..', 'triggers') }).compiled;
  if (!compiled?.scale) throw new Error(`${id}: agent.yaml has no scale: block — loop-scale-out.dispatch needs one`);
  const agent = { ...compiled, scale: phaseScale(compiled.address, compiled.scale, compiled.policies, stateRoot, nowMs) };
  const { WorkerRegistryStore } = await import('../../nexus/worker-registry/store.js');
  const { nexusRootDir } = await import('../../nexus/paths.js');
  mkdirSync(nexusRootDir(), { recursive: true });
  const registry = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'));
  try {
    const home = join(stateRoot, 'loop-agents', id);
    const estMs = agent.scale.leaseTtlMin * 60_000; // not-policy: unit conversion of agent.yaml lease_ttl_min
    let pregateToolPath: string | undefined;
    try {
      const { seatStateRoot } = require('../bodies/run-lifecycle-shared.js') as typeof import('../bodies/run-lifecycle-shared.js');
      pregateToolPath = join(seatStateRoot(), 'RES', 'tools', 'pregate');
    } catch { /* fallback to pregate on PATH */ }
    const startWall = Date.now();
    mkdirSync(home, { recursive: true });
    const pending = join(home, 'scale-dispatch-pending');
    writeFileSync(pending, new Date(nowMs).toISOString());
    const openHeads = liveOpenPrHeads(stateRoot, nowMs);
    const headGate = (raw: readonly ScaleWorkItem[] | null): readonly ScaleWorkItem[] | null =>
      raw === null ? null : gateOpenPrHeads(raw, openHeads).kept;
    const judgeTick = id === 'judge-butler' ? readJson(join(home, 'last-tick.json')) : null;
    let judgeIncoming: readonly ScaleWorkItem[] | null = null;
    if (judgeTick !== null) {
      try { judgeIncoming = judgeQueueItems(judgeTick, nowMs, estMs); } catch { /* unreadable snapshot cannot authorize evidence runs */ }
    }
    const allowedEvidenceRuns = new Set(judgeIncoming?.filter(item => item.kind === 'e4-run').map(item => item.id));
    const r = await scaleDispatchAndExecute({
      agent, registry, nowMs,
      now: () => nowMs + Math.max(0, Date.now() - startWall),
      // CAPSULE-DOOR-REPO-CWD: review pins the PR head from the land repo, not the daemon's cwd.
      // ELAN-CAPSULE-TASK: the kinds agent.yaml names (scale.elan) run each capsule as a task Elan (kit/loop-scale-out/elan-runner ·
      // startElan through the one assignment door · outcome = the door's own same-head evidence) · other kinds = the plain door
      runner: withReviewSlots(elanCapsuleRunnerFor(agent.scale.elan ?? null, createLiveCapsuleDoorRunner({ ...capsuleRepoContext(), fleetPolicy: liveFleetPolicy() })),
        (require('../../kit/stage-ledger/review-live.js') as typeof import('../../kit/stage-ledger/review-live.js')).liveReviewSlotPort()),
      signSink: createFileCapsuleSignSink({ signerId: agent.address, stateRoot, agentId: id }),
      doorOpts: { ...(pregateToolPath ? { pregateToolPath } : {}) },
      ledgerPath: join(home, 'capsule-receipts.jsonl'),
      reconcile: true,
      cellOwner: (cell) => {
        const board = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
        return board.details(cell)?.owner ?? null;
      },
      keepItem: () => (item: ScaleWorkItem) =>
        // Reconciliation coalesces by shard, so a signable row could otherwise retain an old evidence run for that shard.
        (id !== 'judge-butler' || item.kind !== 'e4-run' || allowedEvidenceRuns.has(item.id))
        && gateOpenPrHeads([item], openHeads).kept.length === 1,
      breakerProbe: () => capsuleBreakerProbe(join(home, 'capsule-receipts.jsonl'), compiled.policies.capsule_success_ratio_min, compiled.policies.scale_park_min, nowMs), // cool-down = the park window
      // SCALE-HEAD-GATE: only PR@head rows whose PR is still open at that head (shared snapshot · 0 GitHub calls)
      incoming: () => headGate((() => {
        try {
          if (id === 'judge-butler') {
            return judgeIncoming;
          }
          if (id === 'review-loop') {
            const rk = require('./review-loop-kind.js') as typeof import('./review-loop-kind.js');
            const rl = require('../../kit/review-loop/index.js') as typeof import('../../kit/review-loop/index.js');
            const deps = rk.liveReviewLoopDeps({ stateRoot } as Parameters<typeof rk.liveReviewLoopDeps>[0]);
            // an unreadable side is «unknown», never «empty» — null keeps the persisted queue as it is (terra r1)
            const rows = deps.landRows();
            const asks = deps.judgeRequests ? deps.judgeRequests() : null; // no judge side = unknown, not empty (terra r2)
            if (rows === null || rows === undefined || asks === null || asks === undefined) return null;
            const land = rl.reviewWaitsFromLedger(rows as Parameters<typeof rl.reviewWaitsFromLedger>[0]);
            return reviewWaitItems(rl.mergeWaits(land, asks), nowMs, estMs);
          }
        } catch { return null; /* unreadable source → nothing new and nothing reconciled this wake */ }
        return null;
      })()),
      hosts: () => {
        try {
          const sl = require('../../kit/stage-slots/live.js') as typeof import('../../kit/stage-slots/live.js');
          const si = require('../../kit/stage-slots/index.js') as typeof import('../../kit/stage-slots/index.js');
          const g = require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js');
          const purpose = sl.liveStageSlotsPolicy().stages.land?.remoteLane?.routePurpose ?? 'tsc';
          const headroom = g.gp('scale_headroom');
          return sl.liveLaneHosts(purpose, nowMs).map((h) => ({ name: h.host, healthy: h.ok, freeSlots: si.hostRoom(h, { slotsPerHost: null, headroom }) }));
        } catch { return []; }
      },
      budgetGate: guardianBudgetGate(() => {
        const sp = require('../../res-graphs/spend.js') as typeof import('../../res-graphs/spend.js');
        const b = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
        const { seatStateRoot } = require('../bodies/run-lifecycle-shared.js') as typeof import('../bodies/run-lifecycle-shared.js');
        const s = sp.monthSpend(b.loadLeasesStrict(b.resRoot(seatStateRoot())), new Date(nowMs), sp.readResBudget());
        if (s.capKrw === null) return 'guardian-budget: unavailable';
        return s.estKrw >= s.capKrw
          ? `guardian-budget: month ${s.month} est ${s.estKrw} KRW ≥ cap ${s.capKrw} KRW (res-budget.yaml)` : null;
      }),
      supplyLanes: () => guardianSupplyLanes(id),
      kindCaps: () => {
        try {
          const sl = require('../../kit/stage-slots/live.js') as typeof import('../../kit/stage-slots/live.js');
          const cap = sl.liveReviewSlots({ now: nowMs, stateRoot })?.cap;
          if (cap === undefined) return {};
          // the review loop's own in-flight reviews hold part of the cap (its state file · kit/review-loop)
          const rl = require('../../kit/review-loop/index.js') as typeof import('../../kit/review-loop/index.js');
          const held = id === 'review-loop' ? 0 : rl.readReviewLoopState(join(stateRoot, 'loop-agents', 'review-loop')).runs?.length ?? 0;
          return { 'security-review': Math.max(0, cap - held) };
        } catch { return {}; }
      },
      postCard: (c) => {
        try {
          const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
          const { appendOnce } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
          const store = m.openMsgStore(m.defaultMsgStorePath());
          const key = `scale-budget:${c.agentId}:${new Date(c.atMs).toISOString().slice(0, 13)}`;
          try {
            appendOnce(store, key, () => ({ from: agent.address, to: agent.supervisor.seat ?? 'OP', kind: 'request', intent: 'decision', refs: [key],
              body: `[${c.agentId} · 스케일아웃] 수호자 예산 거부 — 확장 0 · 대기 ${c.queued}건 유지(유실 0) · ${c.reason} · 결정: 예산 상향 또는 대기 유지` }));
          } finally { store.close(); }
        } catch { /* fail-open: last-scale.json carries cardsOwed */ }
      },
    });
    mkdirSync(home, { recursive: true });
    // PIPELINE-RNR-ONE-STREAM (대표 12-02 17:0x «10시간 아무도 몰랐다» · 200/200 «unknown option '--remote'»): capsule success over the contract
    // window (KPI capsule_success_ratio · agent.yaml from last-scale.json successRatio) ⊕ a fail streak → ONE incident to the run doctor
    // (capsule-failing:<agent> · resolved by the next success) — never the capacity knob (the pipeline board reads it as «failing»).
    const health = capsuleHealthLive(id, stateRoot, join(home, 'capsule-receipts.jsonl'), agent.address);
    writeFileSync(join(home, 'last-scale.json'), JSON.stringify({
      ...r.status,
      ...(health ? { successRatio: health.successRatio, successWindow: health.window, failStreak: health.failStreak, ...(health.staleDropped !== undefined ? { staleDropped: health.staleDropped } : {}) } : {}),
      leased: r.leased,
      hostsRegistered: r.hostsRegistered,
      cards: r.cards,
      executed: r.executed.length,
      signed: r.signed,
      fenced: r.fenced,
      failed: r.failed,
      peakConcurrent: r.peakConcurrent,
      renewals: r.renewals,
    }));
    // ELAN-JUDGE-REVIEW: this run as the Elan's graph organ (agent.yaml elan.contract.graph_organs → organs/capsule-scale.json) — signed
    // capsules = the act · otherwise the decline names the top failure classes of the receipts (kit/elan-resident/declared) · never silence.
    try {
      const dec = require('../../kit/elan-resident/declared.js') as typeof import('../../kit/elan-resident/declared.js');
      const { readCapsuleReceipts } = require('../../kit/loop-scale-out/capsule-executor.js') as typeof import('../../kit/loop-scale-out/capsule-executor.js');
      dec.writeScaleOrganFile(home, dec.scaleOrganRun({ at: new Date(nowMs).toISOString(), executed: r.executed.length, signed: r.signed, failed: r.failed,
        queued: r.status.queued, receipts: readCapsuleReceipts(join(home, 'capsule-receipts.jsonl'), health?.window ?? r.executed.length), causesTop: 3 })); // not-policy: display bound of the decline line
    } catch { /* observation only — last-scale.json already carries the numbers */ }
    unlinkSync(pending);
    return r;
  } finally { registry.close(); }
}

/**
 * SCALE-POISON-PARK breaker (capsule_success_ratio_min was a KPI only — 12-06 judge 0.02 · review 0 over 50 while 12 capsules ran
 * per wake): when the contract window is full, the success ratio is under the agent's min AND the last capsule failed, the wake
 * runs ONE probe capsule instead of the full fan-out (half-open). The first success closes it. The incident to the run doctor
 * (capsuleHealthLive · capsule-failing:<agent>) stays the one row the owner reads. null = closed / no contract / no min.
 */
export function capsuleBreakerProbe(ledgerPath: string, minRatio: number | undefined, coolDownMin?: number, nowMs = Date.now()): number | null {
  if (typeof minRatio !== 'number' || !(minRatio > 0)) return null;
  try {
    const pl = require('../../kit/pipeline/live.js') as typeof import('../../kit/pipeline/live.js');
    const pk = require('../../kit/pipeline/index.js') as typeof import('../../kit/pipeline/index.js');
    const c = pl.loadPipelineContract();
    if (!c) return null;
    const { readCapsuleReceipts } = require('../../kit/loop-scale-out/capsule-executor.js') as typeof import('../../kit/loop-scale-out/capsule-executor.js');
    // the ledger tail (not just `successWindow` rows): infra rows are skipped by capsuleHealth, so a window-sized read behind a
    // run of infra rows would never fill the counted window (Terra #43807 r2).
    const rows = readCapsuleReceipts(ledgerPath) as unknown as ReadonlyArray<{ finishedAt?: unknown; doorOutcome?: { ok?: unknown; summary?: unknown; outcomeClass?: unknown } | null }>;
    const h = pk.capsuleHealth(rows, c.capsule.successWindow);
    const lastCounted = [...rows].reverse().find(r => r.doorOutcome?.outcomeClass !== 'infra');
    const lastAtMs = typeof lastCounted?.finishedAt === 'string' ? Date.parse(lastCounted.finishedAt) : NaN;
    return breakerProbeFor(h, c.capsule.successWindow, minRatio, coolDownMin === undefined ? undefined : { lastAtMs: Number.isFinite(lastAtMs) ? lastAtMs : null, nowMs, coolDownMin });
  } catch { return null; }
}

/**
 * Pure: open (probe 1) when the window is full, ratio < min and the latest capsule failed.
 * REVIEW-LOOP-SCALE-ORGANS-BUDGET: the window only moves when capsules run, so a window of old failures kept the breaker open
 * forever (12-06 18:36Z failStreak 20 · nothing since). After `coolDownMin` with no counted capsule the old window is no longer
 * evidence about today's door — the breaker closes and the planner fans out again; the next failures re-open it.
 */
export function breakerProbeFor(h: { successRatio: number | null; window: number; failStreak: number }, window: number, minRatio: number,
  cool?: { readonly lastAtMs: number | null; readonly nowMs: number; readonly coolDownMin: number }): number | null {
  if (h.successRatio === null || h.window < window) return null;
  if (!(h.successRatio < minRatio && h.failStreak > 0)) return null;
  if (cool && cool.lastAtMs !== null && cool.coolDownMin > 0 && cool.nowMs - cool.lastAtMs >= cool.coolDownMin * 60_000) return null; // not-policy: unit conversion
  return 1;
}

/**
 * SCALE-HEAD-GATE: a PR work item runs only while its PR is open at the same head (the shared open-PR snapshot — 0 GitHub calls).
 * Closed / merged → dropped · head moved → dropped (the source's next row carries the new head) · no PR (cell-level row) or a PR
 * the snapshot skipped (head unknown) → kept. `heads` null (no fresh snapshot) → everything kept (fail-open: never judge blind).
 */
export function gateOpenPrHeads(items: readonly ScaleWorkItem[], heads: ReadonlyMap<number, string | null> | null): { kept: ScaleWorkItem[]; closed: number; staleHead: number } {
  if (!heads) return { kept: [...items], closed: 0, staleHead: 0 };
  let closed = 0; let staleHead = 0;
  const kept = items.filter((it) => {
    if (typeof it.pr !== 'number' || it.pr <= 0) return true;
    if (!heads.has(it.pr)) { closed += 1; return false; }
    const cur = heads.get(it.pr);
    if (cur && it.head && !cur.toLowerCase().startsWith(it.head.slice(0, 12).toLowerCase())) { staleHead += 1; return false; }
    return true;
  });
  return { kept, closed, staleHead };
}

/** The live open-PR heads for the land repo (snapshot file only · stale_max_sec from gh-governor.yaml) · null = unknown. */
export function liveOpenPrHeads(stateRoot: string, nowMs: number): Map<number, string | null> | null {
  try {
    const g = require('../../kit/gh-governor/index.js') as typeof import('../../kit/gh-governor/index.js');
    const snap = require('../../kit/gh-governor/open-pr-snapshot.js') as typeof import('../../kit/gh-governor/open-pr-snapshot.js');
    const pol = g.liveGhGovernorPolicy();
    if (!pol) return null;
    const slug = capsuleRepoContext().env?.GH_REPO ?? null;
    return snap.peekOpenPrHeads(stateRoot, { slug }, nowMs, pol.snapshot.staleMaxSec * 1000);
  } catch { return null; }
}

/** The repo a capsule door runs in (cwd ⊕ GH_REPO) — the land repo the in-tick review uses · {} = unresolved (fail-open: as before). */
export function capsuleRepoContext(): { cwd?: string; env?: Record<string, string> } {
  try {
    const { resolveLandRepo } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
    const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
    const repo = resolveLandRepo({ defaultRoot: HQ_REPO_DIR });
    return { ...(repo.root ? { cwd: repo.root } : {}), ...(repo.slug ? { env: { GH_REPO: repo.slug } } : {}) };
  } catch { return {}; }
}

/** PIPELINE-RNR-ONE-STREAM: the receipts' health ⊕ the run doctor's incident on a fail streak (opened once · resolved on a success) ·
 *  null = no contract / unreadable (fail-open: last-scale.json goes without it). */
export function capsuleHealthLive(id: string, stateRoot: string, ledgerPath: string, address: string, now = new Date()): import('../../kit/pipeline/index.js').CapsuleHealth | null {
  try {
    const pl = require('../../kit/pipeline/live.js') as typeof import('../../kit/pipeline/live.js');
    const pk = require('../../kit/pipeline/index.js') as typeof import('../../kit/pipeline/index.js');
    const c = pl.loadPipelineContract();
    if (!c) return null;
    const { readCapsuleReceipts } = require('../../kit/loop-scale-out/capsule-executor.js') as typeof import('../../kit/loop-scale-out/capsule-executor.js');
    // review #46356 r1·r2: read the whole ledger — infra rows and (with the freshness window) old rows are dropped inside capsuleHealth,
    // so a window-sized tail behind a burst of infra refusals would hide a fresh success
    const h = pk.capsuleHealth(readCapsuleReceipts(ledgerPath, Number.POSITIVE_INFINITY) as unknown as Parameters<typeof pk.capsuleHealth>[0], c.capsule.successWindow, // the reader parses the whole ledger anyway — no tail cut before the infra · freshness filters
      c.capsule.successMaxAgeMin === undefined ? undefined : { nowMs: now.getTime(), maxAgeMin: c.capsule.successMaxAgeMin });
    try {
      const k = require('../../kit/incident/index.js') as typeof import('../../kit/incident/index.js');
      const live = require('../../kit/incident/live.js') as typeof import('../../kit/incident/live.js');
      const io = live.liveIncidentIo(stateRoot, live.msgStoreMail(address));
      const key = `capsule-failing:${id}`;
      const step = pk.capsuleIncidentStep(h, c.capsule.failStreakIncident);
      if (io && step === 'raise') k.raise(io, { key, owner: c.capsule.incidentOwner, by: address, severity: 'P1', refs: [`loop:${id}`],
        detail: `[${id} · 캡슐 연속 실패 ${h.failStreak}] 성공률 ${h.successRatio ?? '?'}(최근 ${h.window}) · 마지막: ${h.lastError ?? '?'} — 용량 문제 아님(단계판 failing · 상한 고정) · 문·도구·argv 진단` }, now);
      else if (io && step === 'resolve') k.resolve(io, key, { by: address, why: `캡슐 성공 — 성공률 ${h.successRatio ?? '?'}` }, now);
    } catch { /* incident kit unreadable — last-scale.json still carries the ratio */ }
    return h;
  } catch { return null; }
}

export { scaleLine } from './scale-status-line.js';

/** ELAN-CAPSULE-TASK: wrap the door runner for the kinds `scale.elan` names (null = the plain door). Evidence dirs = RES pregate
 *  receipts (seat state) ⊕ the instance's review results — the same files the plain door's consumers read. */
export function elanCapsuleRunnerFor(spec: { readonly template: string; readonly kinds: readonly string[] } | null,
  inner: import('../../kit/loop-scale-out/capsule-executor.js').CapsuleDoorRunner): import('../../kit/loop-scale-out/capsule-executor.js').CapsuleDoorRunner {
  if (!spec) return inner;
  try {
    const er = require('../../kit/loop-scale-out/elan-runner.js') as typeof import('../../kit/loop-scale-out/elan-runner.js');
    const { seatStateRoot } = require('../bodies/run-lifecycle-shared.js') as typeof import('../bodies/run-lifecycle-shared.js');
    const { defaultReviewResultsDir } = require('../../steward/space/sources.js') as typeof import('../../steward/space/sources.js');
    const cwd = capsuleRepoContext().cwd;
    return er.elanCapsuleRunner(inner, spec, er.liveElanCapsulePorts({ ...(cwd ? { cwd } : {}), seatStateRoot: seatStateRoot(), reviewResultsDir: defaultReviewResultsDir() }));
  } catch (e) {
    // fail-open with a reason (Terra #43005 r2): the plain door runs every lease and each receipt says why the Elan layer is off
    const why = (e instanceof Error ? e.message : String(e)).slice(0, 120);
    try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loop', 'scale-elan-runner-unavailable', { template: spec.template, why }); } catch { /* logging never blocks */ }
    return { async run(ctx) { const o = await inner.run(ctx); return { ...o, summary: `elan layer unavailable (${why}) → plain door · ${o.summary}`.slice(0, 300) }; } };
  }
}
