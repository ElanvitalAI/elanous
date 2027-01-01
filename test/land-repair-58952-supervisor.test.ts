import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../src/land-graph/land-graph.js';
import { parseLandTrainPolicy } from '../src/land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../src/land-graph/train/proof-only.js';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';
import { simWorldScenarios } from '../src/ux-sim/sim-world/supervisors/pulse-cut-by-trigger-says-step-rest-e1-rest-e1.js';
import { cutBoundaryReady, exercise } from '../src/ux-sim/sim-world/supervisors/pulse-cut-by-trigger-says-step-rest-e1.js';

const SCENARIO = 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-E1';

test('cut boundary waits for the synthetic step rather than a missing or unfinished marker', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-58952-boundary-'));
  try {
    const home = join(root, 'loop-agents', 'guardian');
    mkdirSync(home, { recursive: true });
    const marker = join(home, 'pulse-step.json');
    expect(cutBoundaryReady(root, true)).toBe(false);
    expect(cutBoundaryReady(root, false)).toBe(false);
    writeFileSync(marker, '{');
    expect(cutBoundaryReady(root, true)).toBe(false);
    writeFileSync(marker, '{"pid":123,"step":"starting"}');
    expect(cutBoundaryReady(root, true)).toBe(false);
    writeFileSync(marker, '{"pid":123,"step":"synthetic-step"}');
    expect(cutBoundaryReady(root, true)).toBe(true);
    expect(cutBoundaryReady(root, false)).toBe(false);
    writeFileSync(join(root, 'pulse-finished'), 'finished');
    expect(cutBoundaryReady(root, false)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parallel trigger cuts keep their own single timeout records', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-58952-parallel-'));
  try {
    const results = await Promise.all([exercise(join(root, 'one'), true), exercise(join(root, 'two'), true)]);
    for (const result of results) {
      expect(result.stop).toContain('SIGTERM');
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].extra?.step).toBe('synthetic-step');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);

test('proof-only exception requires a nonempty tests-only reason', () => {
  const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../graphs/policies/land-train.yaml'), 'utf8'));
  const files = [{ path: 'test/land-repair-58952-supervisor.test.ts', removed: '0' }];
  const facts: ProofFacts = {
    ...policy.proofOnly!, kinds: policy.systemLands!.kinds,
    body: 'Changes: tests only — ', names: ['PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1'],
    cells: [{ id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1', kind: 'code', owner: 'OP' }],
  };
  expect(proofOnly(files, facts)?.cell).toBe('PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — preserves both pulse-cut behaviours after merging main.' })).toBeNull();
});

test('land repair 58952 keeps completed and trigger-cut pulse behavior', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-58952-supervisor-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'repair',
      worldId: 'supervisors',
      only: SCENARIO,
      seed: 1,
      engine: 'graph',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: SCENARIO, verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 45000);

test('land repair 58952 keeps outer-cut pulse behavior', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-58952-outer-cut-'));
  try {
    const outer = simWorldScenarios.find(s => s.id === 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-E1-OUTER-CUT');
    expect(outer).toBeDefined();
    const events: Array<{ name: string; data: unknown }> = [];
    const res = await outer!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => { events.push({ name, data }); } } } as never);
    expect(res).toEqual({ ok: true });
    expect(events.map(e => ({ name: e.name, step: (e.data as { step?: string }).step }))).toContainEqual({ name: 'pulse-cut-pinned', step: 'census' });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 90000);

