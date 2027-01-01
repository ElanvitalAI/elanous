import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REVIEW-QUEUE-NEVER-RUN.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = join(import.meta.dir, '..', '..', 'worlds');
test('train request survives unreadable result and busy ledger and retries next tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-queue-scene-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'REVIEW-QUEUE-NEVER-RUN', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', 'REVIEW-QUEUE-NEVER-RUN.json'), expectBaseFile: null, runDir: root });
    expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('train request waits on unreadable result and locked ledger, then retries', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-queue-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('combined queue scenario can run repeatedly in isolated universes', async () => {
  const roots = [mkdtempSync(join(tmpdir(), 'review-queue-repeat-')), mkdtempSync(join(tmpdir(), 'review-queue-repeat-'))];
  try {
    const run = (universeRoot: string) => simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext);
    const simultaneous = await Promise.all(roots.map(run));
    expect(simultaneous).toEqual([{ ok: true }, { ok: true }]);
    expect(await run(roots[0]!)).toEqual({ ok: true });
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('combined queue scenario isolates concurrent runs in one universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-queue-shared-'));
  try {
    const run = () => simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext);
    expect(await Promise.all([run(), run()])).toEqual([{ ok: true }, { ok: true }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test.each([
  ['REBUILD-PR-59316-PROOF', 'rebuild-pr-59316-proof.json'],
  ['REVIEW-QUEUE-NEVER-RUN', 'REVIEW-QUEUE-NEVER-RUN.json'],
])('%s runs through both simulation engines', async (scenario, expectFile) => {
  const runDir = mkdtempSync(join(tmpdir(), 'review-queue-pack-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: scenario, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', expectFile), expectBaseFile: null, runDir });
    expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);

test('rebuild proof runs through both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'review-queue-pack-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'REBUILD-PR-59316-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', 'rebuild-pr-59316-proof.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);

test('land repair proof runs through both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-59316-pack-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-59316-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', 'goal-land-repair-59316-proof.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
