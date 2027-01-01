import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { changedRules } from '../../../../scripts/ratchets/changed-rules.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenarioContext } from '../types.js';
import { isAblationRed, simWorldScenarios } from './GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF.js';
import { isProductionAblationRed } from './GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { simWorldScenarios as landRepairProof } from './GOAL-LAND-REPAIR-62057-PROOF.js';

const bunTest = test;
{
// Preserve the options-first declarations while calling Bun's supported signature.
function test(name: string, callback: () => void | Promise<unknown>): void;
function test(name: string, options: { timeout: number }, callback: () => void | Promise<unknown>): void;
function test(name: string, optionsOrCallback: { timeout: number } | (() => void | Promise<unknown>), callback?: () => void | Promise<unknown>): void {
  if (typeof optionsOrCallback === 'function') bunTest(name, optionsOrCallback);
  else if (callback) bunTest(name, callback, optionsOrCallback);
}

test('ablation requires a failed top-level result and a successful child exit', () => {
  expect(isAblationRed('{"ok":false}', 0)).toBe(true);
  expect(isAblationRed('{"ok":true,"nested":{"ok":false}}', 0)).toBe(false);
  expect(isAblationRed('prefix {"ok":false}', 0)).toBe(false);
  expect(isAblationRed('', 0)).toBe(false);
  expect(isAblationRed('{"ok":false}', null)).toBe(false);
  expect(isAblationRed('{"ok":false}', 1)).toBe(false);
  expect(isAblationRed('null', 0)).toBe(false);
});

test('ablation proves the missing drought breach instead of an unrelated failure', () => {
  const lostBreach = '{"ok":false,"diff":"{\\"healthy\\":true,\\"waiting\\":0,\\"ok\\":true,\\"breach\\":null,\\"alertsAtOnset\\":0}"}';
  expect(isProductionAblationRed(lostBreach, 0)).toBe(true);
  expect(isProductionAblationRed('{"ok":false}', 0)).toBe(false);
  expect(isProductionAblationRed('{"ok":false,"diff":"broken"}', 0)).toBe(false);
  expect(isProductionAblationRed(lostBreach, null)).toBe(false);
  expect(isProductionAblationRed(lostBreach, 1)).toBe(false);
  expect(isProductionAblationRed('{"ok":false,"diff":"{\\"healthy\\":false,\\"waiting\\":0,\\"ok\\":true,\\"breach\\":null,\\"alertsAtOnset\\":0}"}', 0)).toBe(false);
});

test('ablation rejects an unrelated breach or a production alert', () => {
  const result = (breach: string | null, alertsAtOnset: number) => JSON.stringify({ ok: false,
    diff: JSON.stringify({ healthy: true, waiting: 0, ok: true, breach, alertsAtOnset }) });
  expect(isProductionAblationRed(result('ongoing', 0), 0)).toBe(false);
  expect(isProductionAblationRed(result(null, 1), 0)).toBe(false);
});

// Source: #62057 — the focused scene with an ablation child ran in 14.08s on this host; 30s is the measured NUMGUARD provenance bound.
test('GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF seeds 1..3', { timeout: 30_000 }, async () => {
  for (const seed of [1, 2, 3]) {
    const universeRoot = mkdtempSync('/tmp/review-production-');
    try {
      let authorLookups: unknown;
      const recorder: Pick<SimWorldScenarioContext['recorder'], 'event'> = {
        event(kind, data) {
          if (kind === 'review-production') authorLookups = data?.authorLookups;
        },
      };
      const ctx = { seed, universeRoot, recorder } as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(authorLookups).toEqual(seed === 1 ? [] : [101 + seed]);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
});

test('production drought evidence includes the prescription, unknown state and recovery', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-production-evidence-'));
  try {
    let evidence: any;
    const recorder = { event(kind: string, data: unknown) { if (kind === 'review-production') evidence = data; } };
    expect(await simWorldScenarios[0]!.run({ seed: 2, universeRoot, recorder } as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(evidence.healthy).toBe(true);
    expect(evidence.waiting).toBe(0);
    expect(evidence.ok).toBe(false);
    expect(evidence.repeated).toBe('ongoing');
    expect(evidence.alertsAtOnset).toBe(1);
    expect(evidence.rows).toEqual(['pregate-supply-depleted']);
    expect(evidence.owner).toBe('GATE-DESK');
    expect(evidence.unknown).toBe(null);
    expect(evidence.restored).toBe(true);
    expect(evidence.after).toBe(0);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('NUMGUARD accepts the measured timeout provenance and rejects its absence', () => {
  const lines = readFileSync(import.meta.path, 'utf8').split('\n');
  const index = lines.findIndex(line => line.startsWith('test(') && line.includes('seeds 1..3'));
  // 출처: #62057 the target needs a preceding source comment, so index zero is invalid.
  expect(index).toBeGreaterThan(0);
  expect(changedRules.numericGuardViolations([lines[index - 1]!, lines[index]!])).toEqual([]);
  expect(changedRules.numericGuardViolations([lines[index]!])).toEqual([
    "numeric-bound: test('GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF seeds 1..3', { timeout: 30_000 }, async () => {",
  ]);
});

test('NUMGUARD retains source context when the timeout is an added diff line', () => {
  const lines = readFileSync(import.meta.path, 'utf8').split('\n');
  const index = lines.findIndex(line => line.startsWith('test(') && line.includes('seeds 1..3'));
  const timeoutLine = lines[index]!;
  const fileMarker = '\u0000FILE:src/ux-sim/sim-world/supervisors/goal-review-production-zero-undetected-proof.sim.test.ts';
  expect(changedRules.numericGuardViolations([fileMarker, `\u0001CTX:${lines[index - 1]}`, timeoutLine])).toEqual([]);
  expect(changedRules.numericGuardViolations([fileMarker, '\u0001CTX:', timeoutLine])).toEqual([
    "numeric-bound: test('GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF seeds 1..3', { timeout: 30_000 }, async () => {",
  ]);
});

// 출처: #62057 isolated ablation scene took 8.66s on this host; 30s allows for load.
test('ablation runs red without changing the product source', { timeout: 30_000 }, async () => {
  const product = resolve(import.meta.dir, '../../../loop-agent/v3/review-loop-kind.ts');
  const before = readFileSync(product, 'utf8');
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-production-isolated-'));
  try {
    let evidence: any;
    const recorder = { event(kind: string, data: unknown) { if (kind === 'review-production') evidence = data; } };
    expect(await simWorldScenarios[0]!.run({ seed: 1, universeRoot, recorder } as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(evidence.ablation.exit).toBe(0);
    expect(JSON.parse(evidence.ablation.observed).ok).toBe(false);
    expect(readFileSync(product, 'utf8')).toBe(before);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

// Source: #62057 the existing ablation scene took 8.66s; allow 30s for the combined proof.
test('land repair proof runs the product path and is registered with a green expectation', { timeout: 30_000 }, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-62057-'));
  try {
    const evidence: any[] = [];
    const recorder = { event(kind: string, data: unknown) { if (kind === 'review-production') evidence.push(data); } };
    const ctx = { seed: 1, universeRoot, recorder } as SimWorldScenarioContext;
    expect(await landRepairProof[0]!.run(ctx)).toEqual({ ok: true });
    expect(evidence).toHaveLength(2);
    expect(evidence[0].ablation.exit).toBe(0);
    expect(isProductionAblationRed(evidence[0].ablation.observed, evidence[0].ablation.exit)).toBe(true);
    expect(evidence[1].rows).toEqual(['pregate-supply-depleted']);
    const pack = loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds'));
    expect(pack.scenarios.filter(item => item.id === 'GOAL-LAND-REPAIR-62057-PROOF')).toHaveLength(1);
    const table = readSimWorldExpectTable(resolve(import.meta.dir, '../../worlds/sim-world-expect.json'));
    expect(table.entries['supervisors/GOAL-LAND-REPAIR-62057-PROOF']?.expect).toBe('green');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('land repair proof keeps the proof-only boundary explicit', () => {
  const proofFiles = [
    { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-62057-PROOF.ts', removed: '0' },
    { path: 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-62057-proof.yaml', removed: '0' },
    { path: 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-62057-proof.json', removed: '0' },
  ];
  const facts = {
    kinds: [],
    extra: /^src\/ux-sim\//u,
    exemptKinds: [],
    exemptIds: /$a/u,
    body: '',
    names: ['REVIEW-PRODUCTION-ZERO-UNDETECTED'],
    cells: [{ id: 'REVIEW-PRODUCTION-ZERO-UNDETECTED', kind: 'code', owner: 'OP' }],
  };
  expect(proofOnly(proofFiles, facts)).toMatchObject({ cell: 'REVIEW-PRODUCTION-ZERO-UNDETECTED', owner: 'OP' });
  expect(proofOnly(proofFiles, { ...facts, body: 'Changes: tests only — the repair adds the executable proof scene.' })).toBeNull();
});

test('supervisors pack loads the review production proof on a case-sensitive filesystem', async () => {
  const pack = loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds'));
  const matches = pack.scenarios.filter(item => item.id === 'GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF');
  expect(matches).toHaveLength(1);
  const row = matches[0];
  expect(row).toBeDefined();
  const modulePath = resolve(import.meta.dir, '../../../..', row!.module);
  expect(existsSync(modulePath)).toBe(true);
  expect(readdirSync(dirname(modulePath))).toContain(basename(modulePath));
  const loaded = await import(modulePath);
  expect(loaded.simWorldScenarios.some((item: { id: string }) => item.id === 'GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF')).toBe(true);
  const table = readSimWorldExpectTable(resolve(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries['supervisors/GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF']?.expect).toBe('green');
});
}
