import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adoptionCellGate, latestAdoption, loadGraphAdoptionPolicy } from '../../../kit/ops-work/adoption.js';
import { simCli } from '../../in-process-cli.js';

const policy = loadGraphAdoptionPolicy();
const now = new Date('2026-12-11T00:00:00Z');
const cell = { id: 'FLEET-HARVEST-SHELL-RETIRE', title: '전환: 수확 셸', evidence: 'effect-after: accepted', contract: { adoption: {
  graph: 'graphs/ops/fleet-conductor.yaml', sim: { ref: 'supervisors/FLEET-HARVEST-SHELL-RETIRE', replay: 'replay.jsonl', diff_zero: true },
  callers: [{ id: 'harvest', cell: 'HARVEST-CALLER', file: 'caller' }],
  live: { window_h: policy.cells.live.windowH, min_rows: policy.cells.live.minRows, legacy_calls: policy.cells.live.legacyCalls, effect: { metric: 'intake', before: 'manual' } }, rollback: 'restore caller',
} } };

test('a fresh row counting a wider window cannot prove recent runs', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-adoption-'));
  const path = join(root, 'ops-graphs', 'adoption.jsonl');
  mkdirSync(join(root, 'ops-graphs'));
  writeFileSync(path, JSON.stringify({ at: now.toISOString(), graphId: 'fleet-conductor', windowH: policy.cells.live.windowH * 2, runs: 1, okRuns: 1, legacyCalls: 0, legacySources: [] }) + '\n');
  expect(adoptionCellGate(cell, id => latestAdoption(path, id), policy, now).need).toBe('missing');
});

test('the tree CLI runs the ledger-backed adoption scene in an isolated universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-cli-'));
  const result = await simCli(['--config-dir', root, 'sim', 'run', 'supervisors/FLEET-HARVEST-SHELL-RETIRE', '--seeds', '1,2,3'], {
    mode: 'spawn', allowPaths: [['sim', 'run']], stateRoot: root, configRoot: root, timeoutMs: 120_000,
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('GREEN supervisors:supervisors/FLEET-HARVEST-SHELL-RETIRE');
}, 150_000);
