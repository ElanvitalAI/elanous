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

export type FlowAct = 'repair' | 'merge' | 'seats' | 'wait' | 'person';
export interface FlowPolicy {
  readonly pollMs: number; readonly wallMs: Readonly<Record<'implement' | 'gate' | 'repair' | 'land' | 'confirm', number>>;
  readonly maxRepairs: number; readonly codes: Readonly<Record<string, FlowAct>>; readonly ladder: readonly string[];
}
export interface FlowWork { readonly pr: number; readonly head: string }
/** A door's answer. `code` is one of the policy's codes; `why` is the door's own words (failing names, the limit, the review). */
export type FlowAnswer = { readonly ok: true; readonly evidence: string; readonly landed?: boolean } | { readonly ok: false; readonly code: string; readonly why: string };
export type FlowGate = 'merge-state' | 'checks' | 'types' | 'review';
export interface FlowRow { readonly at: string; readonly pr?: number; readonly head?: string; readonly node: string; readonly outcome: string; readonly code?: string; readonly why?: string; readonly step?: string; readonly sec: number }
export interface FlowPorts {
  /** The goal's PR; `already` = the fleet verified it in main; a code = no PR will come; undefined = its body still works. */
  implemented(): Promise<number | { readonly code: string; readonly why: string; readonly already?: true } | undefined>;
  headOf(pr: number): Promise<string>;
  gate(name: FlowGate, work: FlowWork): Promise<FlowAnswer>;
  /** Start one repair: null = started, a word = not now (asked again). The new head shows that it delivered. */
  repair(work: FlowWork, refusal: { code: string; why: string; act: 'repair' | 'merge'; step: string }): Promise<string | null>;
  seats(limit: string): Promise<void>;
  /** has the train or a person landed this head? */
  landed(work: FlowWork): Promise<FlowAnswer>;
  confirm(work: FlowWork): Promise<FlowAnswer>;
  rows(): readonly FlowRow[];
  record(row: FlowRow): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}
const REFUSED = 'goal.refused';
const ACTS: readonly FlowAct[] = ['repair', 'merge', 'seats', 'wait', 'person'];

export function loadFlowPolicy(): FlowPolicy {
  const p = parse(readFileSync(join(policiesDir(), 'goal-to-main.yaml'), 'utf8'));
  const positive = (v: unknown, name: string) => { if (typeof v !== 'number' || !(v > 0)) throw new Error(`Invalid goal-to-main ${name}`); return v; };
  if (!Array.isArray(p.ladder) || !p.ladder.length || !p.codes || Object.values(p.codes).some(a => !ACTS.includes(a as FlowAct))) throw new Error('Invalid goal-to-main codes or ladder');
  const wall = (k: string) => positive(p.wall_min?.[k], `wall_min.${k}`) * 60_000;
  return { pollMs: positive(p.poll_sec, 'poll_sec') * 1000, wallMs: { implement: wall('implement'), gate: wall('gate'), repair: wall('repair'), land: wall('land'), confirm: wall('confirm') },
    maxRepairs: Math.floor(positive(p.max_repairs, 'max_repairs')), codes: p.codes, ladder: p.ladder };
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
    const started = ports.now(), asked = new Set<string>();
    for (let last = 'no answer yet'; ;) {
      const head = await ports.headOf(work!.pr);
      if (head !== work!.head) { work = { ...work!, head }; if (moved) return done(node, started, moved); }
      const answer = await door();
      if (answer.ok) return done(node, started, node === 'land' ? answer.landed ? 'landed' : 'shadow' : 'ok', { why: answer.evidence });
      const act = policy.codes[answer.code];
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
      for (let pr = await ports.implemented(); ; pr = await ports.implemented()) {
        if (typeof pr === 'object') return pr.already ? done('implement', started, 'already', { code: pr.code, why: pr.why.slice(0, 600) }) : refuse('implement', started, pr.code, pr.why);
        if (pr) { work = { pr, head: await ports.headOf(pr) }; return done('implement', started, 'ok'); }
        if (ports.now() - started + policy.pollMs > policy.wallMs.implement) return refuse('implement', started, 'timeout', 'the goal has no PR yet');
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
      let held = await ports.repair(work!, { code, why, act: plan!.act as 'repair' | 'merge', step });
      while ((await ports.headOf(work!.pr)) === before) {
        // The count stays: a repair that delivered nothing was still a try.
        if (ports.now() - started + policy.pollMs > policy.wallMs.repair) return done('repair', started, 'ok', { code, step, why: held ?? 'no new head in time' });
        await ports.sleep(policy.pollMs);
        if (held) held = await ports.repair(work!, { code, why, act: plan!.act as 'repair' | 'merge', step });
      }
      work = { ...work!, head: await ports.headOf(work!.pr) };
      return done('repair', started, 'ok', { code, step });
    },
    'flow-land': () => ask('land', policy.wallMs.land, () => ports.landed(work!), 'moved'),
    'flow-confirm': () => ask('confirm', policy.wallMs.confirm, () => ports.confirm(work!), ''),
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
