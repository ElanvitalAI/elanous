import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { evaluateCountdown } from '../../scripts/release-loop/release-countdown.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { HOOK_IN_EVENT_TYPE } from '../graph-runner/graph-events.js';
import { listGraphRuns } from '../graph-runner/runner.js';
import type { ConditionProbes } from '../loops/trigger-conditions.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../loops/trigger-registry.js';
import { runWorkflowViaGraphToCompletion as runWorkflowToCompletion } from './wf-graph-native.js';
import { setWorkflowPin } from '../workflow-runtime/pin-data.js';
import type { DagNode, NodeOutput, WorkflowDefinition, WorkflowDeps } from '../workflow-runtime/types.js';
import { workflowPrerequisites } from './wf-graph-native.js';
import { MCP_IN_EVENT_TYPE, workflowGraphTriggerPlan, workflowSignalEventType } from './wf-graph-trigger-plan.js';
import { conditionTriggerDedupeKey, fireWorkflowConditionTrigger, fireWorkflowEventTrigger, fireWorkflowMcpTrigger,
  fireWorkflowReleaseReadyTrigger, fireWorkflowTimeTrigger, fireWorkflowWebhookTrigger, prepareWorkflowGraphTarget,
  timeTriggerDedupeKey, workflowTriggerTickRunGraph, type WorkflowGraphFire, type WorkflowGraphTarget } from './wf-graph-triggers.js';

// WF2G-EXECUTE slice 2 — each of the six trigger kinds (GRAPH-SCHEDULER §1-1) fires the projected workflow natively
// through the one entrance, once per dedupeKey, leaves a run record, and gives the executor's results and order.
// Fake deps only; every root lives in a temp universe.

let universe = '';
beforeEach(() => {
  universe = mkdtempSync(join(tmpdir(), 'wf2g-triggers-'));
  setElanousConfigDir(join(universe, 'config'));
});
afterEach(() => {
  resetElanousConfigDir();
  rmSync(universe, { recursive: true, force: true });
});

type BashFake = (body: string) => { stdout: string; exitCode: number };

function fakeDeps(bash: BashFake) {
  const calls: string[] = [];
  const deps: WorkflowDeps = {
    callLLM: async () => { throw new Error('no LLM in this universe'); },
    runBash: async body => {
      calls.push(body);
      await new Promise<void>(resolve => setImmediate(resolve));
      const { stdout, exitCode } = bash(body);
      return { stdout, stderr: '', exitCode };
    },
  };
  return { deps, calls };
}

/** Error handling in every case: `probe` fails, its on_error handler recovers, an all_done tail reports. */
const failingProbe: BashFake = body => ({ stdout: body, exitCode: body === 'probe' ? 1 : 0 });

function triggered(name: string, trigger: DagNode | undefined, report = 'report<$recover.output>'): WorkflowDefinition {
  const after = trigger ? { depends_on: [trigger.id] } : {};
  return { name, description: name, nodes: [
    ...(trigger ? [trigger] : []),
    { id: 'probe', bash: 'probe', on_error: 'recover', ...after },
    { id: 'recover', bash: 'recover<$probe.output>' },
    { id: 'report', bash: report, depends_on: ['recover'], trigger_rule: 'all_done' },
  ] };
}

function target(workflow: WorkflowDefinition, bash: BashFake = failingProbe, graphSide?: { mcp?: boolean }) {
  const fake = fakeDeps(bash);
  const root = join(universe, 'state');
  const prepared = prepareWorkflowGraphTarget({ workflow, graphDir: join(universe, 'graphs', workflow.name), deps: fake.deps,
    artifactsDir: join(universe, 'artifacts'), registryRoot: root, stateRoot: root, ...(graphSide ? { graphSide } : {}) });
  return { target: prepared, calls: fake.calls, bash };
}

