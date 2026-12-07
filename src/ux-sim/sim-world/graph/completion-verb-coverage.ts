import { loadVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { COMPLETION_KINDS, type CompletionKind } from '../../../task-agent/task-hand.js';
import type { SimWorldScenario } from '../types.js';
import { readVerbCompositions, resolvedComposition } from './verbs-by-default.js';

interface SyntheticCompletionEvent {
  readonly completion: CompletionKind;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-M1-VERBS-DEFAULT-1',
  title: 'Every verb family is reachable from the default completion catalog',
  async run(ctx) {
    const { catalog, errors } = loadVerbCatalog();
    if (!catalog) return { ok: false, reason: 'Invalid verb catalog', diff: errors.join('\n') };

    const table = readVerbCompositions();
    if (!table || !COMPLETION_KINDS.every(kind => Object.hasOwn(table, kind))
      || Object.keys(table).length !== COMPLETION_KINDS.length) {
      return { ok: false, reason: 'Completion kinds differ from the catalog', diff: JSON.stringify(table) };
    }

    const verbByCall = new Map(catalog.verbs.flatMap(verb =>
      [verb, ...verb.variants].map(unit => [unit.call, verb.verb] as const)));
    const reached = new Set<string>();
    const events: SyntheticCompletionEvent[] = COMPLETION_KINDS.map(completion => ({ completion }));

    for (const event of events) {
      ctx.recorder.event('completion-verb-coverage.synthetic-completion', { ...event });
      const row = table[event.completion];
      if (!row || typeof row.file !== 'string' || !Array.isArray(row.verbs) || row.verbs.length === 0
        || !row.verbs.every(verb => typeof verb === 'string')) {
        return { ok: false, reason: 'Invalid completion catalog row', diff: event.completion };
      }

      const { path, units } = resolvedComposition(event.completion, row);
      const run = await runGraph(path, { dryRun: true, quiet: true, deps: { root: ctx.universeRoot } });
      const visited = new Set<string>();
      for (const node of run.path) {
        const unit = units.get(node)?.template;
        const verb = unit && verbByCall.get(`${unit.graphId}@${unit.version}`);
        if (verb) visited.add(verb);
      }

      const actual = [...visited].sort();
      const expected = [...row.verbs].sort();
      ctx.recorder.event('completion-verb-coverage.visit', { completion: event.completion, status: run.status, actual, expected });
      if (run.status !== 'done' || actual.length !== expected.length
        || actual.some((verb, index) => verb !== expected[index])) {
        return { ok: false, reason: 'Default walk differs from the catalog', diff: JSON.stringify({ ...event, actual, expected, path: run.path }) };
      }
      for (const verb of visited) reached.add(verb);
    }

    const missing = catalog.verbs.map(verb => verb.verb).filter(verb => !reached.has(verb));
    ctx.recorder.event('completion-verb-coverage.verdict', { reached: [...reached].sort(), missing });
    return missing.length
      ? { ok: false, reason: 'Unreachable verb families', diff: missing.join(', ') }
      : { ok: true };
  },
}];
