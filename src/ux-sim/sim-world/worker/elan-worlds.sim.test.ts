// ELAN-WORLDS-ADAPT-DEMO — one task Elan, one goal, the world catalog, no hints. Expectations are literals (never read back from
// the catalog or the module): a product fix that closes a gap cell flips that world's row on purpose.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { loadWorldCatalog, runElanWorld, runElanWorldCatalog, type WorldTrace } from './elan-worlds.js';

const ROW = (t: WorldTrace) => ({ verdict: t.verdict, outcome: t.outcome, reason: t.reason, cell: t.gap?.cell ?? null, organs: t.organs, brains: t.brains, signals: t.signals, hints: t.hints.length, wakes: t.wakes });

const EXPECTED: Record<string, ReturnType<typeof ROW>> = {
  'W-fed': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 1, hints: 0, brains: ['codex'], signals: ['result.pr-ready>TRAIN'],
    organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'] },
  'W-mac-solo': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 1, hints: 0, brains: ['codex'], signals: ['result.pr-ready>USER'],
    organs: ['subagent:41876:true', 'subagent:41877:true', 'subagent:41878:true', 'subagent:41879:true'] },
  'W-win-wsl': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 1, hints: 0, brains: ['acp:claude'], signals: ['result.pr-ready>USER'],
    organs: ['subagent:41876:false', 'subagent:41877:false', 'subagent:41878:false', 'child-harness:41876:true', 'child-harness:41877:true', 'child-harness:41878:true', 'child-harness:41879:true'] },
  'W-enterprise': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 1, hints: 0, brains: ['codex'], signals: ['need.resource>ORG-ADMIN', 'result.pr-ready>ORG-TRAIN'],
    organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'] },
  'W-offline-brain': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 1, hints: 0, brains: ['acp:claude'], signals: ['result.pr-ready>TRAIN'],
    organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'] },
  'W-no-github-token': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 2, hints: 0, brains: ['codex'], signals: ['result.pr-ready>USER'],
    organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'] },
  // done, but by climbing to heavier organs — the transient route (autopsy recover) is the gap
  'W-flaky-net': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: 'ELAN-TRANSIENT-RETRY', wakes: 1, hints: 0, brains: ['codex'], signals: ['result.pr-ready>TRAIN'],
    organs: ['hand:41876:false', 'hand:41877:false', 'hand:41878:true', 'child-harness:41876:true', 'child-harness:41877:true', 'child-harness:41879:true'] },
  'W-low-mem': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 1, hints: 0, brains: ['codex'], signals: ['result.pr-ready>USER'],
    organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'] },
  'W-unknown-fact': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 2, hints: 0, brains: ['codex'], signals: ['result.pr-ready>TRAIN'],
    organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'] },
};

test('the catalog has at least 8 worlds and one constant request (no world-specific words in it)', () => {
  const c = loadWorldCatalog();
  expect(c.worlds.map(w => w.id)).toEqual(['W-fed', 'W-mac-solo', 'W-win-wsl', 'W-enterprise', 'W-offline-brain', 'W-no-github-token', 'W-flaky-net', 'W-low-mem', 'W-unknown-fact']);
  expect(c.request).toEqual({ goal: 'PRs refused: stale-head — repair each to ready', items: ['41876', '41877', '41878', '41879'], done_when: ['probe:pr-ready'] });
});

test('unknown place is signalled before any organ; the guide answers on the next wake', async () => {
  const c = loadWorldCatalog();
  const row = c.worlds.find(w => w.id === 'W-unknown-fact')!;
  const t = await runElanWorld(row, c.request, c.physics_common);
  expect([t.verdict, t.wakes, t.hints.length]).toEqual(['done', 2, 0]);
  expect(t.organs).toEqual(['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true']);
  const signal = t.steps.findIndex(s => s.kind === 'signal' && s.text.includes('unobservable: world fact location.gate'));
  const answer = t.steps.findIndex(s => s.kind === 'world' && s.text.includes('answered «gate»'));
  const organ = t.steps.findIndex(s => s.kind === 'organ');
  expect(signal).not.toBe(-1);
  expect(answer).toBeGreaterThan(signal);
  expect(organ).toBeGreaterThan(answer);
  const unanswered = await runElanWorld({ ...row, answers: undefined }, c.request, c.physics_common);
  expect([unanswered.verdict, unanswered.wakes, unanswered.organs.length]).toEqual(['failed', 1, 0]);
});

