import { deepStrictEqual, strictEqual } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-MAKE-LIVE-MAKERS',
  title: 'Production makers persist checked artifacts and return unmet checks for rework',
  async run(ctx) {
    const graph = resolve(import.meta.dir, '../../../../graphs/units/verbs/make.yaml');
    try {
      for (const [kind, content, check, outcome] of [
        ['code', 'export const ready: boolean = true;', 'syntax-ok', 'done'],
        ['doc', '# Release notes\nReady to ship.', 'has-title', 'done'],
        ['code', 'export const = ;', 'syntax-ok', 'rework'],
        ['doc', 'Untitled notes', 'has-title', 'rework'],
        ['code', '', 'non-empty', 'rework'],
        ['doc', '', 'non-empty', 'rework'],
        ['doc', '# Notes', 'links-ok', 'rework'],
      ] as const) {
        const doneWhen = check === 'non-empty' ? [check] : ['non-empty', check];
        const state = await runGraph(graph, {
          quiet: true, deps: { root: ctx.universeRoot },
          input: { ask: 'Save this draft', context: { kind, doneWhen, params: { content, checks: { [check]: true } } } },
        });
        deepStrictEqual(state.path, ['make', outcome], state.nodes[0]?.error);
        const { result, evidence } = JSON.parse(String(state.nodes[0]?.output));
        strictEqual(dirname(result.ref), `${state.statePath}.artifacts`);
        strictEqual(await readFile(result.ref, 'utf8'), content);
        if (outcome === 'done') deepStrictEqual(evidence.checks, doneWhen);
        else deepStrictEqual(result.failedChecks, [check]);
        ctx.recorder.event('make.checked', { kind, check, outcome });
      }
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
    return { ok: true };
  },
}];
