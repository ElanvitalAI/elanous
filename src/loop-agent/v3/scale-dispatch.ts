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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  type CapsuleDoorBuilderOpts,
  type CapsuleDoorRunner,
  type CapsuleReceipt,
  type CapsuleSignSink,
} from '../../kit/loop-scale-out/capsule-executor.js';
import type { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import type { CompiledAgent } from './agent-yaml.js';
import { createAgentScaleOutExecutor, runScaleOutDispatchTick } from './scale-out-kind.js';

export interface ScaleDispatchDeps {
  readonly agent: CompiledAgent;
  readonly registry: WorkerRegistryStore;
  readonly nowMs: number;
  /** waiting work now (the queue snapshot of the agent's own body) — items already queued / leased / committed coalesce */
  incoming(): readonly ScaleWorkItem[];
  /** the guardian's live host facts (freeSlots = live free count · our capsules already in it) */
  hosts(): readonly ScaleHostCapacity[];
  readonly budgetGate: GuardianBudgetGate;
  /** the guardian's LLM supply plan · null = no lane bound */
  supplyLanes(): readonly ScaleSupplyLane[] | null;
  /** per-kind concurrent caps (security-review ← review slot cap − the review loop's in-flight reviews) */
  kindCaps(): Partial<Record<ScaleWorkKind, number>>;
  postCard(card: ScaleL0Card): void;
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
  const leased = runScaleOutDispatchTick(ex, { incoming: d.incoming(), hosts, budgetGate: d.budgetGate, nowMs: d.nowMs }).length;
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
  const leasedCapsules = runScaleOutDispatchTick(ex, { incoming: d.incoming(), hosts, budgetGate: d.budgetGate, nowMs: clock() });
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
const REASON_KIND: Readonly<Record<string, ScaleWorkKind>> = { sign: 'judge-candidate', missing: 'e4-run', security: 'security-review' };

/** judge-butler: the queue rows its last tick wrote (last-tick.json `queue` · a failed tick leaves the previous rows = still waiting). */
/** estMs = the work estimate when the body gives none: one lease_ttl_min (the unit a live capsule renews in · the executor learns real ÷ estimate). */
export function judgeQueueItems(lastTick: unknown, nowMs: number, estMs: number): ScaleWorkItem[] {
  const rows = (lastTick as { queue?: ReadonlyArray<{ cell?: string; reason?: string; since?: string }> } | null)?.queue ?? [];
  return rows.flatMap((r) => {
    const kind = r.reason ? REASON_KIND[r.reason] : undefined;
    if (!r.cell || !kind) return [];
    const at = r.since ? Date.parse(r.since) : NaN;
    const enq = Number.isFinite(at) ? at : nowMs;
    // the queue row carries no PR head — the row's own entry time stands in for it (a cell that leaves and re-enters the queue is a
    // new shard · the same stay is one shard, so cell+head fencing still gives one sign per stay)
    return [{ id: `${r.cell}:${kind}`, kind, cell: r.cell, head: enq.toString(16).padStart(12, '0'), enqueuedAtMs: enq, estDurationMs: estMs, estCostUsd: 0 }];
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

/** The live dispatch for agent `id` (the shared door runs it as the `loop-scale-out.dispatch` node). */
export async function liveScaleDispatch(id: string, stateRoot: string, nowMs = Date.now()): Promise<ScaleDispatchResult> {
  const { lintAgentDir } = await import('./agent-yaml.js');
  const { cardsRoot } = await import('../card.js');
  const dir = join(cardsRoot(), id);
  const agent = lintAgentDir(dir, { triggersDir: join(dir, '..', '..', 'triggers') }).compiled;
  if (!agent?.scale) throw new Error(`${id}: agent.yaml has no scale: block — loop-scale-out.dispatch needs one`);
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
    const r = await scaleDispatchAndExecute({
      agent, registry, nowMs,
      now: () => nowMs + Math.max(0, Date.now() - startWall),
      runner: createLiveCapsuleDoorRunner(),
      signSink: createFileCapsuleSignSink({ signerId: agent.address, stateRoot, agentId: id }),
      doorOpts: { ...(pregateToolPath ? { pregateToolPath } : {}) },
      ledgerPath: join(home, 'capsule-receipts.jsonl'),
      incoming: () => {
        try {
          if (id === 'judge-butler') return judgeQueueItems(readJson(join(stateRoot, 'loop-agents', 'judge-butler', 'last-tick.json')), nowMs, estMs);
          if (id === 'review-loop') {
            const rk = require('./review-loop-kind.js') as typeof import('./review-loop-kind.js');
            const rl = require('../../kit/review-loop/index.js') as typeof import('../../kit/review-loop/index.js');
            const deps = rk.liveReviewLoopDeps({ stateRoot } as Parameters<typeof rk.liveReviewLoopDeps>[0]);
            const land = rl.reviewWaitsFromLedger((deps.landRows() ?? []) as Parameters<typeof rl.reviewWaitsFromLedger>[0]);
            return reviewWaitItems(rl.mergeWaits(land, deps.judgeRequests?.() ?? []), nowMs, estMs);
          }
        } catch { /* unreadable source → nothing new this wake */ }
        return [];
      },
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
      budgetGate: (() => {
        let over: string | null = null;
        try {
          const sp = require('../../res-graphs/spend.js') as typeof import('../../res-graphs/spend.js');
          const b = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
          const { seatStateRoot } = require('../bodies/run-lifecycle-shared.js') as typeof import('../bodies/run-lifecycle-shared.js');
          const s = sp.monthSpend(b.loadLeases(b.resRoot(seatStateRoot())), new Date(nowMs), sp.readResBudget());
          if (s.capKrw !== null && s.estKrw >= s.capKrw) over = `guardian-budget: month ${s.month} est ${s.estKrw} KRW ≥ cap ${s.capKrw} KRW (res-budget.yaml)`;
        } catch { /* spend unreadable → not a refusal (the guardian's own door reports it) */ }
        return { authorize: () => (over ? { ok: false as const, reason: over } : { ok: true as const }) };
      })(),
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
    writeFileSync(join(home, 'last-scale.json'), JSON.stringify({
      ...r.status,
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
    return r;
  } finally { registry.close(); }
}

/** loop dump line: «scale capsules 3/8 · hosts a:2 b:1 · queue 5 · oldest 4.2m / 10m». */
export function scaleLine(s: Pick<ScaleOutStatus, 'capsules' | 'maxParallel' | 'byHost' | 'queued' | 'oldestQueueAgeMin' | 'targetMin' | 'cardsOwed'> | null): string | null {
  if (!s) return null;
  const hosts = Object.entries(s.byHost).map(([h, n]) => `${h}:${n}`).join(' ') || '—';
  return `scale capsules ${s.capsules}/${s.maxParallel} · hosts ${hosts} · queue ${s.queued} · oldest ${s.oldestQueueAgeMin}m / ${s.targetMin}m${s.cardsOwed ? ` · cards ${s.cardsOwed}` : ''}`;
}
