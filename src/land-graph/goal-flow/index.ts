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
import { runBodyWrap, type WrapPorts, type WrapRow } from '../../worker/body-wrap.js';

export type FlowAct = 'repair' | 'merge' | 'seats' | 'wait' | 'person';
export interface FlowPolicy {
  readonly pollMs: number; readonly wallMs: Readonly<Record<'implement' | 'gate' | 'repair' | 'land' | 'confirm', number>>;
  readonly maxRepairs: number; readonly codes: Readonly<Record<string, FlowAct>>; readonly ladder: readonly string[];
  /** gate → after how many «not measured» answers on one head it passes */ readonly unmeasuredTries: Readonly<Record<string, number>>;
}
export interface FlowWork { readonly pr: number; readonly head: string }
/** A door's answer. `code` is one of the policy's codes; `why` is the door's own words (failing names, the limit, the review). */
export type FlowAnswer = { readonly ok: true; readonly evidence: string; readonly landed?: boolean; /** a person's act that made this answer (RUN-WITHOUT-A-HAND) */ readonly hand?: string } | { readonly ok: false; readonly code: string; readonly why: string };
export type FlowGate = 'merge-state' | 'checks' | 'types' | 'review';
export interface FlowRow { readonly at: string; readonly pr?: number; readonly head?: string; readonly node: string; readonly outcome: string; readonly code?: string; readonly why?: string; readonly hand?: string; readonly step?: string; readonly via?: 'same-session' | 'new-body'; readonly sec: number; readonly resource?: CleanupResource }
export interface FlowPorts {
  /** Optional body-wrap ports: when present, `implement` walks `graphs/goal-flow/body-wrap.yaml` before any gate. */
  readonly wrap?: WrapPorts;
  /** The goal's PR; `already` = the fleet verified it in main; a code = no PR will come; `waiting` = nobody has launched it, and why; undefined = its body still works. */
  implemented(): Promise<number | { readonly code: string; readonly why: string; readonly already?: true; readonly waiting?: true } | undefined>;
  headOf(pr: number): Promise<string>;
  gate(name: FlowGate, work: FlowWork): Promise<FlowAnswer>;
  /** Optional same-session repair (#50473): returns `{ ok: true, via: 'same-session', id? }` or `{ ok: false, refused }`. */
  repairSameSession?(work: FlowWork, refusal: { code: string; why: string; step: string }): Promise<{ readonly ok: true; readonly via: 'same-session'; readonly id?: string } | { readonly ok: false; readonly refused: string }>;
  /** Start one repair: null = started, a word = not now (asked again). The new head shows that it delivered. */
  repair(work: FlowWork, refusal: { code: string; why: string; act: 'repair' | 'merge'; step: string }): Promise<string | null>;
  seats(limit: string): Promise<void>;
  /** has the train or a person landed this head? */
  landed(work: FlowWork): Promise<FlowAnswer>;
  confirm(work: FlowWork): Promise<FlowAnswer>;
  /** Read-only reason to keep resources; used when `cleanup` is not provided. */
  cleanupCause?(work: FlowWork): { code: string; why: string };
  /** Clean up one resource owned by this goal, or explain why it was safely retained. */
  cleanup?(work: FlowWork, resource: CleanupResource): Promise<CleanupReceipt> | CleanupReceipt;
  rows(): readonly FlowRow[];
  record(row: FlowRow): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}
/** Resource kinds tracked by post-landing cleanup. */
export type CleanupResource = 'folder' | 'seat' | 'key' | 'lease' | 'branch';
export type CleanupOutcome = 'cleaned' | 'retained';
export interface CleanupReceipt { readonly outcome: CleanupOutcome; readonly code?: string; readonly why: string }
const CLEANUP_RESOURCES: readonly CleanupResource[] = ['folder', 'seat', 'key', 'lease', 'branch'];

const REFUSED = 'goal.refused';
const ACTS: readonly FlowAct[] = ['repair', 'merge', 'seats', 'wait', 'person'];

export function loadFlowPolicy(): FlowPolicy {
  const p = parse(readFileSync(join(policiesDir(), 'goal-to-main.yaml'), 'utf8'));
  const positive = (v: unknown, name: string) => { if (typeof v !== 'number' || !(v > 0)) throw new Error(`Invalid goal-to-main ${name}`); return v; };
  if (!Array.isArray(p.ladder) || !p.ladder.length || !p.codes || Object.values(p.codes).some(a => !ACTS.includes(a as FlowAct))) throw new Error('Invalid goal-to-main codes or ladder');
  const wall = (k: string) => positive(p.wall_min?.[k], `wall_min.${k}`) * 60_000;
  return { pollMs: positive(p.poll_sec, 'poll_sec') * 1000, wallMs: { implement: wall('implement'), gate: wall('gate'), repair: wall('repair'), land: wall('land'), confirm: wall('confirm') },
    unmeasuredTries: Object.fromEntries(Object.entries(p.unmeasured_passes ?? {}).map(([gate, n]) => [gate, positive(n, `unmeasured_passes.${gate}`)])), maxRepairs: Math.floor(positive(p.max_repairs, 'max_repairs')), codes: p.codes, ladder: p.ladder };
}

