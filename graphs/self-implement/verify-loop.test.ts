import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { InProcessHandlerRegistry } from '../../src/graph-runner/in-process-registry.js';
import { resolveUnit, runGraph } from '../../src/graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../src/self-implement/graph-yaml.js';

const VERIFY_LOOP_PATH = resolve(import.meta.dir, 'verify-loop.yaml');
const GATE_UNIT_PATH = resolve(import.meta.dir, '..', 'units', 'gate', 'gate.yaml');
const REVIEW_UNIT_PATH = resolve(import.meta.dir, '..', 'units', 'review', 'review.yaml');

const BASE_INPUT = {
  goal: 'verify change',
  context: { worktree: '/tmp/wt-verify' },
  feedback: '',
  budget: { maxRounds: 2 },
  checkpoint: {},
};

function withTempRoot<T>(fn: (root: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'si-verify-loop-'));
  return fn(root).finally(() => {
    rmSync(root, { recursive: true, force: true });
  });
}

describe('SI-VERIFY-LOOP-YAML (W2 2e)', () => {
  test('verify-loop.yaml and units/{gate,review} parse cleanly with handler:si-* recipes', () => {
    const parsedLoop = parseGraphTemplateYaml(readFileSync(VERIFY_LOOP_PATH, 'utf8'), VERIFY_LOOP_PATH);
    expect(parsedLoop.errors).toEqual([]);
    expect(parsedLoop.template?.graphId).toBe('verify-loop');
    expect(parsedLoop.template?.entryNode).toBe('gate');
    expect(parsedLoop.template?.unit?.exits).toEqual(['done', 'rework', 'needs-human', 'failed']);

    const gateUnit = resolveUnit('gate@1', VERIFY_LOOP_PATH);
    expect(gateUnit.path).toBe(GATE_UNIT_PATH);
    expect(gateUnit.template.nodes.find((n) => n.nodeId === 'gate')?.recipe).toBe('handler:si-gate');

    const reviewUnit = resolveUnit('review@1', VERIFY_LOOP_PATH);
    expect(reviewUnit.path).toBe(REVIEW_UNIT_PATH);
    expect(reviewUnit.template.nodes.find((n) => n.nodeId === 'review')?.recipe).toBe('handler:si-review');
  });

  test('gate {introduced:0, timedOut:3} -> pass -> review (all must-fix dismissed warn) -> done', async () => {
    await withTempRoot(async (root) => {
      const visited: string[] = [];
      const inProcessHandlers: InProcessHandlerRegistry = {
        'si-gate': () => {
          visited.push('si-gate');
          return {
            ok: true,
            outcome: 'pass',
            result: { passed: true, introduced: 0, timedOut: 3 },
            evidence: { introduced: 0, timedOut: 3, unverified: ['timed-out:3'] },
          };
        },
        'si-review': () => {
          visited.push('si-review');
          return {
            ok: true,
            outcome: 'pass',
            result: { verdict: 'warn', mustFix: [] },
            evidence: { verdict: 'warn', dismissedMustFix: ['stale finding'] },
          };
        },
        'si-rework-decide': () => {
          visited.push('si-rework-decide');
          return { ok: true, outcome: 'rework', result: {}, evidence: {} };
        },
      };

      const state = await runGraph(VERIFY_LOOP_PATH, {
        runId: 'verify-loop-pass',
        input: BASE_INPUT,
        quiet: true,
        routeGraphEvents: false,
        deps: { root, inProcessHandlers },
      });

      expect(state.status).toBe('done');
      expect(state.path).toEqual(['gate', 'review', 'done']);
      expect(visited).toEqual(['si-gate', 'si-review']);
    });
  });

  test('gate {introduced:2} -> fail -> rework-decide -> rework', async () => {
    await withTempRoot(async (root) => {
      const visited: string[] = [];
      const inProcessHandlers: InProcessHandlerRegistry = {
        'si-gate': () => {
          visited.push('si-gate');
          return {
            ok: true,
            outcome: 'fail',
            result: { passed: false, introduced: 2 },
            evidence: { introduced: 2 },
          };
        },
        'si-review': () => {
          visited.push('si-review');
          return { ok: true, outcome: 'pass', result: { verdict: 'pass', mustFix: [] }, evidence: {} };
        },
        'si-rework-decide': () => {
          visited.push('si-rework-decide');
          return { ok: true, outcome: 'rework', result: { verdict: 'EXTEND' }, evidence: { verdict: 'EXTEND' } };
        },
      };

      const state = await runGraph(VERIFY_LOOP_PATH, {
        runId: 'verify-loop-gate-fail',
        input: BASE_INPUT,
        quiet: true,
        routeGraphEvents: false,
        deps: { root, inProcessHandlers },
      });

      expect(state.path).toEqual(['gate', 'rework-decide', 'rework']);
      expect(visited).toEqual(['si-gate', 'si-rework-decide']);
    });
  });

  test('review fail -> rework-decide needs-human and proceed branches route to expected terminals', async () => {
    await withTempRoot(async (root) => {
      const makeHandlers = (decideOutcome: 'needs-human' | 'proceed'): InProcessHandlerRegistry => ({
        'si-gate': () => ({ ok: true, outcome: 'pass', result: { passed: true }, evidence: { introduced: 0 } }),
        'si-review': () => ({ ok: true, outcome: 'fail', result: { verdict: 'fail', mustFix: ['bug A'] }, evidence: { mustFix: ['bug A'] } }),
        'si-rework-decide': () => ({ ok: true, outcome: decideOutcome, result: { outcome: decideOutcome }, evidence: {} }),
      });

      const blocked = await runGraph(VERIFY_LOOP_PATH, {
        runId: 'verify-loop-review-blocked',
        input: BASE_INPUT,
        quiet: true,
        routeGraphEvents: false,
        deps: { root, inProcessHandlers: makeHandlers('needs-human') },
      });
      expect(blocked.path).toEqual(['gate', 'review', 'rework-decide', 'needs-human']);

      const sufficient = await runGraph(VERIFY_LOOP_PATH, {
        runId: 'verify-loop-review-sufficient',
        input: BASE_INPUT,
        quiet: true,
        routeGraphEvents: false,
        deps: { root, inProcessHandlers: makeHandlers('proceed') },
      });
      expect(sufficient.path).toEqual(['gate', 'review', 'rework-decide', 'done']);
    });
  });
});
