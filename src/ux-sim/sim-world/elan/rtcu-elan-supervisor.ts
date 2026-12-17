// RTCU-ELAN-SUPERVISOR — one scene proves the supervisor elan on the real computer-use adapter seam.
// C1: repeat · time limit · out-of-target · unconfirmed irreversible → stop ⊕ needs-human card · six clocks in the ledger.
// E1: normal run has zero interventions · supervisor fault fails closed · second same pattern is pre-blocked by immune memory.
// U1: a synthetic repeat-frame run injected into a test-universe graph run stops with a card row.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createComputerUseCapabilityRegistry, createComputerUseProvider, type ComputerUseHost } from '../../../graph-runner/capability-providers/computer-use.js';
import { loadSupervisorPolicy, readSupervisorLedger, SIX_CLOCKS } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Cmd = { cmd_id: string; line: string; mode: 'dry-run'; frame_seq?: number };

/** A fake brain bound to its own ledger root, a virtual clock and a supervisor deadline the scene can expire. */
export function supervisedBrain(stateRoot: string, plan?: readonly Cmd[]) {
  const brain = fakeBrain();
  let clock = 0;
  const timer = new AbortController();
  brain.host.supervisor = { stateRoot, now: () => clock, deadline: () => timer.signal };
  if (plan) brain.session.commands = async () => [{ type: 'computer.commands', id: 'plan', session: 's', ts: 1,
    data: { cmds: plan.map(cmd => ({ ...cmd })) } }];
  return { ...brain, advance: (ms: number) => { clock += ms; }, expire: () => timer.abort() };
}

export const cmd = (line: string, frame_seq?: number): Cmd =>
  ({ cmd_id: `c-${line}`, line, mode: 'dry-run', ...(frame_seq !== undefined && { frame_seq }) });

// Graph and node ids passed as identifiers, not object-literal properties (PLUGIN-ONLY-RATCHET identity-field rule).
const SCENE_GRAPH = 'rtcu-sup';
const SCENE_NODE = 'hand';
const IRREVERSIBLE = ['submit', 'delete account'];
const invoke = (host: ComputerUseHost, goal: string) =>
  createComputerUseProvider(host)({ graphId: SCENE_GRAPH, nodeId: SCENE_NODE, runId: `run-${goal}`, outputs: {},
    input: { goal, target_app: 'FixtureApp', irreversible: IRREVERSIBLE } });

/** Keep the task active until the scene says otherwise, so the command boundary is exercised mid-run. */
function activeTask(brain: ReturnType<typeof supervisedBrain>) {
  const client = brain.host.transport!();
  brain.host.transport = () => ({ ...client, async callTool(name, args) {
    const reply = await client.callTool(name, args);
    return name === 'freefall_task_status' ? { structuredContent: { task_id: 7, state: 'active' } } : reply;
  } });
}

/** A hand call that never answers; the supervisor deadline expires while it hangs. */
function stallOn(brain: ReturnType<typeof supervisedBrain>, call: 'bind' | 'freefall_task_status') {
  if (call === 'bind') {
    brain.host.bind = async request => {
      brain.calls.push({ name: 'bind', args: request });
      brain.expire();
      return new Promise<never>(() => {});
    };
    return;
  }
  const client = brain.host.transport!();
  brain.host.transport = () => ({ ...client, async callTool(name, args) {
    if (name !== call) return client.callTool(name, args);
    brain.calls.push({ name, args });
    brain.expire();
    return new Promise<never>(() => {});
  } });
}