/** What ARG does about a refusal, from every repair this PR already had. */
export function nextAct(policy: FlowPolicy, code: string, prior: readonly FlowRow[]): { act: FlowAct; step: string; why?: string } {
  const act = policy.codes[code] ?? 'person', repairs = prior.filter(r => r.node === 'repair');
  if (act !== 'repair' && act !== 'merge') return { act: 'person', step: '', why: `${code} is not repaired by a body` };
  if (repairs.length >= policy.maxRepairs) return { act: 'person', step: '', why: `${repairs.length} repairs already: ${repairs.map(r => `${r.code} (${r.step})`).join(', ')}` };
  return { act, step: policy.ladder[Math.min(repairs.filter(r => r.code === code).length, policy.ladder.length - 1)]! };
}

/** `repairs: false` = a shadow: a refusal ends the run with the repair it would have started. */
export function goalFlow(ports: FlowPorts, policy = loadFlowPolicy(), repairs = true): { handlers: Record<string, InProcessHandler>; subscribe: (d: GraphSubscriptionDispatch) => Promise<void>; last: () => { work?: FlowWork; refusal?: { code: string; why: string } } } {
  let work: FlowWork | undefined, refusal: { code: string; why: string } | undefined, plan: ReturnType<typeof nextAct> | undefined, appended = 0;
  const done = (node: string, started: number, outcome: string, extra: Partial<FlowRow> = {}): InProcessHandlerResult => {
    const row: FlowRow = { at: new Date(ports.now()).toISOString(), ...(work ? { pr: work.pr, head: work.head } : {}), node, outcome, ...extra, sec: Math.round((ports.now() - started) / 1000) };
    ports.record(row);
    return { ok: true, outcome, result: row };
  };
  const refuse = (node: string, started: number, code: string, why: string) => { refusal = { code, why }; return done(node, started, 'red', { code, why: why.slice(0, 600) }); };
  /** Ask a door until it gives a result a body or a person can act on. Waiting never counts as a repair. */
  const ask = async (node: string, wallMs: number, door: () => Promise<FlowAnswer>, moved: string): Promise<InProcessHandlerResult> => {
    const started = ports.now(), asked = new Set<string>(); let unmeasured = 0;
    for (let last = 'no answer yet'; ;) {
      const head = await ports.headOf(work!.pr);
      if (head !== work!.head) { work = { ...work!, head }; unmeasured = 0; if (moved) return done(node, started, moved); }
      const answer = await door();
      if (answer.ok) return done(node, started, node === 'land' ? answer.landed ? 'landed' : 'shadow' : 'ok', { why: answer.evidence, ...(answer.hand ? { hand: answer.hand } : {}) });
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
  const gate = (name: FlowGate): InProcessHandler => () => ask(name, policy.wallMs.gate, () => ports.gate(name, work!), name === 'merge-state' ? '' : 'moved');
  const handlers: Record<string, InProcessHandler> = {
    'flow-implement': async () => {
      const started = ports.now();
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
        if (!walk.ok) return refuse('implement', started, walk.refusal?.code ?? 'wrap-up', walk.why || 'body-wrap did not finish');
      }
      let wait: { code: string; why: string } | undefined;
      for (let pr = await ports.implemented(); ; pr = await ports.implemented()) {
        if (typeof pr === 'object' && pr.waiting) {
          if (pr.code !== wait?.code || pr.why !== wait.why) done('implement', started, 'waiting', { code: pr.code, why: pr.why.slice(0, 600) });
          wait = pr; pr = undefined;
        } else if (pr === undefined) wait = undefined;
        if (typeof pr === 'object') return pr.already ? done('implement', started, 'already', { code: pr.code, why: pr.why.slice(0, 600) }) : refuse('implement', started, pr.code, pr.why);
        if (pr) { work = { pr, head: await ports.headOf(pr) }; return done('implement', started, 'ok'); }
        if (ports.now() - started + policy.pollMs > policy.wallMs.implement) return refuse('implement', started, wait?.code ?? 'timeout', wait ? `nobody launched the goal: ${wait.why}` : 'the goal has no PR yet');
        await ports.sleep(policy.pollMs);
      }
    },
    'flow-merge-state': gate('merge-state'), 'flow-checks': gate('checks'), 'flow-types': gate('types'), 'flow-review': gate('review'),
    'flow-decide': async ctx => {
      const started = ports.now();
      plan = nextAct(policy, refusal!.code, ports.rows().filter(r => r.pr === work!.pr));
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
      if (plan!.act === 'repair' && step === 'same' && ports.repairSameSession) {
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
      while ((await ports.headOf(work!.pr)) === before) {
        // The count stays: a repair that delivered nothing was still a try.
        if (ports.now() - started + policy.pollMs > policy.wallMs.repair) return done('repair', started, 'ok', { code, step, ...(via ? { via } : {}), why: held ?? 'no new head in time' });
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
            if (valid) done('cleanup', started, receipt.outcome, { resource, ...(receipt.code ? { code: receipt.code } : {}), why: receipt.why.slice(0, 600) });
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