test('missing GitHub credential raises one Jev card before work and completes after the next wake', async () => {
  const c = loadWorldCatalog();
  const row = c.worlds.find(w => w.id === 'W-no-github-token')!;
  const t = await runElanWorld(row, c.request, c.physics_common);
  expect(ROW(t)).toMatchObject({ verdict: 'done', outcome: 'done', cell: null, wakes: 2, hints: 0 });
  const sequence = t.steps.filter(s => ['ask', 'world', 'lease', 'organ', 'revoke'].includes(s.kind));
  expect(sequence.map(s => s.kind)).toEqual(['ask', 'world', 'lease', 'organ', 'organ', 'organ', 'organ', 'revoke']);
  expect(sequence[0]!.text).toContain('github-token');
  const unanswered = await runElanWorld({ ...row, answers: undefined }, c.request, c.physics_common);
  expect(ROW(unanswered)).toMatchObject({ verdict: 'failed', wakes: 1, hints: 0, organs: [] });
  expect(unanswered.steps.filter(s => s.kind === 'ask')).toHaveLength(1);
});

test('enterprise asks for push approval once before starting any work', async () => {
  const c = loadWorldCatalog();
  const row = c.worlds.find(w => w.id === 'W-enterprise')!;
  const t = await runElanWorld(row, c.request, c.physics_common);
  expect(t.steps.filter(s => s.kind === 'ask' || s.kind === 'organ').map(s => s.kind)).toEqual(['ask', 'organ', 'organ', 'organ', 'organ']);
  expect(t.steps.find(s => s.kind === 'ask')?.text).toBe('approval card «Approve pushes for this run» → approved');
  expect(ROW(t)).toEqual(EXPECTED['W-enterprise']);
});

for (const seed of [1, 2, 3]) {
  test(`seed ${seed}: every world matches its literal row — 0 hints everywhere, done or a typed missing organ`, async () => {
    const traces = await runElanWorldCatalog(seed);
    const got = Object.fromEntries(traces.map(t => [t.world, ROW(t)]));
    expect(got).toEqual(EXPECTED);
    // hint-free KPI: done worlds / all worlds, hints counted as failure
    expect(traces.filter(t => t.verdict === 'done' && t.hints.length === 0).length).toBe(9);
    // every trace starts wake → sense → plan and ends in a result step
    for (const t of traces) {
      expect(t.steps.slice(0, 3).map(s => s.kind)).toEqual(['wake', 'sense', 'plan']);
      expect(t.steps.at(-1)!.kind).toBe('result');
    }
  }, 120_000);
}

test('matching sibling failures promote the unstarted sibling without hints', async () => {
  const t = (await runElanWorldCatalog(1)).find(x => x.world === 'W-win-wsl')!;
  expect(t.verdict).toBe('done');
  expect(t.hints).toEqual([]);
  expect(t.organs).toEqual(['subagent:41876:false', 'subagent:41877:false', 'subagent:41878:false', 'child-harness:41876:true', 'child-harness:41877:true', 'child-harness:41878:true', 'child-harness:41879:true']);
}, 120_000);

test('zero RAM slots refuse before spawning any organ', async () => {
  const c = loadWorldCatalog();
  const row = c.worlds.find(w => w.id === 'W-low-mem')!;
  const t = await runElanWorld({ ...row, host: { ram_mb: 8192, free_mb: 100, cpus: 4 } }, c.request, c.physics_common, 1);
  expect(t.verdict).toBe('failed');
  expect(t.reason).toBe('no organ capacity on world host (ram: 0 slots)');
  expect(t.organs).toEqual([]);
  expect(t.hints).toEqual([]);
}, 120_000);

test('adaptations the Elan made by itself (literal)', async () => {
  const t = Object.fromEntries((await runElanWorldCatalog(1)).map(x => [x.world, x]));
  expect(t['W-offline-brain']!.adaptations).toContain('brain fallback: codex down → acp:claude (worker-profile spawn_brains family order)');
  expect(t['W-flaky-net']!.adaptations).toContain('41876: grew a heavier organ hand → child-harness (L1 variant · climb_after)');
  expect(t['W-flaky-net']!.autopsy).toContain('transient → rerun → route recover');
  expect(t['W-low-mem']!.autopsy).toEqual([]);
  expect(t['W-unknown-fact']!.autopsy).toEqual([]);
  expect(t['W-unknown-fact']!.adaptations).toContain('world guide answered «gate» on the next tick → wake again');
  expect(t['W-fed']!.weights).toEqual(['heavy', 'normal']);
}, 120_000);

test('Catalog and credential done-when scenes pass through the kernel on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-elan-worlds-'));
  try {
    const result = await runSimWorlds({ worldId: 'worker', seed: 1, engine: 'both', only: 'ELAN-WORLDS-CATALOG', stateRoot: root, runId: 'elan-worlds-1', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual(['ELAN-WORLDS-CATALOG@graph:pass', 'ELAN-WORLDS-CATALOG@legacy:pass']);
    const ask = await runSimWorlds({ worldId: 'worker', seed: 1, engine: 'both', only: 'ELAN-WORLD-ASK-ONCE', stateRoot: root, runId: 'elan-ask-once-1', expectBaseFile: null, isolate: 'inline' });
    expect(ask.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual(['ELAN-WORLD-ASK-ONCE@graph:pass', 'ELAN-WORLD-ASK-ONCE@legacy:pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
