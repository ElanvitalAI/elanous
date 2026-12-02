import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { InProcessHandlerRegistry } from '../../src/graph-runner/in-process-registry.js';
import { resolveUnit, runGraph } from '../../src/graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../src/self-implement/graph-yaml.js';

const SI_LAND_PATH = resolve(import.meta.dir, 'si-land.yaml');

function withTempRoot<T>(fn: (root: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'si-land-unit-'));
  return fn(root).finally(() => {
    rmSync(root, { recursive: true, force: true });
  });
}

describe('SI-LAND-UNIT (W3 3f · LAND-AS-EXECUTE)', () => {
  test('si-land.yaml parses cleanly and resolves via resolveUnit(si-land@1)', () => {
    const parsed = parseGraphTemplateYaml(readFileSync(SI_LAND_PATH, 'utf8'), SI_LAND_PATH);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.graphId).toBe('si-land');
    expect(parsed.template?.entryNode).toBe('main-sync');
    expect(parsed.template?.unit).toEqual({
      inputs: ['ask', 'context', 'prior'],
      outputs: ['result', 'evidence'],
      exits: ['done', 'rework', 'needs-human', 'failed'],
    });

    const resolved = resolveUnit('si-land@1', resolve(import.meta.dir, '..', 'self-implement', 'si-pipeline.yaml'));
    expect(resolved.path).toBe(SI_LAND_PATH);
  });

  test('happy path: llm-resolved main-sync -> regate -> open-pr -> merge -> done', async () => {
    await withTempRoot(async (root) => {
      const visited: string[] = [];
      const inProcessHandlers: InProcessHandlerRegistry = {
        'si-main-sync': () => {
          visited.push('si-main-sync');
          return { ok: true, outcome: 'regate', result: { status: 'llm-resolved' } };
        },
        'si-regate': () => {
          visited.push('si-regate');
          return { ok: true, outcome: 'open-pr', result: { passed: true } };
        },
        'si-open-pr': () => {
          visited.push('si-open-pr');
          return { ok: true, outcome: 'merge', result: { prNumber: 42100 } };
        },
        'si-merge': () => {
          visited.push('si-merge');
          return { ok: true, outcome: 'merged', result: { merged: true } };
        },
      };

      const state = await runGraph(SI_LAND_PATH, {
        runId: 'si-land-happy',
        quiet: true,
        routeGraphEvents: false,
        input: { ask: 'land PR', context: {}, prior: {} },
        deps: { root, inProcessHandlers },
      });
      expect(state.status).toBe('done');
      expect(state.path).toEqual(['main-sync', 'regate', 'open-pr', 'merge', 'done']);
      expect(visited).toEqual(['si-main-sync', 'si-regate', 'si-open-pr', 'si-merge']);
    });
  });

  test('up-to-date main-sync skips regate and freeze on merge holds at needs-human', async () => {
    await withTempRoot(async (root) => {
      const inProcessHandlers: InProcessHandlerRegistry = {
        'si-main-sync': () => ({ ok: true, outcome: 'open-pr' }),
        'si-regate': () => {
          throw new Error('si-regate should not run when main-sync is up-to-date');
        },
        'si-open-pr': () => ({ ok: true, outcome: 'merge' }),
        'si-merge': () => ({ ok: true, outcome: 'hold', evidence: { frozen: true } }),
      };

      const state = await runGraph(SI_LAND_PATH, {
        runId: 'si-land-freeze-hold',
        quiet: true,
        routeGraphEvents: false,
        input: { ask: 'land PR during freeze', context: {}, prior: {} },
        deps: { root, inProcessHandlers },
      });
      expect(state.path).toEqual(['main-sync', 'open-pr', 'merge', 'needs-human']);
    });
  });

  test('conflict-unresolved routes to needs-human and regate failure routes to failed', async () => {
    await withTempRoot(async (root) => {
      const unexpected = (name: string) => () => {
        throw new Error(`${name} should not run`);
      };
      const conflictState = await runGraph(SI_LAND_PATH, {
        runId: 'si-land-conflict',
        quiet: true,
        routeGraphEvents: false,
        input: { ask: 'conflict', context: {}, prior: {} },
        deps: {
          root,
          inProcessHandlers: {
            'si-main-sync': () => ({ ok: true, outcome: 'merge-conflict' }),
            'si-regate': unexpected('si-regate'),
            'si-open-pr': unexpected('si-open-pr'),
            'si-merge': unexpected('si-merge'),
          },
        },
      });
      expect(conflictState.path).toEqual(['main-sync', 'needs-human']);

      const regateFailState = await runGraph(SI_LAND_PATH, {
        runId: 'si-land-regate-fail',
        quiet: true,
        routeGraphEvents: false,
        input: { ask: 'regate fail', context: {}, prior: {} },
        deps: {
          root,
          inProcessHandlers: {
            'si-main-sync': () => ({ ok: true, outcome: 'regate' }),
            'si-regate': () => ({ ok: true, outcome: 'gate-failed' }),
            'si-open-pr': unexpected('si-open-pr'),
            'si-merge': unexpected('si-merge'),
          },
        },
      });
      expect(regateFailState.path).toEqual(['main-sync', 'regate', 'failed']);
    });
  });
});
