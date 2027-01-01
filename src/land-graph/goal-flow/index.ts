// GOAL-TO-MAIN — the handlers of graphs/fleet/goal-to-main.yaml. Observe = one ledger row per answer (goal-to-main.jsonl: node, head,
// code, seconds). Judge = a door's own result for the head as it is now, and the refusal code it starts with. Repair = ARG appends one
// node per refusal within the PR's count; past it a person gets the last refusal and what was tried.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../../kit/ops-values/reader.js';
import type { GraphEdgeSpec, GraphNodeSpec } from '../../self-implement/graph-yaml.js';
import type { GraphSubscriptionDispatch } from '../../graph-runner/graph-subscriptions.js';
import type { InProcessHandler, InProcessHandlerResult } from '../../graph-runner/in-process-registry.js';
import { FLEET_EVENT_TOPIC_PREFIX, FLEET_EVENT_TYPES, completedFleetEventIds, fleetEventKey, isGoalHumanStopped, validateFleetEvent, type FleetEventPolicy, type FleetEventType, type FleetGraphEvent } from './fleet-events.js';
import { runBodyWrap, type WrapPorts, type WrapRow } from '../../worker/body-wrap.js';
import type { GoalContract } from '../../kit/goal-contract/index.js';
import { compareContracts, DEFAULT_REPLAN_LIMITS, type ContractComparison, type ReplanPolicyLimits } from '../../kit/goal-contract/replan.js';

export type FlowAct = 'repair' | 'merge' | 'seats' | 'wait' | 'person';
export interface FlowPolicy {
  readonly pollMs: number; readonly wallMs: Readonly<Record<'implement' | 'gate' | 'repair' | 'land' | 'confirm', number>>;
  readonly maxRepairs: number; readonly proofOnlyRefusalsMax?: number; readonly codes: Readonly<Record<string, FlowAct>>; readonly ladder: readonly string[];
  readonly fleetEvents: FleetEventPolicy;
  /** gate → after how many «not measured» answers on one head it passes */ readonly unmeasuredTries: Readonly<Record<string, number>>;
  readonly greenMaxAgeMs?: number;
  readonly replan?: ReplanPolicyLimits;
}
export type ReplanDraftResult =
  | { readonly kind: 'keep' }
  | { readonly kind: 'split'; readonly why: string }
  | { readonly kind: 'person'; readonly why: string }
  | { readonly kind: 'changed'; readonly before: GoalContract; readonly after: GoalContract; readonly readRev: number; readonly why: string; readonly draftBrain?: string };
export type SecondLookResult =
  | { readonly ok: true; readonly brain: string; readonly why?: string }
  | { readonly ok: false; readonly noAnswer?: boolean; readonly brain?: string; readonly why: string };
export type ContractWriteResult =
  | { readonly ok: true; readonly rev: number }
  | { readonly ok: false; readonly stale?: boolean; readonly currentRev?: number; readonly why: string };
