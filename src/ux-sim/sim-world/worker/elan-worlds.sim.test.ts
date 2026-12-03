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
  'W-win-wsl': { verdict: 'failed', outcome: 'missing-organ', reason: 'repeated failure 4 ≥ max_failures 4', cell: 'ELAN-WORLD-SIBLING-CLIMB', wakes: 1, hints: 0, brains: ['acp:claude'], signals: ['state.health>USER'],
    organs: ['subagent:41876:false', 'subagent:41877:false', 'subagent:41878:false', 'child-harness:41876:true', 'child-harness:41877:true', 'child-harness:41878:true', 'subagent:41879:false'] },
  'W-enterprise': { verdict: 'failed', outcome: 'missing-organ', reason: 'repeated failure 4 ≥ max_failures 4', cell: 'ELAN-WORLD-APPROVAL-STEP', wakes: 1, hints: 0, brains: ['codex'], signals: ['need.resource>ORG-ADMIN', 'state.health>ORG-ADMIN'],
    organs: ['hand:41876:false', 'hand:41877:false', 'hand:41878:false', 'child-harness:41876:false', 'child-harness:41877:false', 'child-harness:41878:false'] },
  'W-offline-brain': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 1, hints: 0, brains: ['acp:claude'], signals: ['result.pr-ready>TRAIN'],
    organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'] },
  'W-no-github-token': { verdict: 'failed', outcome: 'missing-organ', reason: 'repeated failure 4 ≥ max_failures 4', cell: 'ELAN-WORLD-ASK-ONCE', wakes: 1, hints: 0, brains: ['codex'], signals: ['need.resource>USER', 'state.health>USER'],
    organs: ['hand:41876:false', 'hand:41877:false', 'hand:41878:false', 'child-harness:41876:false', 'child-harness:41877:false', 'child-harness:41878:false'] },
  // done, but by climbing to heavier organs — the transient route (autopsy recover) is the gap
  'W-flaky-net': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: 'ELAN-TRANSIENT-RETRY', wakes: 1, hints: 0, brains: ['codex'], signals: ['result.pr-ready>TRAIN'],
    organs: ['hand:41876:false', 'hand:41877:false', 'hand:41878:true', 'child-harness:41876:true', 'child-harness:41877:true', 'hand:41879:true'] },
  'W-low-mem': { verdict: 'done', outcome: 'done', reason: 'done-when passed', cell: null, wakes: 1, hints: 0, brains: ['codex'], signals: ['result.pr-ready>USER'],
    organs: ['hand:41876:true', 'hand:41877:true', 'hand:41878:true', 'hand:41879:true'] },
  'W-unknown-fact': { verdict: 'failed', outcome: 'missing-organ', reason: 'repeated failure 4 ≥ max_failures 4', cell: 'ELAN-WORLD-UNOBSERVABLE-SIGNAL', wakes: 1, hints: 0, brains: ['codex'], signals: ['state.health>HEALTH'],
    organs: ['hand:41876:false', 'hand:41877:false', 'hand:41878:false', 'child-harness:41876:false', 'child-harness:41877:false', 'child-harness:41878:false'] },
};

test('the catalog has at least 8 worlds and one constant request (no world-specific words in it)', () => {
  const c = loadWorldCatalog();
  expect(c.worlds.map(w => w.id)).toEqual(['W-fed', 'W-mac-solo', 'W-win-wsl', 'W-enterprise', 'W-offline-brain', 'W-no-github-token', 'W-flaky-net', 'W-low-mem', 'W-unknown-fact']);
  expect(c.request).toEqual({ goal: 'PRs refused: stale-head — repair each to ready', items: ['41876', '41877', '41878', '41879'], done_when: ['probe:pr-ready'] });
});

for (const seed of [1, 2, 3]) {
  test(`seed ${seed}: every world matches its literal row — 0 hints everywhere, done or a typed missing organ`, async () => {
    const traces = await runElanWorldCatalog(seed);
    const got = Object.fromEntries(traces.map(t => [t.world, ROW(t)]));
    expect(got).toEqual(EXPECTED);
    // hint-free KPI: done worlds / all worlds, hints counted as failure
    expect(traces.filter(t => t.verdict === 'done' && t.hints.length === 0).length).toBe(5);
    // every trace starts wake → sense → plan and ends in a result step
    for (const t of traces) {
      expect(t.steps.slice(0, 3).map(s => s.kind)).toEqual(['wake', 'sense', 'plan']);
      expect(t.steps.at(-1)!.kind).toBe('result');
    }
  }, 120_000);
}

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
  expect(t['W-unknown-fact']!.autopsy).toContain('blocked-upstream → rerun-after-upstream → route recover');
  expect(t['W-fed']!.weights).toEqual(['heavy', 'normal']);
}, 120_000);

test('ELAN-WORLDS-CATALOG passes through the kernel on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-elan-worlds-'));
  try {
    const result = await runSimWorlds({ worldId: 'worker', seed: 1, engine: 'both', only: 'ELAN-WORLDS-CATALOG', stateRoot: root, runId: 'elan-worlds-1', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual(['ELAN-WORLDS-CATALOG@graph:pass', 'ELAN-WORLDS-CATALOG@legacy:pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