export async function runRtcuElanSupervisor(ctx: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'> & { seed?: number }): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `rtcu-sup-${ctx.seed ?? 0}`);
  const fail = (reason: string, observed: unknown): SimWorldScenarioOutcome =>
    ({ ok: false, reason, diff: JSON.stringify(observed) });
  const policy = loadSupervisorPolicy();
  const repeatPlan = Array.from({ length: policy.repeat_frame_max }, () => cmd('click 12 34', 1));

  // E1 · no false positive: a normal multi-step run with irreversible steps confirmed action by action.
  const normalRoot = join(root, 'normal');
  const normalPlan = [cmd('click 12 34', 1), cmd('type hello', 1), cmd('confirm click submit', 1), cmd('click submit', 1),
    cmd('confirm click "Delete account"', 1), cmd('click "Delete account"', 1), cmd('activate FixtureApp', 1)];
  const normal = supervisedBrain(normalRoot, normalPlan);
  const ok = await invoke(normal.host, 'Fill the form');
  const okLedger = readSupervisorLedger(normalRoot);
  ctx.recorder.event('rtcu-sup.normal', { outcome: ok.outcome, rows: okLedger.map(r => r.type) });
  const clocks = okLedger.find(r => r.type === 'computer-use.clocks')?.clocks as Record<string, unknown> | undefined;
  if (ok.outcome !== 'done' || JSON.stringify(okLedger.map(r => r.type)) !== '["computer-use.attach","computer-use.clocks"]'
    || (ok.evidence?.lines as string[] | undefined)?.length !== normalPlan.length
    || JSON.stringify(normal.executed) !== JSON.stringify(normalPlan.map(c => c.line))
    || !clocks || JSON.stringify(Object.keys(clocks)) !== JSON.stringify(SIX_CLOCKS)
    || !['observe', 'transport', 'inference', 'dispatch'].every(c => typeof clocks[c] === 'number'))
    return fail('normal run intervened or clocks missing', { ok, okLedger });

  // C1 · each detector stops the run with a needs-human card row. Command detectors judge at the command boundary
  // while the task is still active: the offending command is never admitted and freefall_stop is sent.
  type Case = { kind: string; plan?: readonly Cmd[]; banned?: string; arrange: (b: ReturnType<typeof supervisedBrain>) => void;
    stop: boolean; verify?: () => unknown };
  // A slow executor: the supervisor deadline expires while it works, and it applies its command one tick later
  // unless the run's signal cancelled it. Applications are stamped against session close.
  const applied: string[] = [];
  const started: string[] = [];
  const slowExecutor = (brain: ReturnType<typeof supervisedBrain>) => {
    activeTask(brain);
    let closed = false;
    const close = brain.session.close;
    brain.session.close = async () => { closed = true; return close(); };
    brain.session.execute = (command, signal) => new Promise((resolve, reject) => {
      started.push(String(command.line));
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      setImmediate(() => {
        brain.expire();
        setImmediate(() => {
          if (signal.aborted) return;
          applied.push(`${String(command.line)}@${closed ? 'after-close' : 'before-close'}`);
          resolve({ ok: true });
        });
      });
    });
  };
  const cases: Case[] = [
    { kind: 'repeat-frame', plan: repeatPlan, banned: 'repeat', arrange: activeTask, stop: true },
    { kind: 'out-of-target', plan: [cmd('click 12 34', 1), cmd('open Safari', 1)], banned: 'open Safari',
      arrange: activeTask, stop: true },
    { kind: 'unconfirmed-irreversible', plan: [cmd('click 12 34', 1), cmd('click submit', 1)], banned: 'click submit',
      arrange: activeTask, stop: true },
    // A confirm for another action does not approve a multi-word irreversible step.
    { kind: 'unconfirmed-irreversible', plan: [cmd('confirm click submit', 1), cmd('click "Delete account"', 1)],
      banned: 'click "Delete account"', arrange: activeTask, stop: true },
    // An action the supervisor cannot read, or one off the policy allowlist, is blocked, never delivered.
    { kind: 'unclassifiable', plan: [cmd('click 12 34', 1), cmd('42 click', 1)], banned: '42 click',
      arrange: activeTask, stop: true },
    { kind: 'unclassifiable', plan: [cmd('click 12 34', 1), cmd('frobnicate 12 34', 1)], banned: 'frobnicate 12 34',
      arrange: activeTask, stop: true },
    // The time limit cancels the execution itself: the slow executor applies nothing, before or after cleanup.
    { kind: 'time-limit', plan: [cmd('click 12 34', 1)], arrange: slowExecutor, stop: true,
      verify: () => applied.length || !started.length ? { applied, started } : undefined },
    { kind: 'time-limit', arrange: brain => {
      const client = brain.host.transport!();
      let first = true;
      brain.host.transport = () => ({ ...client, async callTool(name, args) {
        if (name === 'freefall_task_status' && first) {
          first = false;
          brain.advance(policy.run_time_max_ms + 1);
          await client.callTool(name, args);
          return { structuredContent: { task_id: 7, state: 'active' } };
        }
        return client.callTool(name, args);
      } });
    }, stop: true },
    // The supervisor deadline cuts a stalled hand call, not only the gaps between polls.
    { kind: 'time-limit', arrange: brain => stallOn(brain, 'freefall_task_status'), stop: true },
    { kind: 'time-limit', arrange: brain => stallOn(brain, 'bind'), stop: false },
  ];
  const stops: unknown[] = [];
  for (const [index, { kind, plan, banned, arrange, stop, verify }] of cases.entries()) {
    const caseRoot = join(root, `case-${index}`);
    const brain = supervisedBrain(caseRoot, plan);
    arrange(brain);
    const result = await invoke(brain.host, `Goal ${kind}`);
    const rows = readSupervisorLedger(caseRoot);
    const card = rows.find(r => r.type === 'computer-use.stop')?.card as Record<string, unknown> | undefined;
    const admitted = (result.evidence?.lines ?? []) as string[];
    const stopSent = brain.calls.some(c => c.name === 'freefall_stop');
    // The executor is the delivery side: a stopped command must never reach it (received count 0).
    const leaked = banned === 'repeat'
      ? admitted.length >= policy.repeat_frame_max || brain.executed.length >= policy.repeat_frame_max
      : banned !== undefined && (admitted.includes(banned) || brain.executed.includes(banned));
    stops.push({ kind, outcome: result.outcome, reason: result.evidence?.stopReason, card: card?.stopKind, stopSent, leaked,
      executed: brain.executed.length });
    if (result.outcome !== 'needs-human' || result.evidence?.stopReason !== `supervisor: ${kind}`
      || card?.kind !== 'needs-human' || card.stopKind !== kind
      || (kind === 'repeat-frame') !== (card.suggestion === 'layer-up') || stopSent !== stop || leaked || verify?.())
      return fail(`${kind} not stopped at the boundary`, { result, rows, stopSent, leaked, late: verify?.() });

    // E1 · the same pattern a second time is blocked before the hand binds a session.
    if (kind === 'repeat-frame') {
      const again = supervisedBrain(caseRoot, plan);
      const second = await invoke(again.host, `Goal ${kind}`);
      stops.push({ kind: 'immune', outcome: second.outcome, reason: second.evidence?.stopReason, calls: again.calls.length });
      if (second.outcome !== 'needs-human' || second.evidence?.stopReason !== 'supervisor: immune-preblock'
        || again.calls.length !== 0) return fail('immune memory did not pre-block', { second, calls: again.calls });
    }
  }
  ctx.recorder.event('rtcu-sup.stops', { stops });

  // E1 · supervisor fault → fail closed before the hand: an invalid policy, an unreadable root and an unwritable
  // ledger all end with zero hand calls (no bind, no tool call).
  mkdirSync(root, { recursive: true });
  const brokenPolicy = join(root, 'broken-policy.yaml');
  writeFileSync(brokenPolicy, 'supervisor: { repeat_frame_max: 0 }\n');
  const unpoliced = supervisedBrain(join(root, 'fault-policy'));
  unpoliced.host.supervisor!.policyFile = brokenPolicy;
  const noPolicy = await invoke(unpoliced.host, 'Fault policy');
  const rootIsFile = join(root, 'root-is-a-file');
  writeFileSync(rootIsFile, '');
  const unrooted = supervisedBrain(rootIsFile);
  const noRoot = await invoke(unrooted.host, 'Fault root');
  const unwritableRoot = join(root, 'ledger-unwritable');
  mkdirSync(unwritableRoot, { recursive: true });
  writeFileSync(join(unwritableRoot, 'computer-use'), '');
  const unwritable = supervisedBrain(unwritableRoot);
  const noLedger = await invoke(unwritable.host, 'Fault ledger');
  const faults = [[noPolicy, unpoliced], [noRoot, unrooted], [noLedger, unwritable]] as const;
  const seen = faults.map(([result, brain]) => [result.outcome, result.evidence?.stopReason, brain.calls.length]);
  ctx.recorder.event('rtcu-sup.fail-closed', { faults: seen });
  if (faults.some(([result, brain]) => result.outcome !== 'failed'
    || result.evidence?.stopReason !== 'supervisor failed' || brain.calls.length !== 0))
    return fail('supervisor fault did not fail closed before the hand', seen);

  // U1 · a synthetic repeat-frame run injected into a test-universe graph run.
  const universe = join(root, 'universe');
  const graphs = join(universe, 'graphs');
  mkdirSync(graphs, { recursive: true });
  writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
  const file = join(graphs, 'hand.yaml');
  writeFileSync(file, `apiVersion: elanous.dev/graph/v2
graph:
  id: rtcu-supervised
  version: 1.0.0
  layer: flow
  purpose: Supervised screen hand
entry: hand
terminal: [done, failed, needs-human]
nodes:
  - id: hand
    type: computer-use
    requires: computer-use.run@1
    with: { goal: Press the same button, target_app: FixtureApp, irreversible: [submit] }
edges:
  - from: hand
    on: outcome
    map: { done: done, failed: failed, needs-human: needs-human, rejected: failed }
`);
  const injected = supervisedBrain(universe, repeatPlan);
  const run = await runGraph(file, { quiet: true, deps: { root: universe,
    capabilityProviders: createComputerUseCapabilityRegistry(injected.host) } });
  const saved = readGraphRun(run.graphId, run.runId, universe);
  const row = JSON.parse(typeof saved.nodes[0]?.output === 'string' ? saved.nodes[0].output : '{}');
  const card = readSupervisorLedger(universe).find(r => r.type === 'computer-use.stop')?.card as Record<string, unknown> | undefined;
  const u1 = { status: saved.status, outcome: row.outcome, card: card?.stopKind, cardRun: card?.runId, runId: run.runId };
  ctx.recorder.event('rtcu-sup.universe', u1);
  if (row.outcome !== 'needs-human' || card?.stopKind !== 'repeat-frame' || card.runId !== run.runId)
    return fail('injected repeat run did not stop with a card', { u1, row });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-ELAN-SUPERVISOR',
  title: 'Supervisor elan stops runaway screen-hand runs with a needs-human card',
  run: runRtcuElanSupervisor,
}];