export interface FlowWork { readonly pr: number; readonly head: string }
/** A door's answer. `code` is one of the policy's codes; `why` is the door's own words (failing names, the limit, the review). */
export type FlowAnswer = { readonly ok: true; readonly evidence: string; readonly landed?: boolean; /** a person's act that made this answer (RUN-WITHOUT-A-HAND) */ readonly hand?: string } | { readonly ok: false; readonly code: string; readonly why: string };
export type FlowGate = 'merge-state' | 'checks' | 'types' | 'review';
export interface FlowRow { readonly at: string; readonly pr?: number; readonly head?: string; readonly node: string; readonly outcome: string; readonly code?: string; readonly why?: string; readonly hand?: string; readonly step?: string; readonly via?: 'same-session' | 'new-body'; readonly goal?: string; readonly eventAt?: string; readonly eventId?: string; readonly worker?: string; readonly batch?: string; readonly requestGoal?: string; readonly sec: number; readonly resource?: CleanupResource; readonly paths?: readonly string[]; readonly count?: number; readonly gateInputs?: string; readonly graphVersion?: string; readonly rev?: number; readonly brain?: string; readonly changed?: string }
export interface FlowPorts {
  readonly goalId?: string;
  /** Optional body-wrap ports: when present, `implement` walks `graphs/goal-flow/body-wrap.yaml` before any gate. */
  readonly wrap?: WrapPorts;
  /** The goal's PR; `already` = the fleet verified it in main; a code = no PR will come; `waiting` = nobody has launched it, and why; undefined = its body still works. */
  implemented(): Promise<number | { readonly code: string; readonly why: string; readonly already?: true; readonly waiting?: true } | undefined>;
  headOf(pr: number): Promise<string>;
  gate(name: FlowGate, work: FlowWork): Promise<FlowAnswer>;
  /** Complete, stable identity of every input to this door, or undefined when it cannot be established. */
  gateInputs?(name: FlowGate, work: FlowWork): Promise<string | undefined>;
  /** Optional same-session repair (#50473): returns `{ ok: true, via: 'same-session', id? }` or `{ ok: false, refused }`. */
  repairSameSession?(work: FlowWork, refusal: { code: string; why: string; step: string }): Promise<{ readonly ok: true; readonly via: 'same-session'; readonly id?: string } | { readonly ok: false; readonly refused: string }>;
  /** Start one repair: null = started, a word = not now (asked again). The new head shows that it delivered. */
  repair(work: FlowWork, refusal: { code: string; why: string; act: 'repair' | 'merge'; step: string }): Promise<string | null>;
  /** What the repair of this PR waits for while no body has begun it (the fleet's own words) · null = a body has it, or nothing says otherwise. */
  repairBegan?(work: FlowWork): Promise<{ readonly code: string; readonly why: string } | null>;
  /** A proof-only body answer can change the PR text without changing the head; gates still run again. */
  repairResolved?(work: FlowWork): Promise<boolean>;
  seats(limit: string): Promise<void>;
  /** has the train or a person landed this head? */
  landed(work: FlowWork): Promise<FlowAnswer>;
  confirm(work: FlowWork): Promise<FlowAnswer>;
  fleetEvents?(): Promise<readonly FleetGraphEvent[]>;
  pickBody?(ev: FleetGraphEvent): Promise<void>;
  oldBodyStopped?(ev: FleetGraphEvent): Promise<boolean>;
  keepBody?(ev: FleetGraphEvent): Promise<void>;
  harvestCleanup?(ev: FleetGraphEvent): Promise<boolean | { readonly ok: boolean; readonly why?: string } | void>;
  /** Read-only reason to keep resources; used when `cleanup` is not provided. */
  cleanupCause?(work: FlowWork): { code: string; why: string };
  proofOnlyOwner?(why: string): string | null;
  proofOnlyLimit?: number;
  /** Clean up one resource owned by this goal, or explain why it was safely retained. */
  cleanup?(work: FlowWork, resource: CleanupResource): Promise<CleanupReceipt> | CleanupReceipt;
  /** Verify all required contract proofs (sim scenes and test files) on the PR's current head. */
  proofs?(work: FlowWork): Promise<FlowAnswer>;
  /** Draft a contract revision after a refusal, or keep/split/escalate to a person. */
  replanDraft?(work: FlowWork, refusal: { code: string; why: string }): Promise<ReplanDraftResult>;
  /** Independent second-brain check: did the draft weaken verification or change purpose? */
  secondLook?(draft: { work: FlowWork; before: GoalContract; after: GoalContract; comparison: ContractComparison; why: string; draftBrain?: string }): Promise<SecondLookResult>;
  /** Write the approved contract revision through the contract door with optimistic revision check. */
  writeContract?(ask: { work: FlowWork; after: GoalContract; expectedRev: number; reason: string; by: string }): Promise<ContractWriteResult>;
  rows(): readonly FlowRow[];
  record(row: FlowRow): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}
/** Resource kinds tracked by post-landing cleanup. */
export type CleanupResource = 'folder' | 'seat' | 'key' | 'lease' | 'branch';
export type CleanupOutcome = 'cleaned' | 'retained';
export interface CleanupReceipt {
  readonly outcome: CleanupOutcome;
  readonly code?: string;
  readonly why: string;
  readonly paths?: readonly string[];
  readonly count?: number;
}
const CLEANUP_RESOURCES: readonly CleanupResource[] = ['folder', 'seat', 'key', 'lease', 'branch'];

const REFUSED = 'goal.refused';
const ACTS: readonly FlowAct[] = ['repair', 'merge', 'seats', 'wait', 'person'];