const comparable = (outputs: Record<string, NodeOutput>) => Object.fromEntries(Object.entries(outputs)
  .map(([id, out]) => [id, { ok: out.ok, output: out.output, error: out.error }]).sort(([a], [b]) => String(a).localeCompare(String(b))));

/** The fired native run must equal the compatibility executor run with the same trigger arguments. */
async function expectMatchesExecutor(fire: WorkflowGraphFire, workflow: WorkflowDefinition, bash: BashFake, nativeCalls: readonly string[]) {
  const legacyDeps = fakeDeps(bash);
  const legacy = await runWorkflowToCompletion({ workflow, arguments: fire.arguments, artifactsDir: join(universe, 'legacy') }, legacyDeps.deps);
  const legacyOrder = legacy.events.flatMap(event => event.type === 'node_start' || event.type === 'node_skipped' ? [event.nodeId] : []);
  expect(fire.run).toBeDefined();
  expect(fire.run!.ok).toBe(legacy.ok);
  expect(comparable(fire.run!.outputs)).toEqual(comparable(legacy.outputs));
  expect(fire.run!.dispatchOrder).toEqual(legacyOrder);
  expect(nativeCalls).toEqual(legacyDeps.calls);
  expect(fire.run!.outputs.probe?.ok).toBe(false);
  expect(fire.run!.outputs.recover?.ok).toBe(true);
  return legacy;
}

/** The run record: one graph run ledger entry for the projected graph, and the dispatch binding of this dedupeKey. */
function expectRunRecord(t: WorkflowGraphTarget, fire: WorkflowGraphFire, triggerPrefix: string, fanOutBranchRuns: readonly string[] = []) {
  const graphId = t.graph.template.graphId;
  const runs = listGraphRuns(t.stateRoot).runs.filter(run => run.graphId === graphId);
  // One trigger run; a concurrent workflow adds one child ledger per fan-out branch, nothing else.
  expect(runs.filter(run => run.runId === fire.runId)).toHaveLength(1);
  expect(runs.filter(run => run.runId !== fire.runId)).toHaveLength(fanOutBranchRuns.length);
  expect(runs.find(run => run.runId === fire.runId)!.status).toBe('done');
  expect(existsSync(join(t.stateRoot, 'graph-runs', graphId, `${fire.runId}.json`))).toBe(true);
  const db = new Database(join(t.registryRoot, 'graph-trigger-registry.db'), { readonly: true });
  try {
    const rows = db.query('SELECT trigger_id AS triggerId, run_id AS runId FROM graph_trigger_dispatch_leases WHERE dedupe_key = ?')
      .all(fire.dedupeKey) as { triggerId: string; runId: string }[];
    expect(rows).toEqual([{ triggerId: expect.stringMatching(new RegExp(`^${triggerPrefix}`)), runId: fire.runId! }]);
  } finally { db.close(); }
}

function tickDeps(t: WorkflowGraphTarget, clock: () => Date, probes?: ConditionProbes): TriggerTickDeps {
  return { now: clock, runGraph: workflowTriggerTickRunGraph(t), vars: { seatState: t.stateRoot, stateRoot: t.stateRoot },
    postCard: async () => 'sim-card', scheduleAction: async () => {}, ...(probes ? { probes } : {}) };
}

function decl(t: WorkflowGraphTarget, trigger: Pick<TriggerDecl, 'cron' | 'timeZone' | 'condition'>): TriggerDecl {
  // 출처: src/graph-runner/graph-events.test.ts 조건 장면의 등록부 선언 관례(#40187) — goal 30분 · 1회 시도 · 60초 백오프 · stale 30분
  return { graphId: t.graph.template.graphId, file: t.graphPath, owner: 'SIM', ...trigger,
    goal: { kind: 'ledger-line', path: '{stateRoot}/absent', contains: 'done' }, goalDeadlineMin: 30,
    // 출처: src/graph-runner/graph-events.test.ts 조건 장면(#40187) — 재시도 없음
    maxAttempts: 1, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30 };
}

