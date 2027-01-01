import { describe, expect, test } from 'bun:test';
import { classifyPlayOutput, createFakeClock, createSimWorld } from './sim-world.js';
import { loadWeavePlayPolicy } from './policy.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playWeave } from './play.js';
import { readWeavePack } from '../../ux-sim/simkit/weave-pack.js';
import { createFakeWorld } from '../../ux-sim/simkit/fake-world.js';
import { createFakeHarness } from '../../playground-scenario/fake-harness.js';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { executeGraphToolNode } from '../../graph-runner/tool-node.js';

test('graph build scene resolves and runs through both sim engines', async () => {
  const result = await runSimKit({ ref: 'graph/GRAPH-BUILD-SIM-DEVICE', seeds: [1], engine: 'both', isolate: 'inline' });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.runs).toBe(1);
  expect(result.receipt.totals.pass).toBe(1);
  expect(result.receipt.runs[0].verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
}, 120_000);

const policy = loadWeavePlayPolicy();
const world = (set: Parameters<typeof createSimWorld>[0]['set']) => createSimWorld({ set, policy, clock: createFakeClock(policy.sim.defaultClock), contracts: [] });

test('tool execution uses node and kind stubs in the shared fake world', async () => {
  const w = world({ name: 'tool', stubs: { node: { result: 'node answer' }, 'tool:example': { result: 'kind answer' } } });
  const entry = { graph: 'workflow' as const, kind: 'example', description: 'example', core: false, run: { bash: 'echo ignored' } };
  const run = (nodeId: string) => executeGraphToolNode({ entry, nodeId, nodeInput: {}, nodeSecrets: {}, root: '', artifactsDir: '', deps: w.deps.toolNode });
  expect(await run('node')).toMatchObject({ ok: true, result: 'node answer' });
  expect(await run('other')).toMatchObject({ ok: true, result: 'kind answer' });
  expect(w.calls.map(c => [c.nodeId, c.key, c.answer])).toEqual([['node', 'tool:example', 'stub'], ['other', 'tool:example', 'stub']]);
});