export function loadFlowPolicy(stateRoot?: string): FlowPolicy {
  const p = parse(readFileSync(join(policiesDir(), 'goal-to-main.yaml'), 'utf8'));
  const land = parse(readFileSync(join(policiesDir(), 'land-train.yaml'), 'utf8'));
  const { opsNumber } = require('../../kit/ops-values/reader.js') as typeof import('../../kit/ops-values/reader.js');
  const proofOnlyRefusalsMax = opsNumber('fleet-conductor.yaml#proof_only_refusals_max', stateRoot);
  const positive = (v: unknown, name: string) => { if (typeof v !== 'number' || !(v > 0)) throw new Error(`Invalid goal-to-main ${name}`); return v; };
  if (!Array.isArray(p.ladder) || !p.ladder.length || !p.codes || Object.values(p.codes).some(a => !ACTS.includes(a as FlowAct))) throw new Error('Invalid goal-to-main codes or ladder');
  const wall = (k: string) => positive(p.wall_min?.[k], `wall_min.${k}`) * 60_000;
  const fe = p.fleet_events ?? {};
  const routes = fe.routes as Record<string, string> | undefined;
  if (!routes || FLEET_EVENT_TYPES.some(t => typeof routes[t] !== 'string' || !routes[t])) throw new Error('Invalid goal-to-main fleet_events.routes');
  return { pollMs: positive(p.poll_sec, 'poll_sec') * 1000, wallMs: { implement: wall('implement'), gate: wall('gate'), repair: wall('repair'), land: wall('land'), confirm: wall('confirm') },
    unmeasuredTries: Object.fromEntries(Object.entries(p.unmeasured_passes ?? {}).map(([gate, n]) => [gate, positive(n, `unmeasured_passes.${gate}`)])), maxRepairs: Math.floor(positive(p.max_repairs, 'max_repairs')), proofOnlyRefusalsMax, codes: p.codes, ladder: p.ladder,
    greenMaxAgeMs: positive(land.train?.receipt_max_age_min, 'land-train train.receipt_max_age_min') * 60_000,
    fleetEvents: { oldBodyWaitMs: positive(fe.old_body_wait_min, 'fleet_events.old_body_wait_min') * 60_000, maxEventsPerGoal: Math.floor(positive(fe.max_events_per_goal, 'fleet_events.max_events_per_goal')), routes: routes as Record<FleetEventType, string> },
    replan: p.replan ? { maxReplans: Math.floor(positive(p.replan.max_replans, 'replan.max_replans')), sameReasonSplit: Math.floor(positive(p.replan.same_reason_split, 'replan.same_reason_split')) } : DEFAULT_REPLAN_LIMITS };
}

type ModeRow = FlowRow & { readonly mode?: string };
const isRunRow = (r: ModeRow): boolean => r.mode === undefined || r.mode === 'run';

/** Repairs already asked for: finished `repair` rows plus any `decide:repair` whose process died before `repair` finished. */
export function askedRepairs(prior: readonly FlowRow[]): FlowRow[] {
  const out: FlowRow[] = [];
  let pending: FlowRow | undefined;
  for (const r of prior) {
    if (!isRunRow(r as ModeRow)) continue;
    if (r.node === 'decide' && r.outcome === 'repair') { if (pending) out.push(pending); pending = r; }
    else if (r.node === 'repair' && r.outcome !== 'died') { out.push(r); pending = undefined; }
  }
  if (pending) out.push(pending);
  return out;
}

function pendingRepairFor(rows: readonly FlowRow[], pr: number, head: string): FlowRow | undefined {
  let pending: FlowRow | undefined;
  for (const r of rows) {
    if (!isRunRow(r as ModeRow) || r.pr !== pr || r.head !== head) continue;
    if (r.node === 'decide' && r.outcome === 'repair') pending = r;
    else if (r.node === 'repair' && r.outcome !== 'died') pending = undefined;
  }
  return pending;
}

function hasGreenRow(rows: readonly FlowRow[], pr: number, head: string, node: string, now: number, inputs: string, graphVersion: string, maxAgeMs?: number): boolean {
  let latest: FlowRow | undefined;
  for (const r of rows) {
    if (isRunRow(r as ModeRow) && r.pr === pr && r.head === head && r.node === node && r.outcome !== 'died') latest = r;
  }
  if (!latest || latest.outcome !== 'ok' || latest.gateInputs !== inputs || latest.graphVersion !== graphVersion) return false;
  const at = Date.parse(latest.at);
  return Number.isFinite(at) && (maxAgeMs === undefined || now - at < maxAgeMs);
}

/** What ARG does about a refusal, from every repair this PR already had. */
export function nextAct(policy: FlowPolicy, code: string, prior: readonly FlowRow[]): { act: FlowAct; step: string; why?: string } {
  const act = policy.codes[code] ?? 'person', repairs = askedRepairs(prior);
  if (act !== 'repair' && act !== 'merge') return { act: 'person', step: '', why: `${code} is not repaired by a body` };
  if (repairs.length >= policy.maxRepairs) return { act: 'person', step: '', why: `${repairs.length} repairs already: ${repairs.map(r => `${r.code} (${r.step})`).join(', ')}` };
  return { act, step: policy.ladder[Math.min(repairs.filter(r => r.code === code).length, policy.ladder.length - 1)]! };
}

