import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fast-lane-review-fail-blocks.js';
import type { SimWorldScenarioContext } from '../types.js';

test('fast lane boards without review but holds a same-head core failure', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fast-lane-review-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const ctx = { world: 'land', scenarioId: 'FAST-LANE-REVIEW-FAIL-BLOCKS', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'fast-lane.review-fail', data: { before: 'board', after: 'held', reviewFail: true } });
    expect(events).toContainEqual({
      name: 'fast-lane.merge-door-already-fail',
      data: { landed: false, held: true, ran: false, atMergeRow: true, detailHasReviewFail: true },
    });
    expect(events).toContainEqual({
      name: 'fast-lane.merge-door-lock-fail',
      data: { landed: false, held: true, ran: false, atMergeRow: true, detailHasReviewFail: true },
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('merge checks run with either configured initial branch', () => {
  for (const branch of ['main', 'master']) {
    const result = spawnSync(process.execPath, ['test', import.meta.path, '--test-name-pattern', '^fast lane boards without review'], {
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'init.defaultBranch', GIT_CONFIG_VALUE_0: branch },
    });
    expect({ branch, status: result.status, output: result.stderr }).toEqual({ branch, status: 0, output: expect.stringContaining('1 pass') });
  }
}, 30000);

test('throwing during the added lock-fail check cleans up and allows a green rerun in the same process', async () => {
  const firstRoot = mkdtempSync(join(tmpdir(), 'fast-lane-review-throw-'));
  const secondRoot = mkdtempSync(join(tmpdir(), 'fast-lane-review-rerun-'));
  try {
    const throwingCtx = {
      world: 'land', scenarioId: 'FAST-LANE-REVIEW-FAIL-BLOCKS', seed: 1, engine: 'graph', universeRoot: firstRoot,
      recorder: {
        event: (name: string) => {
          if (name === 'fast-lane.merge-door-lock-fail') throw new Error('injected check failure');
        },
      },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    await expect(simWorldScenarios[0]!.run(throwingCtx)).rejects.toThrow('injected check failure');

    const rerunCtx = {
      world: 'land', scenarioId: 'FAST-LANE-REVIEW-FAIL-BLOCKS', seed: 1, engine: 'graph', universeRoot: secondRoot,
      recorder: { event: () => {} },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(rerunCtx)).toEqual({ ok: true });
  } finally {
    rmSync(firstRoot, { recursive: true, force: true });
    rmSync(secondRoot, { recursive: true, force: true });
  }
});