describe('sim world', () => {
  test('playground fake records interactions in order and follows a replaced event log', () => {
    const { harness, state } = createFakeHarness();
    harness.setTheme('night');
    harness.dismiss();
    expect(state.events).toEqual([{ type: 'theme', name: 'night' }, { type: 'dismiss', id: null }]);
    state.events = [];
    harness.setTheme('day');
    expect(state.events).toEqual([{ type: 'theme', name: 'day' }]);
    expect(state.theme).toBe('day');
  });
  test('shared fake world selects node before contract and isolates failure counters', () => {
    const set = { stubs: { node: { result: 0 }, 'cap@1': { result: 7 } }, failFirst: { node: 1, 'cap@1': 2 } };
    const first = createFakeWorld(set);
    const second = createFakeWorld(set);
    expect(first.stubFor('node', 'cap@1')).toEqual({ result: 0 });
    expect(first.stubFor('other', 'cap@1')).toEqual({ result: 7 });
    expect(first.stubFor('missing')).toBeUndefined();
    expect(first.failFirst('node', 'cap@1')).toBe(true);
    expect(first.failFirst('node', 'cap@1')).toBe(false);
    expect(first.failFirst('other', 'cap@1')).toBe(true);
    expect(first.failFirst('other', 'cap@1')).toBe(true);
    expect(first.failFirst('other', 'cap@1')).toBe(false);
    expect(second.failFirst('node', 'cap@1')).toBe(true);
    expect(createFakeWorld({ failFirst: { node: 0 } }).failFirst('node')).toBe(false);
  });
  test('DSP supply refill uses fake boundaries and preserves the pinned message', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsp-play-test-'));
    try {
      const pack = readWeavePack(join(import.meta.dir, '../../ux-sim/worlds/packs/graph/weave-play-set.yaml'));
      const result = await playWeave({ ...pack, root, universe: 'sim' });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error);
      expect(result.play.status).toBe('done');
      expect(result.play.steps.filter(s => s.type === 'node-enter').map(s => s.node)).toEqual(['supply-watermark', 'supply-refill', 'done']);
      expect(result.play.outputs.map(o => [o.node, o.contract, o.kind, o.body])).toEqual([['supply-refill', 'notify.channel@1', 'message', 'READY-1']]);
      expect(result.detail.calls.map(c => [c.nodeId, c.key, c.ok])).toEqual([['supply-watermark', 'extract.item@1', true], ['supply-refill', 'notify.channel@1', true]]);
      expect(result.play.costUsd).toBe(0);
      expect(result.play.llmCalls.live).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('cmd recipes answer as the running node: stub · failFirst · fake-clock timeout · no process', async () => {
    const w = world({ name: 's', stubs: { build: { result: { artifact: 'a.txt' } }, slow: { delayMs: policy.sim.nodeTimeoutMs + 1 } }, failFirst: { flaky: 1 } });
    const run = w.deps.runBash!;
    w.enterNode('build');
    const built = await run('make all', {});
    expect(built.exitCode).toBe(0);
    expect(JSON.parse(built.stdout).result).toEqual({ artifact: 'a.txt' });
    w.enterNode('flaky');
    expect((await run('curl x', {})).exitCode).toBe(1);
    expect((await run('curl x', {})).exitCode).toBe(0);
    w.enterNode('slow');
    const t0 = w.clock.nowMs();
    expect((await run('sleep 100', {})).exitCode).toBe(124);
    expect(w.clock.nowMs() - t0).toBe(policy.sim.nodeTimeoutMs);
    expect(w.calls.map(c => [c.nodeId, c.answer])).toEqual([['build', 'stub'], ['flaky', 'fail-first'], ['flaky', 'echo'], ['slow', 'timeout']]);
  });

  test('configured Elan and organ handler stubs preserve their results', async () => {
    for (const name of ['elan-unit', 'organ-unit']) {
      const w = world({ name: 's', stubs: { n: { result: { value: 'node-result' } }, [`handler:${name}`]: { result: { value: 'handler-result' } } } });
      const handler = w.deps.inProcessHandlers![name]!;
      const context = { graphId: 'g', runId: 'r', nodeId: 'n', input: {}, outputs: {} };
      expect(await handler(context)).toMatchObject({ ok: true, outcome: 'done', result: { value: 'node-result' } });
      expect(await handler({ ...context, nodeId: 'other' })).toMatchObject({ ok: true, outcome: 'done', result: { value: 'handler-result' } });
    }
  });

  test('configured Elan and organ stubs retain failures and timeout behavior', async () => {
    for (const name of ['elan-unit', 'organ-unit']) {
      const context = { graphId: 'g', runId: 'r', nodeId: 'n', input: {}, outputs: {} };
      const flaky = world({ name: 's', stubs: { n: { result: 0 } }, failFirst: { n: 1 } });
      const handler = flaky.deps.inProcessHandlers![name]!;
      expect(await handler(context)).toMatchObject({ ok: false, outcome: 'fail' });
      expect(await handler(context)).toMatchObject({ ok: true, outcome: 'done', result: 0 });
      const slow = world({ name: 's', stubs: { n: { delayMs: policy.sim.nodeTimeoutMs + 1 } } });
      expect(await slow.deps.inProcessHandlers![name]!(context)).toMatchObject({ ok: false, outcome: 'fail' });
      expect(slow.calls[0]?.answer).toBe('timeout');
      const failed = world({ name: 's', stubs: { n: { ok: false, result: '' } } });
      expect(await failed.deps.inProcessHandlers![name]!(context)).toMatchObject({ ok: false, outcome: 'fail', result: '' });
    }
  });

  test('unconnected Elan and organ previews fail rather than report success', async () => {
    for (const name of ['elan-unit', 'organ-unit']) {
      const w = world({ name: 's' });
      const result = await w.deps.inProcessHandlers![name]!({ graphId: 'g', runId: 'r', nodeId: 'n', input: {}, outputs: {} });
      expect(result.ok).toBe(false);
      expect(result.outcome).toBe('failed');
      expect(w.calls[0]?.ok).toBe(false);
    }
  });

  test('outputs are shaped by what was sent', () => {
    const max = policy.sim.outputBodyMax;
    expect(classifyPlayOutput('n', 'c@1', { html: '<div>x</div>' }, max).kind).toBe('web');
    expect(classifyPlayOutput('n', 'c@1', { stdout: '\u001b[32mok\u001b[0m' }, max)).toMatchObject({ kind: 'terminal', body: 'ok' });
    expect(classifyPlayOutput('n', 'c@1', { artifact: 'out/poster.png' }, max).kind).toBe('design');
    expect(classifyPlayOutput('n', 'c@1', { text: 'hi' }, max).kind).toBe('message');
    expect(classifyPlayOutput('n', 'c@1', { n: 1 }, max).kind).toBe('json');
  });
});

test('grid: a boundary on the selected slow device advances only the fake clock', async () => {
  const w = world({ name: 'grid', grid: { worker: { state: 'slow', latencyMs: policy.sim.stepMs } } });
  w.enterNode('work');
  const start = w.clock.nowMs();
  await w.deps.runBash!('work', {});
  expect(w.clock.nowMs() - start).toBe(policy.sim.stepMs);
});

test('grid: a lost Pod releases capacity and the next attempt uses the healthy VM', async () => {
  const w = world({ name: 'grid', grid: { pod: { kind: 'pod', state: 'reclaimed' }, vm: { kind: 'vm', state: 'up' } } });
  w.enterNode('work');
  const first = await w.deps.runBash!('work', {});
  expect(JSON.parse(first.stdout).outcome).toBe('rework');
  expect(w.calls).toHaveLength(0);
  expect((await w.deps.runBash!('work', {})).exitCode).toBe(0);
  expect(w.calls).toHaveLength(1);
  expect(w.grid?.snapshot()).toMatchObject({
    activeLeases: 0, costUsd: 0,
    events: [
      { device: 'pod', phase: 'leased' },
      { device: 'pod', phase: 'pod-death' },
      { device: 'pod', phase: 'released' },
      { device: 'vm', phase: 'leased' },
      { device: 'vm', phase: 'released' },
    ],
  });
});