/** `repairs: false` = a shadow: a refusal ends the run with the repair it would have started. */
export function goalFlow(ports: FlowPorts, policy = loadFlowPolicy(), repairs = true, graphVersion?: string): { handlers: Record<string, InProcessHandler>; subscribe: (d: GraphSubscriptionDispatch) => Promise<void>; last: () => { work?: FlowWork; refusal?: { code: string; why: string } } } {
  let work: FlowWork | undefined, refusal: { code: string; why: string } | undefined, plan: ReturnType<typeof nextAct> | undefined, appended = 0;
  let pendingReplan: { before: GoalContract; after: GoalContract; readRev: number; comparison: ContractComparison; why: string; draftBrain?: string } | undefined;
  let pendingEvent: FleetGraphEvent | undefined, pendingEventId: string | undefined;
  const eventQueue: FleetGraphEvent[] = [];
  const seenEventIds = completedFleetEventIds(ports.rows());
  const inRunByGoal = new Map<string, Set<string>>();
  const handledForGoal = (goal: string): Set<string> => {
    const s = completedFleetEventIds(ports.rows(), goal);
    for (const id of inRunByGoal.get(goal) ?? []) s.add(id);
    return s;
  };
  const done = (node: string, started: number, outcome: string, extra: Partial<FlowRow> = {}): InProcessHandlerResult => {
    const row: FlowRow = { at: new Date(ports.now()).toISOString(), ...(work ? { pr: work.pr, head: work.head } : {}), node, outcome, ...extra, sec: Math.round((ports.now() - started) / 1000) };
    ports.record(row);
    return { ok: true, outcome, result: row };
  };
  const refuse = (node: string, started: number, code: string, why: string) => { refusal = { code, why }; return done(node, started, 'red', { code, why: why.slice(0, 600) }); };
  /** Ask a door until it gives a result a body or a person can act on. Waiting never counts as a repair. */
  const ask = async (node: string, wallMs: number, door: () => Promise<FlowAnswer>, moved: string, receipt?: () => Promise<Partial<FlowRow>>): Promise<InProcessHandlerResult> => {
    const started = ports.now(), asked = new Set<string>(); let unmeasured = 0;
    for (let last = 'no answer yet'; ;) {
      const head = await ports.headOf(work!.pr);
      if (head !== work!.head) { work = { ...work!, head }; unmeasured = 0; if (moved) return done(node, started, moved); }
      const answer = await door();
      if (answer.ok) return done(node, started, answer.landed && node !== 'confirm' ? 'landed' : node === 'land' ? 'shadow' : 'ok', { why: answer.evidence, ...(answer.hand ? { hand: answer.hand } : {}), ...(receipt && !answer.landed ? await receipt() : {}) });
      const act = policy.codes[answer.code];
      // Not measured is not «wrong»: main is checked after the landing, and the PR behind a new error is sent back (land/MAIN-RED).
      if (act === 'seats' && ++unmeasured >= (policy.unmeasuredTries[node] ?? Infinity)) return done(node, started, 'ok', { code: answer.code, why: `not measured, ${unmeasured} tries (${answer.why}); main is checked after the landing`.slice(0, 600) });
      if (act !== 'wait' && act !== 'seats') return refuse(node, started, answer.code, answer.why);
      last = `${answer.code}: ${answer.why}`;
      if (act === 'seats' && !asked.has(answer.why)) { asked.add(answer.why); await ports.seats(answer.why); }
      if (ports.now() - started + policy.pollMs > wallMs) return refuse(node, started, 'timeout', last);
      await ports.sleep(policy.pollMs);
    }
  };
  const gate = (name: FlowGate): InProcessHandler => async () => {
    const currentHead = await ports.headOf(work!.pr);
    if (currentHead !== work!.head) {
      work = { ...work!, head: currentHead };
      if (name !== 'merge-state') return done(name, ports.now(), 'moved');
    }
    const before = graphVersion && ports.gateInputs ? await ports.gateInputs(name, work!) : undefined;
    if (before !== undefined && graphVersion && hasGreenRow(ports.rows(), work!.pr, work!.head, name, ports.now(), before, graphVersion, policy.greenMaxAgeMs)
      && await ports.gateInputs!(name, work!) === before && await ports.headOf(work!.pr) === work!.head) return { ok: true, outcome: 'ok' };
    const originalHead = work!.head;
    return ask(name, policy.wallMs.gate, () => ports.gate(name, work!), name === 'merge-state' ? '' : 'moved', async () => {
      if (before === undefined || !graphVersion || !ports.gateInputs || work!.head !== originalHead) return {};
      const after = await ports.gateInputs(name, work!);
      return after === before && await ports.headOf(work!.pr) === originalHead ? { gateInputs: before, graphVersion } : {};
    });
  };
  const handlers: Record<string, InProcessHandler> = {
    'flow-implement': async ctx => {
      const started = ports.now();
      if (isGoalHumanStopped(ports.rows(), ports.goalId)) {
        refusal = { code: 'human-stop', why: 'goal was stopped by a human' };
        return done('implement', started, 'stopped', { code: 'human-stop', why: refusal.why, ...(ports.goalId ? { goal: ports.goalId } : {}) });
      }
      let wait: { code: string; why: string } | undefined;
      for (; ;) {
        if (!eventQueue.length && ports.fleetEvents) eventQueue.push(...await ports.fleetEvents());
        while (eventQueue.length > 0) {
          const checked = validateFleetEvent(eventQueue.shift());
          if (!checked.ok) return refuse('implement', started, checked.code, checked.why);
          const ev = checked.event, key = fleetEventKey(ev);
          if (seenEventIds.has(key)) continue;
          if (handledForGoal(ev.goal).size >= policy.fleetEvents.maxEventsPerGoal) return refuse('implement', started, 'max-events', 'fleet event limit reached');
          seenEventIds.add(key);
          const gSet = inRunByGoal.get(ev.goal) ?? new Set<string>();
          gSet.add(key);
          inRunByGoal.set(ev.goal, gSet);
          pendingEvent = ev; pendingEventId = key;
          await ctx.emitEvent?.(`${FLEET_EVENT_TOPIC_PREFIX}${ev.type}`, { goal: ev.goal, why: ev.why, at: ev.at, eventId: key });
          return { ok: true, outcome: ev.type, result: { eventId: key, goal: ev.goal, why: ev.why, at: ev.at } };
        }
        if (ports.wrap) {
          const wrapStarted = ports.now();
          const walk = await runBodyWrap({
            ...ports.wrap,
            record: (row: WrapRow) => {
              ports.wrap!.record(row);
              ports.record({
                at: new Date(ports.now()).toISOString(),
                node: `wrap:${row.step}`,
                outcome: row.outcome,
                ...(row.code ? { code: row.code } : {}),
                ...(row.why ? { why: row.why.slice(0, 600) } : {}),
                sec: Math.round((ports.now() - wrapStarted) / 1000),
              });
            },
          });
          // A fleet event may have arrived while the body wrapper was working. Route it before
          // interpreting the wrapper's interrupted result or advancing to a gate.
          if (ports.fleetEvents) eventQueue.push(...await ports.fleetEvents());
          if (eventQueue.length) continue;
          if (!walk.ok) return refuse('implement', started, walk.refusal?.code ?? 'wrap-up', walk.why || 'body-wrap did not finish');
        }
        let pr = await ports.implemented();
        if (typeof pr === 'object' && pr.waiting) {
          if (pr.code !== wait?.code || pr.why !== wait.why) done('implement', started, 'waiting', { code: pr.code, why: pr.why.slice(0, 600) });
          wait = pr; pr = undefined;
        } else if (pr === undefined) wait = undefined;
        if (typeof pr === 'object') return pr.already ? done('implement', started, 'already', { code: pr.code, why: pr.why.slice(0, 600) }) : refuse('implement', started, pr.code, pr.why);
        if (pr) {
          work = { pr, head: await ports.headOf(pr) };
          const res = done('implement', started, 'ok');
          const pending = pendingRepairFor(ports.rows(), work.pr, work.head);
          if (pending) {
            const waitStarted = ports.now(), before = work.head;
            while ((await ports.headOf(work.pr)) === before) {
              if (ports.now() - waitStarted + policy.pollMs > policy.wallMs.repair) {
                done('repair', waitStarted, 'ok', { ...(pending.code ? { code: pending.code } : {}), ...(pending.step ? { step: pending.step } : {}), why: 'no new head in time' });
                return res;
              }
              // Poll for the pending repair's new head without busy-waiting; the repair wall bounds this wait.
              await ports.sleep(policy.pollMs);
            }
            const after = await ports.headOf(work.pr);
            work = { ...work, head: after };
            done('repair', waitStarted, 'ok', { ...(pending.code ? { code: pending.code } : {}), ...(pending.step ? { step: pending.step } : {}) });
          }
          return res;
        }
        if (ports.now() - started + policy.pollMs > policy.wallMs.implement) return refuse('implement', started, wait?.code ?? 'timeout', wait ? `nobody launched the goal: ${wait.why}` : 'the goal has no PR yet');
        await ports.sleep(policy.pollMs);
      }
    },
    'flow-pick-body': async () => {
      const started = ports.now(), ev = pendingEvent!;
      if (isGoalHumanStopped(ports.rows(), ev.goal)) return done('pick-body', started, 'stopped', { code: 'human-stop', why: 'goal was stopped by a human', goal: ev.goal });
      await ports.pickBody?.(ev);
      return done('pick-body', started, 'ok', { code: ev.type, why: ev.why.slice(0, 600), goal: ev.goal, eventAt: ev.at, eventId: pendingEventId });
    },
    'flow-wait-old-body': async () => {
      const started = ports.now(), ev = pendingEvent!;
      if (isGoalHumanStopped(ports.rows(), ev.goal)) return done('wait-old-body', started, 'stopped', { code: 'human-stop', why: 'goal was stopped by a human', goal: ev.goal });
      for (; ;) {
        let stopped = false;
        try { stopped = (await ports.oldBodyStopped?.(ev)) === true; } catch { stopped = false; }
        if (stopped) return done('wait-old-body', started, 'ok', { code: ev.type, why: ev.why.slice(0, 600), goal: ev.goal, eventAt: ev.at, eventId: pendingEventId, ...(ev.batch ? { batch: ev.batch } : {}) });
        if (ports.now() - started + policy.pollMs > policy.fleetEvents.oldBodyWaitMs) return refuse('wait-old-body', started, 'old-body-unconfirmed', `old body not confirmed stopped: ${ev.why}`);
        await ports.sleep(policy.pollMs); // the old body answers only when it is asked again
      }
    },
    'flow-keep-body': async () => {
      const started = ports.now(), ev = pendingEvent!;
      await ports.keepBody?.(ev);
      return done('keep-body', started, 'ok', { code: ev.type, why: ev.why.slice(0, 600), goal: ev.goal, eventAt: ev.at, eventId: pendingEventId });
    },
    'flow-harvest-cleanup': async () => {
      const started = ports.now(), ev = pendingEvent!;
      try {
        const res = await ports.harvestCleanup?.(ev);
        if (res === false || (typeof res === 'object' && res !== null && !res.ok)) {
          const why = (typeof res === 'object' && res !== null && res.why) || 'harvestCleanup failed';
          refusal = { code: 'harvest-cleanup-failed', why };
          return done('harvest-cleanup', started, 'fail', { code: 'harvest-cleanup-failed', why: why.slice(0, 600), goal: ev.goal, eventAt: ev.at });
        }
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        refusal = { code: 'harvest-cleanup-failed', why };
        return done('harvest-cleanup', started, 'fail', { code: 'harvest-cleanup-failed', why: why.slice(0, 600), goal: ev.goal, eventAt: ev.at });
      }
      refusal = { code: 'human-stop', why: ev.why };
      return done('harvest-cleanup', started, 'ok', { code: ev.type, why: ev.why.slice(0, 600), goal: ev.goal, eventAt: ev.at, eventId: pendingEventId });
    },
    'flow-merge-state': gate('merge-state'), 'flow-checks': gate('checks'), 'flow-types': gate('types'), 'flow-review': gate('review'),
    'flow-proofs': async () => {
      if (!ports.proofs) return { ok: true, outcome: 'ok' };
      return ask('proofs', policy.wallMs.gate, () => ports.proofs!(work!), 'moved');
    },
    'flow-replan': async () => {
      const started = ports.now();
      pendingReplan = undefined;
      if (!ports.replanDraft || !refusal) return { ok: true, outcome: 'keep' };
      const act = policy.codes[refusal.code];
      if (!act || act === 'wait' || act === 'seats' || act === 'person') return { ok: true, outcome: 'keep' };
      const draft = await ports.replanDraft(work!, refusal);
      if (draft.kind === 'keep') return done('replan', started, 'keep', { code: refusal.code, why: 'contract kept' });
      if (draft.kind === 'split') return done('replan', started, 'split', { code: refusal.code, why: draft.why.slice(0, 600) });
      if (draft.kind === 'person') return done('replan', started, 'person', { code: refusal.code, why: draft.why.slice(0, 600) });
      const comparison = compareContracts(draft.before, draft.after);
      if (comparison.authority === 'none') return done('replan', started, 'keep', { code: refusal.code, rev: draft.readRev, why: 'no contract change' });
      if (comparison.authority === 'person' || comparison.authority === 'tc') {
        return done('replan', started, 'person', {
          code: refusal.code,
          rev: draft.readRev,
          changed: comparison.diff,
          ...(draft.draftBrain ? { brain: draft.draftBrain } : {}),
          why: `${comparison.authority} required: ${comparison.reasons.join('; ')}`.slice(0, 600),
        });
      }
      pendingReplan = { ...draft, comparison };
      return done('replan', started, 'changed', {
        code: refusal.code,
        rev: draft.readRev,
        changed: comparison.diff,
        ...(draft.draftBrain ? { brain: draft.draftBrain } : {}),
        why: draft.why.slice(0, 600),
      });
    },
    'flow-second-look': async () => {
      const started = ports.now();
      if (!pendingReplan || !ports.secondLook) {
        pendingReplan = undefined;
        return done('second-look', started, 'keep', { why: 'no pending replan or second-look port' });
      }
      let current = pendingReplan;
      pendingReplan = undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        const verdict = await ports.secondLook({
          work: work!,
          before: current.before,
          after: current.after,
          comparison: current.comparison,
          why: current.why,
          ...(current.draftBrain ? { draftBrain: current.draftBrain } : {}),
        });
        if (!verdict.ok) {
          if (verdict.noAnswer) {
            return done('second-look', started, 'keep', {
              rev: current.readRev,
              ...(verdict.brain ? { brain: verdict.brain } : {}),
              why: `second-look no answer: ${verdict.why}`.slice(0, 600),
            });
          }
          return done('second-look', started, 'person', {
            rev: current.readRev,
            ...(verdict.brain ? { brain: verdict.brain } : {}),
            changed: current.comparison.diff,
            why: `second-look refused: ${verdict.why}`.slice(0, 600),
          });
        }
        if (!ports.writeContract) {
          return done('second-look', started, 'ok', {
            rev: current.readRev,
            brain: verdict.brain,
            changed: current.comparison.diff,
            why: (verdict.why ?? current.why).slice(0, 600),
          });
        }
        const written = await ports.writeContract({
          work: work!,
          after: current.after,
          expectedRev: current.readRev,
          reason: current.why,
          by: verdict.brain,
        });
        if (written.ok) {
          return done('second-look', started, 'ok', {
            rev: written.rev,
            brain: verdict.brain,
            changed: current.comparison.diff,
            why: (verdict.why ?? current.why).slice(0, 600),
          });
        }
        if (!written.stale || attempt === 1 || !ports.replanDraft) {
          return done('second-look', started, 'person', {
            rev: written.currentRev ?? current.readRev,
            brain: verdict.brain,
            changed: current.comparison.diff,
            why: `contract write failed: ${written.why}`.slice(0, 600),
          });
        }
        const reread = await ports.replanDraft(work!, refusal!);
        if (reread.kind === 'keep') return done('second-look', started, 'keep', { rev: written.currentRev, why: 'contract kept after re-read' });
        if (reread.kind === 'split' || reread.kind === 'person') {
          return done('second-look', started, 'person', { rev: written.currentRev, why: reread.why.slice(0, 600) });
        }
        const comparison = compareContracts(reread.before, reread.after);
        if (comparison.authority === 'none') return done('second-look', started, 'keep', { rev: reread.readRev, why: 'no contract change after re-read' });
        if (comparison.authority === 'person' || comparison.authority === 'tc') {
          return done('second-look', started, 'person', { rev: reread.readRev, changed: comparison.diff, why: `${comparison.authority} required: ${comparison.reasons.join('; ')}`.slice(0, 600) });
        }
        current = { ...reread, comparison };
      }
      return done('second-look', started, 'person', { why: 'replan retry exhausted' });
    },
    'flow-decide': async ctx => {
      const started = ports.now();
      const prior = ports.rows().filter(r => r.pr === work!.pr);
      plan = nextAct(policy, refusal!.code, prior);
      const currentCell = /proof only: ([^\s]+) asks/u.exec(refusal!.why)?.[1];
      const refusedHeads = new Set(prior.filter(r => r.node === 'review' && r.outcome === 'red' && r.code === 'proof-only' && r.head && (!currentCell || r.why?.includes(`proof only: ${currentCell} asks`))).map(r => r.head));
      if (refusal!.code === 'proof-only' && refusedHeads.size >= (ports.proofOnlyLimit ?? policy.proofOnlyRefusalsMax ?? 2)) {
        const cell = /proof only: ([^\s]+) asks/u.exec(refusal!.why)?.[1] ?? '(unknown cell)';
        const owner = ports.proofOnlyOwner?.(refusal!.why) ?? 'unknown owner';
        plan = { act: 'person', step: '', why: `${refusedHeads.size} distinct heads refused proof-only; cell ${cell}, owner ${owner}, missing product change or verified scenes-only answer` };
      }
      if (plan.act === 'person') return done('decide', started, 'person', { code: refusal!.code, why: `${plan.why} · last refusal: ${refusal!.why}`.slice(0, 600) });
      if (!repairs) return done('decide', started, 'person', { code: refusal!.code, step: plan.step, why: `shadow: would ${plan.act} · ${refusal!.why}`.slice(0, 600) });
      appended++;
      const result = done('decide', started, 'repair', { code: refusal!.code, step: plan.step });
      await ctx.emitEvent!(REFUSED, { code: refusal!.code, repair: appended });
      return result;
    },
    'flow-repair': async () => {
      const started = ports.now(), before = work!.head, { code, why } = refusal!, step = plan!.step;
      let via: 'same-session' | 'new-body' | undefined;
      let held: string | null = null;
      if (code !== 'proof-only' && plan!.act === 'repair' && step === 'same' && ports.repairSameSession) {
        const same = await ports.repairSameSession(work!, { code, why, step });
        if (same.ok) {
          via = 'same-session';
        } else {
          via = 'new-body';
          held = await ports.repair(work!, { code, why, act: plan!.act as 'repair' | 'merge', step });
        }
      } else {
        held = await ports.repair(work!, { code, why, act: plan!.act as 'repair' | 'merge', step });
      }
      // REPAIR-NOT-BEGUN-IS-NO-TRY (12-25, run ab128752): three rows «no new head in time» at one head, while the fleet's row of that repair
      // still waited for a server and no body had begun it. Each time every gate ran again on the unchanged head, and the person read «3 repairs
      // already». A repair that no body began is no try: the walk says what it waits for, asks once more and waits as long again; then a
      // person gets the true reason.
      let wall = policy.wallMs.repair, again = false;
      while ((await ports.headOf(work!.pr)) === before) {
        if (code === 'proof-only' && await ports.repairResolved?.(work!)) return done('repair', started, 'ok', { code, step, why: 'PR text resolved the refusal' });
        if (ports.now() - started + policy.pollMs > wall) {
          const waits = held === null && via !== 'same-session' ? await ports.repairBegan?.(work!) ?? null : null;
          // The count stays: a repair that a body began and that delivered nothing was still a try.
          if (!waits) return done('repair', started, 'ok', { code, step, ...(via ? { via } : {}), why: held ?? 'no new head in time' });
          const said = `no body began the repair in ${Math.round((ports.now() - started) / 60_000)} min: ${waits.code}: ${waits.why}`;
          if (again) { refusal = { code: 'no-body', why: said }; return { ...done('repair-wait', started, 'red', { code: 'no-body', step, why: said.slice(0, 600) }), outcome: 'fail' }; }
          done('repair-wait', started, 'waiting', { code: waits.code, step, why: said.slice(0, 600) });
          again = true; wall += policy.wallMs.repair;
          held = await ports.repair(work!, { code, why, act: plan!.act as 'repair' | 'merge', step });
        }
        await ports.sleep(policy.pollMs);
        if (held) held = await ports.repair(work!, { code, why, act: plan!.act as 'repair' | 'merge', step });
      }
      work = { ...work!, head: await ports.headOf(work!.pr) };
      return done('repair', started, 'ok', { code, step, ...(via ? { via } : {}) });
    },
    'flow-land': () => ask('land', policy.wallMs.land, () => ports.landed(work!), 'moved'),
    'flow-confirm': () => ask('confirm', policy.wallMs.confirm, () => ports.confirm(work!), ''),
    'flow-cleanup': async () => {
      const started = ports.now();
      const fallbackCause = !ports.cleanup ? (ports.cleanupCause?.(work!) ?? { code: 'ownership-unavailable',
        why: 'Not removed: this graph has no authoritative goal-to-resource ownership; recheck after the conductor supplies it.' }) : undefined;
      for (const resource of CLEANUP_RESOURCES) {
        if (ports.cleanup) {
          try {
            const receipt = await ports.cleanup(work!, resource);
            const valid = (receipt?.outcome === 'cleaned' || receipt?.outcome === 'retained') && typeof receipt.why === 'string' && receipt.why.trim() !== '';
            if (valid) done('cleanup', started, receipt.outcome, { resource, ...(receipt.code ? { code: receipt.code } : {}), ...(receipt.paths ? { paths: receipt.paths } : {}), ...(receipt.count !== undefined ? { count: receipt.count } : {}), why: receipt.why.slice(0, 600) });
            else done('cleanup', started, 'retained', { resource, code: 'cleanup-invalid', why: 'Not removed: cleanup returned an invalid receipt; recheck the conductor and resource ownership before cleanup.' });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            done('cleanup', started, 'retained', { resource, code: 'cleanup-failed', why: `Not removed: ${msg}; recheck the conductor and resource ownership before cleanup.`.slice(0, 600) });
          }
        } else {
          done('cleanup', started, 'retained', { resource, ...fallbackCause! });
        }
      }
      return { ok: true, outcome: 'ok' };
    },
  };
  const subscribe = async (d: GraphSubscriptionDispatch): Promise<void> => {
    if (d.event.type !== REFUSED || !d.appendGraph) return;
    const nodeId = `repair-${appended}`;
    await d.appendGraph({ nodes: [{ nodeId, kind: 'agent', recipe: 'handler:flow-repair', maxVisits: 1 } as GraphNodeSpec],
      edges: [{ from: nodeId, on: 'outcome', map: { ok: 'merge-state', fail: 'person', error: 'person' } } as GraphEdgeSpec],
      entryNodeId: nodeId, returnTo: 'merge-state', failureTo: 'person', reason: `${refusal!.code}: ${refusal!.why}`.slice(0, 300) });
  };
  return { handlers, subscribe, last: () => ({ work, refusal }) };
}
