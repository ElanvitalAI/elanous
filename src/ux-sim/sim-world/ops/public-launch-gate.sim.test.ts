import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './public-launch-gate.js';
import { loadSimWorldPack, runSimWorldPackInProcess } from '../kernel.js';

test('synthetic 0.4.7 receipts match the shipped launch gate and block a pre-gate post', async () => {
  const root = mkdtempSync(join(tmpdir(), 'public-launch-gate-047-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const scene = simWorldScenarios.find((row) => row.id === 'PUBLIC-LAUNCH-GATE-047');
    expect(scene).toBeDefined();
    const result = await scene!.run({
      universeRoot: root,
      recorder: {
        step: () => {},
        event: (kind: string, data: unknown) => events.push({ kind, data }),
      },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    const names = events
      .filter((row) => row.kind === 'public-launch-gate-047.check')
      .map((row) => (row.data as { name: string }).name);
    expect(names).toEqual([
      'artifact-sha-mismatch-blocks',
      'matching-artifacts-ready-but-unpublished',
      'pre-gate-post-blocked',
      'post-after-approval-published',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('seeds drive distinct real gate decisions with diagnostic evidence', async () => {
  const scene = simWorldScenarios.find((row) => row.id === 'PUBLIC-LAUNCH-GATE-047')!;
  const results: any[] = [];
  for (const seed of [0, 1, 2]) {
    const root = mkdtempSync(join(tmpdir(), 'public-launch-seed-'));
    try {
      const events: any[] = [];
      const result = await scene.run({ seed, universeRoot: root, recorder: {
        step: () => {}, event: (kind: string, data: unknown) => events.push({ kind, data }),
      } } as unknown as SimWorldScenarioContext);
      expect(result).toEqual({ ok: true });
      results.push(events.find((event) => event.kind === 'public-launch-gate-047.seed').data);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  expect(results.map((r) => r.variant)).toEqual(['green', 'failed', 'mismatch']);
  expect(results.map((r) => r.canApprove)).toEqual([true, false, false]);
  expect(results[0].problems).toEqual([]);
  expect(results[1].prerequisite).toBe('GENERAL-SIGNUP');
  expect(results[1].problems).not.toHaveLength(0);
  expect(results[2].prerequisite).toBe('DESKTOP-MAC-RELEASE');
  expect(results[2].problems.join(' ')).toMatch(/sha/i);
});


test('pack loader executes all three seeded gate variants through the kernel', async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const pack = loadSimWorldPack('ops', packRoot);
  expect(pack.scenarios.filter((scenario) => scenario.id === 'PUBLIC-LAUNCH-GATE-047')).toHaveLength(1);
  for (const seed of [0, 1, 2]) {
    const runDir = mkdtempSync(join(tmpdir(), 'public-launch-pack-'));
    try {
      const { rows } = await runSimWorldPackInProcess({
        world: 'ops', packRoot, expectFile: join(packRoot, 'sim-world-expect.json'),
        only: 'PUBLIC-LAUNCH-GATE-047', engine: 'legacy', seed, expectBaseFile: null, runDir,
      });
      expect(rows.map((row) => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
        ['PUBLIC-LAUNCH-GATE-047', 'pass', null],
      ]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }
}, 30_000);

 test('pack loader resolves and executes all three fixed seed definitions', async () => {
  const pack = loadSimWorldPack('ops', join(import.meta.dir, '../../worlds'));
  const repoRoot = join(import.meta.dir, '../../../..');
  for (const [index, variant] of ['GREEN', 'FAILED', 'MISMATCH'].entries()) {
    const id = `PUBLIC-LAUNCH-GATE-047-${variant}`;
    const row = pack.scenarios.find((entry) => entry.id === id);
    expect(row).toBeDefined();
    const module = await import(join(repoRoot, row!.module));
    const scenario = module.simWorldScenarios.find((entry: { id: string }) => entry.id === id);
    expect(scenario).toBeDefined();
    const root = mkdtempSync(join(tmpdir(), 'public-launch-pack-'));
    try {
      const events: Array<{ kind: string; data: any }> = [];
      const result = await scenario.run({ seed: 99, universeRoot: root, recorder: {
        step: () => {}, event: (kind: string, data: unknown) => events.push({ kind, data }),
      } });
      expect(result).toEqual({ ok: true });
      const evidence = events.find((event) => event.kind === 'public-launch-gate-047.seed')?.data;
      expect(evidence.variant).toBe(variant.toLowerCase());
      expect(evidence.canApprove).toBe(index === 0);
      if (index === 1) expect(evidence.prerequisite).toBe('GENERAL-SIGNUP');
      if (index === 2) expect(evidence.problems.join(' ')).toMatch(/sha/i);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
