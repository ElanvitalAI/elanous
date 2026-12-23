import { describe, expect, test } from 'bun:test';
import { classifyPlayOutput, createFakeClock, createSimWorld } from './sim-world.js';
import { loadWeavePlayPolicy } from './policy.js';

const policy = loadWeavePlayPolicy();
const world = (set: Parameters<typeof createSimWorld>[0]['set']) => createSimWorld({ set, policy, clock: createFakeClock(policy.sim.defaultClock), contracts: [] });

describe('sim world', () => {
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
