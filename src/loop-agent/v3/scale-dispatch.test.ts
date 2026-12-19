// JUDGE-SCALE-OUT-WIRE — the dispatch node over its deps (persisted state across wakes · worker_hosts registration · one L0 card
// per budget episode · work sources) and the shared door's body walk. Literal expectations · neutral host names.
import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { lintAgentDir } from './agent-yaml.js';
import { KIND_RUNNERS, runAgentBody } from './kind-runners.js';
import { breakerProbeFor, capsuleBreakerProbe, gateOpenPrHeads, guardianBudgetGate, judgeQueueItems, reviewWaitItems, scaleDispatchOnce, scaleLine, withReviewSlots, type ScaleDispatchDeps } from './scale-dispatch.js';
import { createLiveCapsuleDoorRunner, type CapsuleDoorRunnerContext } from '../../kit/loop-scale-out/capsule-executor.js';
import { loadPipelineContract } from '../../kit/pipeline/live.js';
import { runTick, type ButlerPorts } from '../../judge-butler/body.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import type { ScaleL0Card } from '../../kit/loop-scale-out/index.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

const REPO = resolve(import.meta.dir, '../../..');
const agent = (id: string) => lintAgentDir(join(REPO, 'graphs', 'loop-agents', id), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled!;
const T0 = Date.parse('2026-12-01T09:00:00.000Z');

function deps(over: Partial<ScaleDispatchDeps> & Pick<ScaleDispatchDeps, 'registry' | 'nowMs'>): ScaleDispatchDeps {
  return {
    agent: agent('judge-butler'), incoming: () => [], hosts: () => [{ name: 'sim-host-a', freeSlots: 4, healthy: true }, { name: 'sim-host-b', freeSlots: 4, healthy: true }],
    budgetGate: { authorize: () => ({ ok: true }) }, supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {}, ...over,
  };
}

test('judgeQueueItems: sign/missing/security rows → judge-candidate/e4-run/security-review · entry time stands in for the head', () => {
  const items = judgeQueueItems({ scaleQueue: [
    { cell: 'CELL-A', reason: 'sign', since: '2026-12-01T08:50:00.000Z' },
    { cell: 'CELL-B', reason: 'missing', since: '2026-12-01T08:55:00.000Z', evidenceCommandPresent: true },
    { cell: 'CELL-C', reason: 'security', since: '2026-12-01T08:58:00.000Z' },
    { cell: 'CELL-D', reason: 'other' },
  ] }, T0, 120_000);
  expect(items.map((i) => [i.cell, i.kind, i.enqueuedAtMs, i.estDurationMs])).toEqual([
    ['CELL-A', 'judge-candidate', Date.parse('2026-12-01T08:50:00.000Z'), 120_000],
    ['CELL-B', 'e4-run', Date.parse('2026-12-01T08:55:00.000Z'), 120_000],
    ['CELL-C', 'security-review', Date.parse('2026-12-01T08:58:00.000Z'), 120_000],
  ]);
  expect(items[0]!.head).toBe(Date.parse('2026-12-01T08:50:00.000Z').toString(16).padStart(12, '0'));
  expect(judgeQueueItems(null, T0, 1)).toEqual([]);
});

test('judge queue dispatch retains the bound PR and landed head', () => {
  const items = judgeQueueItems({ queue: [{ cell: 'CELL-A', reason: 'signable', since: '2026-12-01T08:49:00.000Z', pr: 42, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }] }, T0, 120_000);
  expect([items[0]?.pr, items[0]?.head]).toEqual([42, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);
  const enriched = judgeQueueItems({ queue: [{ cell: 'CELL-A', reason: 'signable' }], scaleQueue: [{ cell: 'CELL-A', reason: 'signable', pr: 42, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, { cell: 'CELL-A', reason: 'signable', pr: 43, head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }] }, T0, 120_000);
  expect(enriched.map(item => [item.pr, item.head, item.id])).toEqual([
    [42, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'CELL-A:judge-candidate:42:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    [43, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'CELL-A:judge-candidate:43:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'],
  ]);
});

test('judge tick carries bound merged PR facts into scale dispatch', async () => {
  const cell = { id: 'CELL-A', status: 'yellow', evidence: '#40494', title: '완료 경계 증거 명령: bun test src/loop-agent/v3/scale-dispatch.test.ts' };
  const facts = new Map([[40494, { pr: 40494, merged: true, landedHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', files: ['src/a.ts'], securityFindings: [], receipt: null, binding: { declared: ['CELL-A'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } }]]);
  const ports: ButlerPorts = { memory: fileMemory(mkdtempSync(join(tmpdir(), 'judge-scale-head-'))), merged: new Set([40494]), freshFacts: () => facts, readCell: () => cell, sign: () => {}, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
  const tick = await runTick({ now: new Date('2026-12-01T09:00:00Z'), version: '0.3.38', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
  const items = judgeQueueItems(tick, T0, 120_000);
  expect(items.map(item => [item.cell, item.pr, item.head])).toEqual([['CELL-A', 40494, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']]);
});

test('actual judge queue reasons dispatch signable work without bypassing human holds', () => {
  const items = judgeQueueItems({ queue: [
    { cell: 'CELL-A', reason: 'signable', since: '2026-12-01T08:49:00.000Z' },
    { cell: 'CELL-B', reason: 'missing', since: '2026-12-01T08:49:00.000Z' },
    { cell: 'CELL-C', reason: 'hold', since: '2026-12-01T08:49:00.000Z' },
    { cell: 'CELL-D', reason: 'veto', since: '2026-12-01T08:49:00.000Z' },
    { cell: 'CELL-E', reason: 'security-4', since: '2026-12-01T08:49:00.000Z' },
  ] }, T0, 120_000);
  expect(items.map(i => [i.cell, i.kind])).toEqual([['CELL-A', 'judge-candidate']]);
});

test('reviewWaitItems: PR@head → security-review with the PR number', () => {
  const [i] = reviewWaitItems([{ pr: 41000, head: 'abcdef0123456789', since: '2026-12-01T08:59:00.000Z' }], T0, 120_000);
  expect([i!.id, i!.kind, i!.pr, i!.cell]).toEqual(['PR#41000@abcdef012345', 'security-review', 41000, 'PR-41000']);
});

test('two wakes share state through the table beside WorkerRegistryStore · hosts registered once · status line', () => {
  const registry = new WorkerRegistryStore(':memory:', () => new Date(T0));
  try {
    const items = judgeQueueItems({ queue: Array.from({ length: 12 }, (_, k) => ({ cell: `CELL-${k}`, reason: 'sign', since: '2026-12-01T08:51:00.000Z' })) }, T0, 120_000);
    const a = scaleDispatchOnce(deps({ registry, nowMs: T0, incoming: () => items }));
    expect([a.leased, a.hostsRegistered]).toEqual([8, ['sim-host-a', 'sim-host-b']]);
    expect([a.status.capsules, a.status.queued, a.status.byHost]).toEqual([8, 4, { 'sim-host-a': 4, 'sim-host-b': 4 }]);
    // a second wake (a new process) sees the same 8 leases and 4 waiting · the same items again coalesce · no host re-registered
    const b = scaleDispatchOnce(deps({ registry, nowMs: T0 + 5_000, incoming: () => items }));
    expect([b.leased, b.hostsRegistered, b.status.capsules, b.status.queued]).toEqual([0, [], 8, 4]);
    expect(scaleLine(b.status)).toBe('scale capsules 8/8 · hosts sim-host-a:4 sim-host-b:4 · queue 4 · oldest 9.1m / 10m');
  } finally { registry.close(); }
});

test('guardian budget rejects dispatch when its resource facts cannot be read', () => {
  const registry = new WorkerRegistryStore(':memory:', () => new Date(T0));
  try {
    const cards: ScaleL0Card[] = [];
    const items = judgeQueueItems({ queue: [{ cell: 'CELL-X', reason: 'signable', since: '2026-12-01T08:49:00.000Z' }] }, T0, 120_000);
    const budgetGate = guardianBudgetGate(() => { throw new Error('budget unavailable'); });
    const result = scaleDispatchOnce(deps({ registry, nowMs: T0, incoming: () => items, budgetGate, postCard: card => cards.push(card) }));
    expect([result.leased, result.status.queued, cards.map(card => card.reason)]).toEqual([0, 1, ['guardian-budget: unavailable']]);
  } finally { registry.close(); }
});

test('security capsule reserves a common review slot before work and releases it on failure', async () => {
  const events: string[] = [];
  const run = withReviewSlots({ run: async ctx => { events.push(`run:${ctx.invocation.env?.ELANOUS_REVIEW_SLOT_TOKEN}`); throw new Error('failed'); } }, {
    acquire: () => { events.push('acquire'); return { status: 'acquired', token: 'slot-1' }; },
    release: token => { events.push(`release:${token}`); },
  });
  const ctx = { lease: { item: { kind: 'security-review', pr: 123, head: 'abcdef0' } }, invocation: { env: {} } } as CapsuleDoorRunnerContext;
  await expect(run.run(ctx)).rejects.toThrow('failed');
  expect(events).toEqual(['acquire', 'run:slot-1', 'release:slot-1']);
});

test('security review door accepts only a reviewed result for the leased PR and head', async () => {
  const runner = createLiveCapsuleDoorRunner();
  const run = async (output: unknown) => runner.run({
    lease: { capsuleId: 'capsule-1', workerId: 'worker-1', paneId: 'pane-1', shardKey: '123:abcdef0123456789', generation: 1,
      host: 'sim-host-a', startedAtMs: 0, leaseExpiresAtMs: 120_000,
      item: { id: 'work-1', kind: 'security-review', cell: 'review-pr-123', pr: 123, head: 'abcdef0123456789', enqueuedAtMs: 0, estDurationMs: 60_000, estCostUsd: 0 } },
    invocation: { command: process.execPath, args: ['-e', `console.log(${JSON.stringify(JSON.stringify(output))})`], host: 'sim-host-a', workKind: 'security-review', door: 'self-review-remote' },
    signal: new AbortController().signal,
  } as CapsuleDoorRunnerContext);
  const good = await run({ pr: '123', headCommit: 'abcdef0123456789', reviewed: true, verdict: 'pass' });
  const stale = await run({ pr: '123', headCommit: 'fedcba9876543210', reviewed: true, verdict: 'pass' });
  const refused = await run({ pr: '123', headCommit: 'abcdef0123456789', reviewed: false, verdict: 'pass' });
  const wrongPr = await run({ pr: '124', headCommit: 'abcdef0123456789', reviewed: true, verdict: 'pass' });
  const missing = await run({ message: 'completed' });
  expect([good.ok, stale.ok, refused.ok, wrongPr.ok, missing.ok]).toEqual([true, false, false, false, false]);
});

test('security capsule does not run when review slots are exhausted', async () => {
  let called = false;
  const run = withReviewSlots({ run: async () => { called = true; return { ok: true, exitCode: 0, summary: 'pass' }; } }, {
    acquire: () => ({ status: 'denied', reason: 'cap' }), release: () => {},
  });
  const ctx = { lease: { item: { kind: 'security-review', pr: 123, head: 'abcdef0' } }, invocation: { env: {} } } as CapsuleDoorRunnerContext;
  const result = await run.run(ctx);
  expect([called, result.verdict]).toEqual([false, 'HOLD']);
});

test('budget refusal: 0 leased · one L0 card per episode (not per wake)', () => {
  const registry = new WorkerRegistryStore(':memory:', () => new Date(T0));
  try {
    const cards: ScaleL0Card[] = [];
    const items = judgeQueueItems({ queue: [{ cell: 'CELL-X', reason: 'sign', since: '2026-12-01T08:51:00.000Z' }] }, T0, 120_000);
    const refuse = { authorize: () => ({ ok: false as const, reason: 'guardian-budget: over cap' }) };
    const a = scaleDispatchOnce(deps({ registry, nowMs: T0, incoming: () => items, budgetGate: refuse, postCard: (c) => cards.push(c) }));
    const b = scaleDispatchOnce(deps({ registry, nowMs: T0 + 5_000, incoming: () => items, budgetGate: refuse, postCard: (c) => cards.push(c) }));
    expect([a.leased, b.leased, cards.length, cards[0]?.reason, b.status.queued]).toEqual([0, 0, 1, 'guardian-budget: over cap', 1]);
  } finally { registry.close(); }
});

test('Judge Butler dispatches aged judgment work through its runtime graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-scale-boundary-'));
  try {
    const home = join(root, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    const calls: number[] = [];
    const visited: string[][] = [];
    for (const ageMs of [600_000, 600_001]) {
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ queue: [
        { cell: 'CELL-A', reason: 'signable', since: new Date(T0 - ageMs).toISOString() },
      ] }));
      let count = 0;
      const result = await runAgentBody({ agentId: 'judge-butler', stateRoot: root, nowMs: T0, body: agent('judge-butler').body, runners: {
        ...KIND_RUNNERS,
        'judge-butler.tick': async () => ({ summary: null, text: 'tick' }),
        'yellow-green.judge': async () => ({ summary: null, text: 'judge' }),
        'loop-scale-out.dispatch': async () => { count++; return { summary: null, text: 'scale' }; },
        'risk-report.respond': async () => ({ summary: null, text: 'risk' }),
      } });
      calls.push(count);
      visited.push(result.runs.map(run => run.node));
    }
    expect(calls).toEqual([0, 1]);
    expect(visited).toEqual([
      // review-loop-recovery: the organ pass #46040 put between the judge and the readiness gate
      ['tick', 'yellow-green-judge', 'review-loop-recovery', 'scale-ready', 'risk-respond'],
      ['tick', 'yellow-green-judge', 'review-loop-recovery', 'scale-ready', 'scale', 'risk-respond'],
    ]);
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ queue: [] }));
    writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ capsules: 1, queued: 0 }));
    let recovered = 0;
    await runAgentBody({ agentId: 'judge-butler', stateRoot: root, nowMs: T0, body: agent('judge-butler').body, runners: {
      ...KIND_RUNNERS,
      'judge-butler.tick': async () => ({ summary: null, text: 'tick' }),
      'loop-scale-out.dispatch': async () => { recovered++; return { summary: null, text: 'scale' }; },
      'risk-report.respond': async () => ({ summary: null, text: 'risk' }),
    } });
    expect(recovered).toBe(1);
    writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ capsules: 0, queued: 0 }));
    writeFileSync(join(home, 'scale-dispatch-pending'), 'interrupted');
    await runAgentBody({ agentId: 'judge-butler', stateRoot: root, nowMs: T0, body: agent('judge-butler').body, runners: {
      ...KIND_RUNNERS,
      'judge-butler.tick': async () => ({ summary: null, text: 'tick' }),
      'loop-scale-out.dispatch': async () => { recovered++; return { summary: null, text: 'scale' }; },
      'risk-report.respond': async () => ({ summary: null, text: 'risk' }),
    } });
    expect(recovered).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the shared door walks past a failed entry node to the dispatch node and still reports the failure', async () => {
  const ran: string[] = [];
  const out = await runAgentBody({ agentId: 'judge-butler', stateRoot: '/nonexistent', body: agent('judge-butler').body, runners: {
    'judge-butler.tick': async () => { ran.push('tick'); throw new Error('tick failed'); },
    'loop-scale-out.dispatch': async ({ agentId }) => { ran.push(`scale:${agentId}`); return { summary: null, text: 'ok' }; },
  } });
  expect(ran).toEqual(['tick', 'scale:judge-butler']);
  expect([out.failed?.message, out.runs.map((r) => `${r.node}:${r.outcome}`)]).toEqual(['tick failed', ['tick:error', 'scale:ok']]);
});

describe('SCALE-POISON-PARK breaker (capsule_success_ratio_min acts)', () => {
  test('opens (probe 1) only when the window is full, ratio < min and the latest capsule failed · a success closes it', () => {
    expect(breakerProbeFor({ successRatio: 0.02, window: 50, failStreak: 3 }, 50, 0.8)).toBe(1);
    expect(breakerProbeFor({ successRatio: 0.02, window: 50, failStreak: 0 }, 50, 0.8)).toBeNull(); // the probe succeeded → full fan-out
    expect(breakerProbeFor({ successRatio: 0.9, window: 50, failStreak: 2 }, 50, 0.8)).toBeNull();
    expect(breakerProbeFor({ successRatio: 0, window: 10, failStreak: 10 }, 50, 0.8)).toBeNull(); // window not full yet
    expect(breakerProbeFor({ successRatio: null, window: 0, failStreak: 0 }, 50, 0.8)).toBeNull();
  });
});

describe('REVIEW-LOOP-SCALE-ORGANS-BUDGET breaker cool-down (half-open after a quiet window)', () => {
  const failing = { successRatio: 0, window: 20, failStreak: 20 };
  const last = Date.parse('2026-12-06T18:36:07Z');
  test('inside the cool-down the breaker stays open (probe 1)', () => {
    expect(breakerProbeFor(failing, 20, 0.8, { lastAtMs: last, nowMs: last + 30 * 60_000, coolDownMin: 240 })).toBe(1);
  });
  test('after the cool-down with no new counted capsule the breaker closes → the planner fans out again', () => {
    expect(breakerProbeFor(failing, 20, 0.8, { lastAtMs: last, nowMs: last + 241 * 60_000, coolDownMin: 240 })).toBeNull();
  });
  test('no cool-down given / unknown last time = the old behaviour', () => {
    expect(breakerProbeFor(failing, 20, 0.8)).toBe(1);
    expect(breakerProbeFor(failing, 20, 0.8, { lastAtMs: null, nowMs: last + 999 * 60_000, coolDownMin: 240 })).toBe(1);
  });
});

describe('REVIEW-LOOP-SCALE-ORGANS-BUDGET breaker through the real ledger (capsuleBreakerProbe · Terra #43807 r1)', () => {
  test('reads the newest COUNTED receipt finishedAt past newer infra rows and applies scale_park_min: open before, closed after', () => {
    const window = loadPipelineContract()!.capsule.successWindow;
    const policies = agent('judge-butler').policies as Record<string, number>;
    const park = policies.scale_park_min!; const minRatio = policies.capsule_success_ratio_min!;
    const dir = mkdtempSync(join(tmpdir(), 'breaker-ledger-'));
    try {
      const ledger = join(dir, 'capsule-receipts.jsonl');
      const lastCounted = Date.parse('2026-12-06T18:36:07Z');
      const row = (i: number, finishedAtMs: number, doorOutcome: Record<string, unknown>) => JSON.stringify({ v: 1, capsuleId: `cap-${i}`, workerId: `w-${i}`, agentId: 'review-loop',
        shardKey: `PR#${i}@abc`, generation: 1, host: 'minim5', workKind: 'security-review', door: 'self-review-remote', cell: `C-${i}`, head: 'abc', pr: i,
        startedAt: new Date(finishedAtMs - 60_000).toISOString(), finishedAt: new Date(finishedAtMs).toISOString(), durationMs: 60_000, renewals: 0, doorOutcome, committed: false, signed: false });
      const lines: string[] = [];
      // a full window of counted failures — the newest at 18:36:07Z
      for (let i = 0; i < window; i++) lines.push(row(i, lastCounted - (window - 1 - i) * 60_000, { ok: false, exitCode: 1, summary: 'elan e failed (budget: organs 1 ≥ 1)', reason: 'elan-failed' }));
      // then MORE than a window of newer infra rows (door never ran): they must neither fill the window nor reset the cool-down clock
      for (let i = 0; i < window + 3; i++) lines.push(row(1000 + i, lastCounted + (park - 10) * 60_000 + i * 1_000, { ok: false, exitCode: 1, summary: 'elan e failed (budget: organs 0 ≥ 1)', reason: 'elan-failed', outcomeClass: 'infra' }));
      writeFileSync(ledger, lines.join('\n') + '\n');
      expect(capsuleBreakerProbe(ledger, minRatio, park, lastCounted + 30 * 60_000)).toBe(1);          // inside the cool-down: open (probe 1)
      expect(capsuleBreakerProbe(ledger, minRatio, park, lastCounted + (park - 1) * 60_000)).toBe(1);  // one minute before: still open
      expect(capsuleBreakerProbe(ledger, minRatio, park, lastCounted + (park + 1) * 60_000)).toBeNull(); // after scale_park_min: closed
      expect(capsuleBreakerProbe(ledger, minRatio, undefined, lastCounted + 999 * 60_000)).toBe(1);   // no cool-down passed = old behaviour
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('SCALE-HEAD-GATE (open-PR snapshot · 0 GitHub calls)', () => {
  test('closed PRs and moved heads are dropped · cell rows and skipped (head unknown) PRs stay · no snapshot keeps all', () => {
    const mk = (id: string, pr: number | undefined, head: string) => ({ id, kind: 'security-review' as const, cell: id, head, ...(pr ? { pr } : {}), enqueuedAtMs: 0, estDurationMs: 1, estCostUsd: 0 });
    const items = [mk('open-same', 1, 'a'.repeat(40)), mk('closed', 2, 'b'.repeat(40)), mk('moved', 3, 'c'.repeat(40)), mk('cell-only', undefined, 'd'.repeat(12)), mk('skipped', 4, 'e'.repeat(40))];
    const heads = new Map<number, string | null>([[1, 'a'.repeat(40)], [3, 'f'.repeat(40)], [4, null]]);
    const r = gateOpenPrHeads(items, heads);
    expect(r.kept.map((i) => i.id)).toEqual(['open-same', 'cell-only', 'skipped']);
    expect([r.closed, r.staleHead]).toEqual([1, 1]);
    expect(gateOpenPrHeads(items, null).kept.length).toBe(5);
  });
});

test('scale dispatch delegates planning, work sources, capsule doors, and health to separate modules', async () => {
  const dispatch = await Bun.file(new URL('./scale-dispatch.ts', import.meta.url)).text();
  expect(dispatch.includes("from './scale-dispatch-core.js'"), "core module is wired").toBe(true);
  expect(dispatch.includes("from './scale-dispatch-work.js'"), "work module is wired").toBe(true);
  expect(dispatch.includes("from './scale-dispatch-capsules.js'"), "capsules module is wired").toBe(true);
  expect(dispatch.includes("from './scale-dispatch-health.js'"), "health module is wired").toBe(true);
});

test('supervisors scenes preserve dispatch behavior and verify landing admission', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scale-dispatch-sim-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'supervisors', seed, engine: 'legacy',
        only: 'HOT-FILE-SPLIT-SCALE-DISPATCH-3147D3',
        stateRoot: root, runId: `scale-dispatch-${seed}`, expectBaseFile: null, isolate: 'inline',
      });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map(row => row.verdict)).toEqual(['pass']);
    }
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: 'GOAL-LAND-REPAIR-46324-PROOF',
      stateRoot: root, runId: 'scale-dispatch-land-repair', expectBaseFile: null, isolate: 'inline',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
    expect(result.scenarios.map(row => row.verdict)).toEqual(['pass']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