test('plan: workflow trigger nodes become loop.trigger declarations in the native graph YAML', () => {
  const workflow: WorkflowDefinition = { name: 'plan', description: 'plan', nodes: [
    { id: 'clock', scheduleTrigger: { type: 'cron', cron: '0 9 * * *', timezone: 'UTC' } },
    { id: 'tick', scheduleTrigger: { type: 'interval', interval: 60_000 } },
    { id: 'hook', webhookTrigger: { method: 'POST', path: '/ci' } },
    { id: 'chat', discordTrigger: { kind: 'message' } },
    { id: 'tg', telegramTrigger: { kind: 'command', command: 'go' } },
    { id: 'manual', manualTrigger: {} },
    { id: 'work', bash: 'work', depends_on: ['clock', 'tick', 'hook', 'chat', 'tg', 'manual'], trigger_rule: 'one_success' },
  ] };
  const plan = workflowGraphTriggerPlan(workflow, { mcp: true });
  expect(plan.cron).toBe('0 9 * * *');
  expect(plan.timeZone).toBe('UTC');
  expect(plan.events).toEqual([HOOK_IN_EVENT_TYPE, workflowSignalEventType('discord'), workflowSignalEventType('telegram'), MCP_IN_EVENT_TYPE]);
  expect(plan.sources.map(source => [source.kind, source.nodeId ?? null])).toEqual([
    ['time', 'clock'], ['webhook', 'hook'], ['event', 'chat'], ['event', 'tg'], ['mcp', null]]);
  expect(plan.unmapped.map(entry => entry.nodeId)).toEqual(['tick']);
  const { target: t } = target(workflow, body => ({ stdout: body, exitCode: 0 }), { mcp: true });
  const yaml = parseYaml(readFileSync(t.graphPath, 'utf8')) as { loop?: { trigger?: { cron?: string; events?: string[] } } };
  expect(yaml.loop?.trigger).toEqual({ cron: '0 9 * * *', events: [...plan.events] });
  // A workflow without trigger nodes keeps the slice-1 graph shape: no loop header.
  const { target: bare } = target(triggered('bare', undefined));
  expect((parseYaml(readFileSync(bare.graphPath, 'utf8')) as { loop?: unknown }).loop).toBeUndefined();
});

test('① time: a due cron window of the schedule trigger runs the workflow once through the registry tick', async () => {
  const workflow = triggered('timed', { id: 'clock', scheduleTrigger: { type: 'cron', cron: '0 9 * * *', timezone: 'UTC' } });
  const { target: t, calls, bash } = target(workflow);
  const clock = new Date('2026-12-01T09:00:30Z');
  const db = openTriggerRegistry(t.stateRoot);
  try {
    registerTrigger(db, decl(t, { cron: t.graph.triggers.cron!, timeZone: t.graph.triggers.timeZone! }), { now: clock });
    const first = await tickTriggers(db, tickDeps(t, () => clock));
    expect(first.find(event => event.event === 'fired')).toBeDefined();
    const second = await tickTriggers(db, tickDeps(t, () => clock));
    expect(second.find(event => event.event === 'fired')).toBeUndefined();
    const fire = listFires(db, t.graph.template.graphId).find(row => row.window === '2026-12-01T09:00:00.000Z');
    expect(fire?.status).toBe('dispatched');
    // The same window fired again (a second door) is the same run: the dedupeKey folds it.
    const callsBefore = calls.length;
    const again = await fireWorkflowTimeTrigger(t, { window: '2026-12-01T09:00:00.000Z' });
    expect(again.disposition).toBe('duplicate');
    expect(again.runId).toBe(fire!.runId!);
    expect(again.dedupeKey).toBe(timeTriggerDedupeKey(t.graph.template.graphId, '2026-12-01T09:00:00.000Z'));
    expect(calls.length).toBe(callsBefore);
    expect(again.run?.dispatchOrder).toEqual([]);
    expectRunRecord(t, again, 'time:');
    // Results and order (the run's path through the workflow nodes) equal the executor given the same schedule arguments.
    expect(JSON.parse(again.arguments)).toMatchObject({ nodeId: 'clock', trigger: { kind: 'schedule', window: '2026-12-01T09:00:00.000Z' } });
    const legacy = await runWorkflowToCompletion({ workflow, arguments: again.arguments, artifactsDir: join(universe, 'legacy') }, fakeDeps(bash).deps);
    expect(comparable(again.run!.outputs)).toEqual(comparable(legacy.outputs));
    expect(again.run?.state.path.filter(id => Object.hasOwn(t.graph.recipes, id)))
      .toEqual(legacy.events.flatMap(event => event.type === 'node_start' || event.type === 'node_skipped' ? [event.nodeId] : []));
  } finally { db.close(); }
});

