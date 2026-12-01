import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import {
  assertLoopWallBudgetNotExceeded,
  checkLoopWallBudget,
  formatLoopWallExceededReason,
  isValidLoopWallDuration,
  parseLoopWallDurationMs,
} from './loop-wall-budget.js';
import { runGraph } from './runner.js';

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function writeWallGraph(root: string, graphId: string, wallExpr: string): string {
  const dir = join(root, 'plugin', 'graphs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  const filePath = join(dir, `${graphId}.yaml`);
  writeFileSync(
    filePath,
    [
      'apiVersion: elanous.dev/graph/v2',
      `graph: { id: ${graphId}, version: 1.0.0, layer: flow, purpose: wall-enforce-test }`,
      'entry: first',
      `loop: { budget: { wall: ${wallExpr} } }`,
      'nodes:',
      '  - { id: first, type: classify }',
      '  - { id: second, type: classify }',
      '  - { id: done, type: gate }',
      '  - { id: failed, type: observe }',
      'edges:',
      '  - { from: first, to: second }',
      '  - { from: second, on: outcome, map: { ok: done, fail: failed } }',
      'terminal: [done, failed]',
      '',
    ].join('\n'),
  );
  return filePath;
}

describe('loop-wall-budget parser and checker', () => {
  test('parses valid positive wall duration units and fails closed on zero or malformed syntax', () => {
    expect(parseLoopWallDurationMs('25ms')).toBe(25);
    expect(parseLoopWallDurationMs('5s')).toBe(5_000);
    expect(parseLoopWallDurationMs('2m')).toBe(120_000);
    expect(parseLoopWallDurationMs('1h')).toBe(3_600_000);
    expect(parseLoopWallDurationMs('1d')).toBe(86_400_000);

    expect(isValidLoopWallDuration('0ms')).toBe(false);
    expect(isValidLoopWallDuration('0s')).toBe(false);
    expect(isValidLoopWallDuration('-10s')).toBe(false);
    expect(isValidLoopWallDuration('10w')).toBe(false);
    expect(isValidLoopWallDuration(1000)).toBe(false);

    expect(() => parseLoopWallDurationMs('0s')).toThrow('positive duration');
  });

  test('lowerGraphV2 accepts positive wall durations and rejects 0s fail-closed', () => {
    const valid = lowerGraphV2([
      'apiVersion: elanous.dev/graph/v2',
      'graph: { id: wall-lower-ok, version: 1.0.0, layer: flow, purpose: wall test }',
      'entry: first',
      'loop: { budget: { wall: 30s } }',
      'nodes: [{ id: first, type: classify }, { id: done, type: gate }, { id: failed, type: observe }]',
      'edges: [{ from: first, to: done }]',
      'terminal: [done, failed]',
    ].join('\n'));
    expect(valid.errors).toEqual([]);
    expect(valid.template?.loop?.budget).toEqual({ wall: '30s' });

    const invalid = lowerGraphV2([
      'apiVersion: elanous.dev/graph/v2',
      'graph: { id: wall-lower-zero, version: 1.0.0, layer: flow, purpose: wall test }',
      'entry: first',
      'loop: { budget: { wall: 0s } }',
      'nodes: [{ id: first, type: classify }, { id: done, type: gate }, { id: failed, type: observe }]',
      'edges: [{ from: first, to: done }]',
      'terminal: [done, failed]',
    ].join('\n'));
    expect(invalid.errors).toContainEqual(
      expect.objectContaining({ path: '<graph-v2>/loop/budget/wall' }),
    );
  });

  test('checkLoopWallBudget detects boundary exceedance and fails closed on corrupt start timestamp', () => {
    const baseMs = 1_760_000_000_000;
    const startedIso = new Date(baseMs).toISOString();

    const within = checkLoopWallBudget(startedIso, 1_000, baseMs + 400);
    expect(within.exceeded).toBe(false);
    expect(within.elapsedMs).toBe(400);
    expect(within.remainingMs).toBe(600);

    const exceeded = checkLoopWallBudget(startedIso, 1_000, baseMs + 1_000);
    expect(exceeded.exceeded).toBe(true);
    expect(exceeded.remainingMs).toBe(0);

    expect(() =>
      assertLoopWallBudgetNotExceeded('g1', 'r1', startedIso, 1_000, '1s', baseMs + 1_200),
    ).toThrow('loop budget wall exceeded');

    const corrupt = checkLoopWallBudget('not-a-timestamp', 5_000, baseMs);
    expect(corrupt.exceeded).toBe(true);
  });
});

describe('runGraph loop.budget.wall enforcement', () => {
  test('stops fail-closed before the next node once elapsed wall time exceeds loop.budget.wall', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-loop-wall-exceed-'));
    tempRoots.push(root);
    const graphPath = writeWallGraph(root, 'wall-exceed', '20ms');

    let calls = 0;
    const state = await runGraph(graphPath, {
      runId: 'wall-exceed-run',
      input: { arguments: 'slow step', classify: { input: '$ARGUMENTS', classes: ['ok'] } },
      deps: {
        root,
        callLLM: async () => {
          calls += 1;
          await new Promise((resolve) => setTimeout(resolve, 45));
          return 'ok';
        },
      },
    });

    expect(calls).toBe(1);
    expect(state.status).toBe('failed');
    expect(state.reason).toBe(formatLoopWallExceededReason('20ms'));
    expect(state.nodes.map((n) => n.nodeId)).toEqual(['first']);
  });

  test('completes normally when run finishes within loop.budget.wall', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-loop-wall-ok-'));
    tempRoots.push(root);
    const graphPath = writeWallGraph(root, 'wall-ok', '5s');

    let calls = 0;
    const state = await runGraph(graphPath, {
      runId: 'wall-ok-run',
      input: { arguments: 'fast step', classify: { input: '$ARGUMENTS', classes: ['ok'] } },
      deps: {
        root,
        callLLM: async () => {
          calls += 1;
          return 'ok';
        },
      },
    });

    expect(calls).toBe(2);
    expect(state.status).toBe('done');
  });
});
