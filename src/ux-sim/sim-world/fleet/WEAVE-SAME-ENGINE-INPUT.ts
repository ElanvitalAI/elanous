import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { canonicalGraphJson } from '../../../self-implement/graph-yaml.js';
import { checkWeaveFiles, operationsGraphFiles, weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { sameEngineInput } from '../../../graph-v2/same-engine-input.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Change one engine value of a moved graph: a node `with` scalar, else a node `max_visits`. Never the header or a recipe name. */
function mutateEngineValue(text: string): string | undefined {
  const graph = parse(text) as { nodes?: Array<Record<string, unknown>> };
  for (const node of graph.nodes ?? []) {
    const input = (node.with ?? node.input) as Record<string, unknown> | undefined;
    const entry = input && typeof input === 'object' && !Array.isArray(input)
      ? Object.entries(input).find(([, value]) => typeof value === 'string' || typeof value === 'number') : undefined;
    if (entry) { input![entry[0]] = typeof entry[1] === 'number' ? entry[1] + 1 : `${entry[1]}__changed`; return stringify(graph); }
  }
  for (const node of graph.nodes ?? []) if (typeof node.max_visits === 'number') { node.max_visits += 1; return stringify(graph); }
  return undefined;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-SAME-ENGINE-INPUT',
  title: 'Every operations graph preserves canonical engine input when moved',
  async run(ctx) {
    const files = operationsGraphFiles([join(process.cwd(), 'graphs/ops')]);
    if (!files.length) return simWorldFailure('graphs/ops contained no operations graphs');

    const rows = checkWeaveFiles(files, { trustedRecipes: true, ignoreValidationErrors: true });
    const bad = rows.filter(row => row.status !== 'same' || row.notCarried.length || row.differences.length);
    if (bad.length) return simWorldFailure(`engine input changed for ${bad.map(row => `${row.file}: ${row.status}`).join(', ')}`);

    const stripV2 = <T extends { v2?: unknown }>(template: T): Omit<T, 'v2'> => {
      const { v2: _v2, ...rest } = template;
      return rest;
    };
    const fs = await import('node:fs');
    const weak: string[] = [];
    for (const file of files) {
      const before = fs.readFileSync(file, 'utf8');
      const moved = weaveFromOldForm(before, { trusted: true }).text;
      const changed = mutateEngineValue(moved);
      const red = changed === undefined ? [] : sameEngineInput(before, changed, { trustedRecipes: true, ignoreValidationErrors: true });
      const beforeT = lowerGraphV2(before, { label: file, trustedRecipes: true }).template;
      const changedT = changed === undefined ? undefined : lowerGraphV2(changed, { label: file, trustedRecipes: true }).template;
      const bytesChanged = !!beforeT && !!changedT && canonicalGraphJson(stripV2(beforeT)) !== canonicalGraphJson(stripV2(changedT));
      if (!red.length || !bytesChanged || red.some(item => item.message?.startsWith('no engine input'))) weak.push(file);
    }
    const mutationRed = weak.length === 0 ? [true] : [];
    ctx.recorder.event('weave.same.engine.input', {
      files: files.length,
      same: rows.length,
      mutationRed: mutationRed.length > 0,
      omitted: rows.flatMap(row => row.notCarried),
    });
    return mutationRed.length > 0 ? { ok: true } : simWorldFailure(`a changed engine value was not detected as RED for ${weak.join(', ')}`);
  },
}];