test('① time: a direct window fire matches the executor results and order', async () => {
  const workflow = triggered('timed-direct', { id: 'clock', scheduleTrigger: { type: 'cron', cron: '30 4 * * *', timezone: 'UTC' } });
  const { target: t, calls, bash } = target(workflow);
  const fire = await fireWorkflowTimeTrigger(t, { window: '2026-12-01T04:30:00.000Z' });
  expect(fire.disposition).toBe('started');
  await expectMatchesExecutor(fire, workflow, bash, calls);
  expectRunRecord(t, fire, 'time:');
});

test('② event signal: a declared discord event runs the workflow once; the same signature window is a duplicate', async () => {
  const workflow = triggered('signal', { id: 'chat', discordTrigger: { kind: 'message' } });
  const { target: t, calls, bash } = target(workflow);
  const event = { type: workflowSignalEventType('discord'), signature: 'msg-9001', windowStart: '2026-12-01T09:00:00.000Z',
    at: '2026-12-01T09:00:05.000Z', payload: { content: 'deploy', author: 'op' } };
  const fire = await fireWorkflowEventTrigger(t, event);
  expect(fire.disposition).toBe('started');
  expect(fire.dedupeKey).toBe(`event:${t.graph.template.graphId}:msg-9001:2026-12-01T09:00:00.000Z`);
  await expectMatchesExecutor(fire, workflow, bash, calls);
  const callsBefore = calls.length;
  const dup = await fireWorkflowEventTrigger(t, event);
  expect(dup.disposition).toBe('duplicate');
  expect(dup.runId).toBe(fire.runId!);
  expect(calls.length).toBe(callsBefore);
  expectRunRecord(t, fire, 'event:');
  // An event type the projection did not declare never starts the graph.
  const ignored = await fireWorkflowEventTrigger(t, { ...event, type: workflowSignalEventType('telegram'), signature: 'other' });
  expect(ignored.disposition).toBe('ignored');
});

