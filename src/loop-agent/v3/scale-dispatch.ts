// JUDGE-SCALE-OUT-WIRE (0.4.3 P0 · 대표 12-01 17:3x «판정 일이 많아졌을 때 원격 포함 어떤 식으로 동작하는지» · 17:4x «리뷰 루프도
// 스케일 · 수호자와 연계» · «리뷰·구현 LLM 은 수호자가 일괄 공급») — the `loop-scale-out.dispatch` node of ANY loop agent whose
// agent.yaml declares `scale:` (judge-butler · review-loop · tc-super-agent).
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
import { statSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { requestScene } from '../../kit/jud-loop-e4/scene-missing.js';
import type { ScaleWorkItem } from '../../kit/loop-scale-out/index.js';
import {
  createFileCapsuleSignSink,
  createLiveCapsuleDoorRunner,
  liveFleetPolicy,
} from '../../kit/loop-scale-out/capsule-executor.js';
import type { AgentScalePolicy } from './agent-yaml.js';
import { guardianBudgetGate, scaleDispatchAndExecute, type ScaleDispatchExecuteResult } from './scale-dispatch-core.js';
import { capsuleRepoContext, elanCapsuleRunnerFor, withReviewSlots } from './scale-dispatch-capsules.js';
import { capsuleBreakerProbe, capsuleHealthLive } from './scale-dispatch-health.js';
import { gateOpenPrHeads, guardianSupplyLanes, judgeQueueItems, liveOpenPrHeads, reviewWaitItems } from './scale-dispatch-work.js';

export {
  guardianBudgetGate,
  scaleDispatchAndExecute,
  scaleDispatchOnce,
  type ScaleDispatchDeps,
  type ScaleDispatchExecuteDeps,
  type ScaleDispatchExecuteResult,
  type ScaleDispatchResult,
} from './scale-dispatch-core.js';
export { capsuleRepoContext, elanCapsuleRunnerFor, withReviewSlots } from './scale-dispatch-capsules.js';
export { breakerProbeFor, capsuleBreakerProbe, capsuleHealthLive } from './scale-dispatch-health.js';
export { gateOpenPrHeads, guardianSupplyLanes, judgeQueueItems, liveOpenPrHeads, reviewWaitItems } from './scale-dispatch-work.js';
export { scaleLine } from './scale-status-line.js';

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

// External boundaries only. The board reader, reconciliation, leasing and receipts stay on the live path.
export type ScaleDispatchPorts = Pick<import('./scale-dispatch-core.js').ScaleDispatchExecuteDeps,
  'hosts' | 'budgetGate' | 'runner' | 'postCard'> & { readonly registryDir: string }
  & Partial<Pick<import('./scale-dispatch-core.js').ScaleDispatchExecuteDeps, 'breakerProbe' | 'supplyLanes' | 'afterLeaseSave'>>;
/** The two files a dispatch leaves for the readiness node: the mark of an open dispatch, and the status it ended with. A dispatch that
 *  dies before its end leaves the mark, so the next tick takes its work up. */
export function openScaleDispatch(home: string, nowMs: number): (status: Readonly<Record<string, unknown>>) => void {
  mkdirSync(home, { recursive: true });
  const pending = join(home, 'scale-dispatch-pending');
  writeFileSync(pending, new Date(nowMs).toISOString());
  return (status) => {
    writeFileSync(join(home, 'last-scale.json'), JSON.stringify(status));
    unlinkSync(pending);
  };
}

/** The live dispatch for agent `id` (the shared door runs it as the `loop-scale-out.dispatch` node). */
export async function liveScaleDispatch(id: string, stateRoot: string, nowMs = Date.now(), pickAt?: string, ports?: ScaleDispatchPorts): Promise<ScaleDispatchExecuteResult> {
  const { lintAgentDir } = await import('./agent-yaml.js');
  const { cardsRoot } = await import('../card.js');
  const dir = join(cardsRoot(), id);
  const compiled = lintAgentDir(dir, { triggersDir: join(dir, '..', '..', 'triggers') }).compiled;
  if (!compiled?.scale) throw new Error(`${id}: agent.yaml has no scale: block — loop-scale-out.dispatch needs one`);
  const agent = { ...compiled, scale: phaseScale(compiled.address, compiled.scale, compiled.policies, stateRoot, nowMs) };
  const { WorkerRegistryStore } = await import('../../nexus/worker-registry/store.js');
  const { nexusRootDir } = await import('../../nexus/paths.js');
  const registryDir = ports?.registryDir ?? nexusRootDir();
  mkdirSync(registryDir, { recursive: true });
  const registry = new WorkerRegistryStore(join(registryDir, 'worker-registry.sqlite'));
  try {
    const home = join(stateRoot, 'loop-agents', id);
    const estMs = agent.scale.leaseTtlMin * 60_000; // not-policy: unit conversion of agent.yaml lease_ttl_min
    let pregateToolPath: string | undefined;
    try {
      const { seatStateRoot } = require('../bodies/run-lifecycle-shared.js') as typeof import('../bodies/run-lifecycle-shared.js');
      pregateToolPath = join(seatStateRoot(), 'RES', 'tools', 'pregate');
    } catch { /* fallback to pregate on PATH */ }
    const startWall = Date.now();
    const endDispatch = openScaleDispatch(home, nowMs);
    const openHeads = liveOpenPrHeads(stateRoot, nowMs);
    const headGate = (raw: readonly ScaleWorkItem[] | null): readonly ScaleWorkItem[] | null =>
      raw === null ? null : gateOpenPrHeads(raw, openHeads).kept;
    const judgeTick = id === 'judge-butler' ? readJson(join(home, 'last-tick.json')) : null;
    const tree = resolve(import.meta.dir, '../../..');
    let judgeIncoming: readonly ScaleWorkItem[] | null = null;
    if (judgeTick !== null) {
      try {
        const { evidenceHeadSha } = await import('../../cli/release-checklist-read-cli.js');
        judgeIncoming = judgeQueueItems(judgeTick, nowMs, estMs, evidenceHeadSha(tree));
      } catch { /* unreadable snapshot cannot authorize evidence runs */ }
    }
    const allowedEvidenceRuns = new Set(judgeIncoming?.filter(item => item.kind === 'e4-run').map(item => item.id));
    let judgeHosts: string[] | undefined;
    // The organ sources module has top-level await; load it asynchronously before the synchronous queue snapshot.
    const organSources = id === 'tc-super-agent' ? await import('../../kit/elan-organ/sources.js').catch(() => null) : null;
    const r = await scaleDispatchAndExecute({
      agent, registry, nowMs, ...(pickAt ? { pickAt } : {}),
      ...(ports?.afterLeaseSave ? { afterLeaseSave: ports.afterLeaseSave } : {}),
      scenes: {
        present: path => statSync(join(tree, path), { throwIfNoEntry: false })?.isFile() ?? false,
        supply: row => {
          const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
          const store = m.openMsgStore(m.defaultMsgStorePath());
          try { requestScene(store, agent.address, row); } finally { store.close(); }
        },
      },
      now: () => nowMs + Math.max(0, Date.now() - startWall),
      // CAPSULE-DOOR-REPO-CWD: review pins the PR head from the land repo, not the daemon's cwd.
      // ELAN-CAPSULE-TASK: the kinds agent.yaml names (scale.elan) run each capsule as a task Elan (kit/loop-scale-out/elan-runner ·
      // startElan through the one assignment door · outcome = the door's own same-head evidence) · other kinds = the plain door
      runner: ports?.runner ?? withReviewSlots(elanCapsuleRunnerFor(agent.scale.elan ?? null, createLiveCapsuleDoorRunner({ ...capsuleRepoContext(), fleetPolicy: liveFleetPolicy() })),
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
      breakerProbe: ports?.breakerProbe ?? (() => capsuleBreakerProbe(join(home, 'capsule-receipts.jsonl'), compiled.policies.capsule_success_ratio_min, compiled.policies.scale_park_min, nowMs)), // cool-down = the park window
      // SCALE-HEAD-GATE: only PR@head rows whose PR is still open at that head (shared snapshot · 0 GitHub calls)
      incoming: () => headGate((() => {
        try {
          if (id === 'judge-butler') {
            return judgeIncoming;
          }
          if (id === 'tc-super-agent') {
            if (!organSources) return null;
            const rows = organSources.seatCellRows(stateRoot, agent.address, new Date(nowMs));
            if (typeof rows === 'string') return null;
            // The hand door takes cell@version. Landed cells await a judge receipt, not another hand.
            return rows.filter(row => row.landed === undefined).map(row => {
              const split = row.id.lastIndexOf('@');
              return { id: row.id, kind: 'generic' as const, cell: row.id.slice(0, split), head: row.id.slice(split + 1),
                enqueuedAtMs: Date.parse(row.since), estDurationMs: estMs, estCostUsd: 0 };
            });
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
      hosts: ports?.hosts ?? (() => {
        try {
          const sl = require('../../kit/stage-slots/live.js') as typeof import('../../kit/stage-slots/live.js');
          if (id === 'judge-butler') {
            const { liveJudgeFleet } = require('../../kit/gate-desk/judge-fleet.js') as typeof import('../../kit/gate-desk/judge-fleet.js');
            const { bodies } = liveJudgeFleet(stateRoot, nowMs);
            judgeHosts = bodies.map(h => h.host);
            return bodies.map(h => ({ name: h.host, healthy: true, freeSlots: Math.min(h.free, h.slotCap ?? h.free) }));
          }
          const si = require('../../kit/stage-slots/index.js') as typeof import('../../kit/stage-slots/index.js');
          const g = require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js');
          const purpose = sl.liveStageSlotsPolicy().stages.land?.remoteLane?.routePurpose ?? 'tsc';
          const headroom = g.gp('scale_headroom');
          return sl.liveLaneHosts(purpose, nowMs).map((h) => ({ name: h.host, healthy: h.ok, freeSlots: si.hostRoom(h, { slotsPerHost: null, headroom }) }));
        } catch { return []; }
      }),
      budgetGate: ports?.budgetGate ?? guardianBudgetGate(() => {
        const sp = require('../../res-graphs/spend.js') as typeof import('../../res-graphs/spend.js');
        const b = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
        const { seatStateRoot } = require('../bodies/run-lifecycle-shared.js') as typeof import('../bodies/run-lifecycle-shared.js');
        const s = sp.monthSpend(b.loadLeasesStrict(b.resRoot(seatStateRoot())), new Date(nowMs), sp.readResBudget());
        if (s.capKrw === null) return 'guardian-budget: unavailable';
        return s.estKrw >= s.capKrw
          ? `guardian-budget: month ${s.month} est ${s.estKrw} KRW ≥ cap ${s.capKrw} KRW (res-budget.yaml)` : null;
      }),
      supplyLanes: ports?.supplyLanes ?? (() => guardianSupplyLanes(id)),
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
      postCard: ports?.postCard ?? ((c) => {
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
      }),
    });
    mkdirSync(home, { recursive: true });
    // PIPELINE-RNR-ONE-STREAM (대표 12-02 17:0x «10시간 아무도 몰랐다» · 200/200 «unknown option '--remote'»): capsule success over the contract
    // window (KPI capsule_success_ratio · agent.yaml from last-scale.json successRatio) ⊕ a fail streak → ONE incident to the run doctor
    // (capsule-failing:<agent> · resolved by the next success) — never the capacity knob (the pipeline board reads it as «failing»).
    const health = capsuleHealthLive(id, stateRoot, join(home, 'capsule-receipts.jsonl'), agent.address);
    endDispatch({
      ...r.status,
      ...(health ? { successRatio: health.successRatio, successWindow: health.window, failStreak: health.failStreak, ...(health.staleDropped !== undefined ? { staleDropped: health.staleDropped } : {}) } : {}),
      leased: r.leased,
      reassignments: r.reassignments,
      hostsRegistered: judgeHosts?.filter(name => registry.getHost(name)) ?? r.hostsRegistered,
      cards: r.cards,
      executed: r.executed.length,
      signed: r.signed,
      fenced: r.fenced,
      failed: r.failed,
      peakConcurrent: r.peakConcurrent,
      renewals: r.renewals,
    });
    // ELAN-JUDGE-REVIEW: this run as the Elan's graph organ (agent.yaml elan.contract.graph_organs → organs/capsule-scale.json) — signed
    // capsules = the act · otherwise the decline names the top failure classes of the receipts (kit/elan-resident/declared) · never silence.
    try {
      const dec = require('../../kit/elan-resident/declared.js') as typeof import('../../kit/elan-resident/declared.js');
      const { readCapsuleReceipts } = require('../../kit/loop-scale-out/capsule-executor.js') as typeof import('../../kit/loop-scale-out/capsule-executor.js');
      dec.writeScaleOrganFile(home, dec.scaleOrganRun({ at: new Date(nowMs).toISOString(), executed: r.executed.length, signed: r.signed, failed: r.failed,
        queued: r.status.queued, receipts: readCapsuleReceipts(join(home, 'capsule-receipts.jsonl'), health?.window ?? r.executed.length), causesTop: 3 })); // not-policy: display bound of the decline line
    } catch { /* observation only — last-scale.json already carries the numbers */ }
    return r;
  } finally { registry.close(); }
}