test('land repair 58952 clears proof-only with tests-only line and lands once on green same-head receipt', async () => {
  const repoRoot = resolve(import.meta.dir, '..');
  const policy = parseLandTrainPolicy(readFileSync(join(repoRoot, 'graphs/policies/land-train.yaml'), 'utf8'));
  const prFiles = [
    'src/ux-sim/sim-world/supervisors/pulse-cut-by-trigger-says-step-rest-e1-rest-e1.ts',
    'src/ux-sim/sim-world/supervisors/pulse-cut-by-trigger-says-step-rest-e1.ts',
    'test/land-repair-58952-supervisor.test.ts',
  ];
  const changed = prFiles.map(path => ({ path, removed: '2' }));
  const baseFacts: ProofFacts = {
    ...policy.proofOnly!,
    kinds: policy.systemLands!.kinds,
    body: 'Repair PR #58952',
    names: ['PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1'],
    cells: [{ id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1', kind: 'code', owner: 'OP' }],
  };
  const refused = proofOnly(changed, baseFacts);
  expect(refused?.cell).toBe('PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1');
  expect(refused?.reason).toContain('Changes: tests only — <why>');
  expect(proofOnly(changed, {
    ...baseFacts,
    body: `${baseFacts.body}\nChanges: tests only — pins both pulse-cut supervisor behaviours after merging origin/main within the PR's three target files.`,
  })).toBeNull();

  const root = mkdtempSync(join(tmpdir(), 'land-58952-tick-'));
  try {
    const repairedHead = 'd'.repeat(40);
    const oldHead = 'b'.repeat(40);
    const pr: PrInfo = {
      number: 58952, head: repairedHead, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair PR #58952', author: 'OP', files: prFiles,
    };
    const green: Receipt = {
      dir: root, rawDir: root, head: repairedHead, host: 'fixture',
      focused: ['test/land-repair-58952-supervisor.test.ts'], focusedExit: 0,
    };
    const attempts: string[] = [];
    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(root, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-27T05:30:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (num, head) => num === 58952 && receipt?.head === head ? receipt : null,
        olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
        land: async (_pr, got) => { attempts.push(name); expect(got.head).toBe(repairedHead); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return {
        error: result.error,
        decision: result.decisions.find(row => row.pr === 58952),
        landed: readLedger(stateRoot).find(row => row.pr === 58952 && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: oldHead });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'focused-sim', exit: 1 }] } });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);

    expect(missing.error).toBeUndefined();
    expect(missing.decision?.cls).toBe('no-receipt');
    expect(stale.decision?.cls).toBe('no-receipt');
    expect(conflict.decision?.cls).toBe('merge-conflict');
    expect(red.decision?.cls).toBe('pregate-red');
    expect(accepted.decision?.action).toBe('land');
    expect(accepted.landed?.head).toBe(repairedHead);
    expect(repeated.decision).toBeUndefined();
    expect(attempts).toEqual(['green']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('land repair 58952 preserves parent scene, legacy sim engine, and proof-only edge refusals', async () => {
  const repoRoot = resolve(import.meta.dir, '..');
  const policy = parseLandTrainPolicy(readFileSync(join(repoRoot, 'graphs/policies/land-train.yaml'), 'utf8'));
  const prFiles = [
    'src/ux-sim/sim-world/supervisors/pulse-cut-by-trigger-says-step-rest-e1-rest-e1.ts',
    'src/ux-sim/sim-world/supervisors/pulse-cut-by-trigger-says-step-rest-e1.ts',
    'test/land-repair-58952-supervisor.test.ts',
  ];
  const changed = prFiles.map(path => ({ path, removed: '2' }));
  const baseFacts: ProofFacts = {
    ...policy.proofOnly!,
    kinds: policy.systemLands!.kinds,
    body: 'Repair PR #58952',
    names: ['PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1'],
    cells: [{ id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1', kind: 'code', owner: 'OP' }],
  };
  // Blank reason after the em-dash must still be refused, while a real product file clears proof-only.
  expect(proofOnly(changed, { ...baseFacts, body: `${baseFacts.body}\nChanges: tests only —   ` })?.cell).toBe('PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1');
  expect(proofOnly([...changed, { path: 'src/cli/cli-shutdown.ts', removed: '1' }], baseFacts)).toBeNull();
  expect(proofOnly([], baseFacts)).toBeNull();

  const stateRoot = mkdtempSync(join(tmpdir(), 'land-58952-legacy-parent-'));
  try {
    const legacy = await runSimWorlds({
      stateRoot: join(stateRoot, 'legacy'),
      runId: 'repair-legacy',
      worldId: 'supervisors',
      only: SCENARIO,
      seed: 1,
      engine: 'legacy',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(legacy.scenarios).toEqual([expect.objectContaining({ scenario: SCENARIO, verdict: 'pass' })]);
    expect(legacy.ok).toBe(true);

    const parent = await runSimWorlds({
      stateRoot: join(stateRoot, 'parent'),
      runId: 'repair-parent',
      worldId: 'supervisors',
      only: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1',
      seed: 1,
      engine: 'graph',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(parent.scenarios).toEqual([expect.objectContaining({ scenario: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1', verdict: 'pass' })]);
    expect(parent.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 90000);

test('land repair 58952 passes sandboxed focused-sim across both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-58952-sandbox-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'repair-sandbox',
      worldId: 'supervisors',
      only: SCENARIO,
      seed: 1,
      engine: 'both',
      isolate: 'sandbox',
      expectBaseFile: null,
    });
    expect(result.scenarios).toEqual([
      expect.objectContaining({ scenario: SCENARIO, engine: 'legacy', verdict: 'pass' }),
      expect.objectContaining({ scenario: SCENARIO, engine: 'graph', verdict: 'pass' }),
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120000);