test('③ condition: a predicate edge runs the workflow once through the registry tick; a recheck does not refire', async () => {
  const workflow = triggered('conditioned', { id: 'start', manualTrigger: {} });
  const { target: t, calls, bash } = target(workflow);
  let clock = new Date('2026-12-01T09:00:00Z');
  let met = false;
  const probes: ConditionProbes = {
    now: () => clock, watch: async () => met ? 'ready' : null, mtimeMs: () => null,
    readJson: () => undefined, readLines: () => [], cells: async () => [], idleSeats: async () => [],
    landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
  };
  const predicate = { kind: 'watch' as const, watch: 'pr-merged:42' };
  const db = openTriggerRegistry(t.stateRoot);
  try {
    // 출처: src/graph-runner/graph-events.test.ts 조건 장면(#40187) — 만료는 등록 시각 + 1시간(장면 끝보다 뒤)
    const lapse = new Date(clock.getTime() + 3_600_000).toISOString();
    // 출처: src/graph-runner/graph-events.test.ts 조건 장면(#40187) — 1분 재평가 · 쿨다운 없음
    registerTrigger(db, decl(t, { condition: { predicate, edgeRecheckMin: 1, expiresAt: lapse, cooldownMin: 0, onMaxWait: 'card' } }), { now: clock });
    await tickTriggers(db, tickDeps(t, () => clock, probes));
    expect(listGraphRuns(t.stateRoot).runs).toHaveLength(0);
    met = true;
    clock = new Date('2026-12-01T09:02:00Z');
    await tickTriggers(db, tickDeps(t, () => clock, probes));
    clock = new Date('2026-12-01T09:04:00Z');
    await tickTriggers(db, tickDeps(t, () => clock, probes));
    const fires = listFires(db, t.graph.template.graphId);
    expect(fires).toHaveLength(1);
    const window = fires[0]!.window;
    expect(window).toBe('2026-12-01T09:02:00.000Z');
    const callsBefore = calls.length;
    const again = await fireWorkflowConditionTrigger(t, { predicate, window });
    expect(again.disposition).toBe('duplicate');
    expect(again.runId).toBe(fires[0]!.runId!);
    expect(again.dedupeKey).toBe(conditionTriggerDedupeKey(t.graph.template.graphId, predicate, window));
    expect(calls.length).toBe(callsBefore);
    expectRunRecord(t, again, 'cond:');
    const legacy = await runWorkflowToCompletion({ workflow, arguments: again.arguments, artifactsDir: join(universe, 'legacy') }, fakeDeps(bash).deps);
    expect(comparable(again.run!.outputs)).toEqual(comparable(legacy.outputs));
  } finally { db.close(); }
});

test('④ webhook: a verified HOOK-IN envelope runs the workflow once with the body visible to the webhook node', async () => {
  const workflow = triggered('hooked', { id: 'hook', webhookTrigger: { method: 'POST', path: '/ci' } }, 'report<$hook.output.body.status>');
  const { target: t, calls, bash } = target(workflow);
  const envelope = { hookName: 'ci', nonce: 'nonce-000001', at: '2026-12-01T09:00:00.000Z', body: { status: 'green' }, danger: 'read' as const };
  const fire = await fireWorkflowWebhookTrigger(t, envelope);
  expect(fire.disposition).toBe('started');
  expect(fire.dedupeKey).toBe('hook:ci:nonce-000001');
  await expectMatchesExecutor(fire, workflow, bash, calls);
  expect(fire.run!.outputs.report?.output).toBe('report<green>');
  const callsBefore = calls.length;
  const replay = await fireWorkflowWebhookTrigger(t, envelope);
  expect(replay.disposition).toBe('duplicate');
  expect(replay.runId).toBe(fire.runId!);
  expect(calls.length).toBe(callsBefore);
  expectRunRecord(t, fire, 'event:');
});

test('⑤ MCP (graph-side only): an mcp.in tool call runs the workflow once; a graph without the declaration ignores it', async () => {
  const workflow = triggered('mcp-fired', { id: 'start', manualTrigger: {} });
  const call = { server: 'elanous', id: 'call-7', tool: 'run_workflow', at: '2026-12-01T09:00:00.000Z', arguments: { topic: 'x' } };
  const undeclared = target(workflow);
  expect((await fireWorkflowMcpTrigger(undeclared.target, call)).disposition).toBe('ignored');
  expect(undeclared.calls).toEqual([]);
  const { target: t, calls, bash } = target(workflow, failingProbe, { mcp: true });
  const fire = await fireWorkflowMcpTrigger(t, call);
  expect(fire.disposition).toBe('started');
  expect(fire.dedupeKey).toBe('mcp:elanous:call-7');
  await expectMatchesExecutor(fire, workflow, bash, calls);
  const callsBefore = calls.length;
  const dup = await fireWorkflowMcpTrigger(t, call);
  expect(dup.disposition).toBe('duplicate');
  expect(dup.runId).toBe(fire.runId!);
  expect(calls.length).toBe(callsBefore);
  expectRunRecord(t, fire, 'event:');
});

test('⑥ release-ready: a held countdown does not fire; GO runs the workflow once per version and stage', async () => {
  const workflow = triggered('release-armed', { id: 'start', manualTrigger: {} });
  const { target: t, calls, bash } = target(workflow);
  const held = await fireWorkflowReleaseReadyTrigger(t, { version: '0.4.2',
    verdict: evaluateCountdown('cut', { schedule: { present: false, exempt: false }, baseSha: { expected: 'abc', actual: 'abc' } }) });
  expect(held.disposition).toBe('held');
  expect(held.holds).toEqual(['SCHEDULE_MISSING']);
  expect(listGraphRuns(t.stateRoot).runs).toHaveLength(0);
  const go = evaluateCountdown('cut', { schedule: { present: true, exempt: false }, baseSha: { expected: 'abc', actual: 'abc' } });
  expect(go.go).toBe(true);
  const fire = await fireWorkflowReleaseReadyTrigger(t, { version: '0.4.2', verdict: go });
  expect(fire.disposition).toBe('started');
  expect(fire.dedupeKey).toBe('release:0.4.2:cut');
  await expectMatchesExecutor(fire, workflow, bash, calls);
  const callsBefore = calls.length;
  const dup = await fireWorkflowReleaseReadyTrigger(t, { version: '0.4.2', verdict: go });
  expect(dup.disposition).toBe('duplicate');
  expect(dup.runId).toBe(fire.runId!);
  expect(calls.length).toBe(callsBefore);
  expectRunRecord(t, fire, 'release:');
});

test('a triggered concurrent workflow with a pin keeps executor results under fan-out', async () => {
  const workflow: WorkflowDefinition = { name: 'fan-pinned', description: 'fan-pinned', nodes: [
    { id: 'chat', discordTrigger: { kind: 'mention' } },
    { id: 'left', bash: 'L', depends_on: ['chat'] },
    { id: 'right', bash: 'R', depends_on: ['chat'] },
    { id: 'join', bash: 'J<$left.output|$right.output>', depends_on: ['left', 'right'] },
  // 출처: 내부 문서 `RFC-graph-workflow-unification-2026-10-08` — workflow concurrency 1~8 (fan width 2).
  ], concurrency: 2 };
  expect(setWorkflowPin(workflow.name, 'right', 'frozen').ok).toBe(true);
  const ok: BashFake = body => ({ stdout: body, exitCode: 0 });
  const { target: t, calls } = target(workflow, ok);
  const fire = await fireWorkflowEventTrigger(t, { type: workflowSignalEventType('discord'), signature: 'm-1',
    windowStart: '2026-12-01T09:00:00.000Z', at: '2026-12-01T09:00:01.000Z', payload: { content: 'hi' } });
  expect(fire.disposition).toBe('started');
  const legacyDeps = fakeDeps(ok);
  const legacy = await runWorkflowToCompletion({ workflow, arguments: fire.arguments, artifactsDir: join(universe, 'legacy') }, legacyDeps.deps);
  expect(comparable(fire.run!.outputs)).toEqual(comparable(legacy.outputs));
  expect(fire.run!.outputs.join?.output).toBe('J<L|frozen>');
  expect(calls.sort()).toEqual(legacyDeps.calls.sort());
  const prerequisites = workflowPrerequisites(workflow);
  const seen = new Set<string>();
  for (const id of fire.run!.dispatchOrder) {
    expect((prerequisites.get(id) ?? []).every(dep => seen.has(dep))).toBe(true);
    seen.add(id);
  }
  expect(seen.size).toBe(workflow.nodes.length);
  expectRunRecord(t, fire, 'event:', ['left', 'right']);
});
