import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { checkWeaveFiles, operationsGraphFiles, weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { graphDocument, readGraphFile } from '../../../graph-v2/graph-document.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario } from '../types.js';

/** What a reader sees, without the one word that the old form may leave out. */
const seen = (doc: unknown): string => JSON.stringify(doc, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([key, word]) => !(key === 'recipe' && word === 'none')).sort(([a], [b]) => a.localeCompare(b))) : value);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-RUNNER-WORDS-AND-ONE-READER',
  title: 'Weave says every word of the runner in our own graphs, and every reader of a graph file gets the same answer from both forms',
  async run(ctx) {
    const root = mkdtempSync(resolve('weave-reader-scene-')), graphs = resolve('graphs');
    const ours = mkdtempSync(join(graphs, 'triggers', 'scene-'));
    const results: Record<string, boolean> = {};
    try {
      // C1 every graph of ours that the tool calls «same» reads the same in both forms
      const files = operationsGraphFiles([graphs]).filter(file => !file.startsWith(ours));
      const same = checkWeaveFiles(files, { classifyNonGraphs: true }).filter(row => row.status === 'same')
        .map(row => ({ file: row.file, text: readFileSync(row.file, 'utf8') })).filter(({ text }) => /^graph_id:/m.test(text));
      const unlike = same.filter(({ file, text }) =>
        seen(parse(text)) !== seen(lowerGraphV2(weaveFromOldForm(text).text, { label: file, trustedRecipes: true, withoutUnits: true }).oldForm));
      ctx.recorder.event('readers', { graphs: same.length, unlike: unlike.map(({ file }) => relative(graphs, file)) });
      results.everyReader = same.length > 0 && unlike.length === 0;

      // C2 one real trigger, in both forms in our graphs/: the registry reads the same declaration, the parser gives the same nodes, and it runs
      const old = `graph_id: scene-reader\nversion: 2\nentry_node: look\nterminal_nodes: [done, failed]\nterminal_status: { failed: failed }
loop:\n  title: Scene\n  description: Reads one thing\n  owner: TC\n  managed_by: trigger-registry\n  absorbs: [scene-older]
  trigger: { cron: '*/5 * * * *' }\n  goal: { kind: file-mtime, path: '{stateRoot}/scene/last-tick.json' }\n  failure: { goal_deadline_min: 15, max_attempts: 2, backoff_sec: [60] }
nodes:\n  - { node_id: look, kind: observe, recipe: 'cmd:echo', input: { operation: look }, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:\n  - { from: look, on: outcome, map: { ok: done, fail: failed, error: failed } }\n`;
      const weave = weaveFromOldForm(old).text;
      writeFileSync(join(ours, 'recipes.yaml'), 'echo:\n  command: "echo weave-reader-ran"\n');
      const file = join(ours, 'graph.yaml');
      writeFileSync(file, old);
      const before = { decl: readTriggerDecl(file, resolve('.')), template: parseGraphTemplateYaml(old, file).template, doc: readGraphFile(file) as unknown };
      writeFileSync(file, weave);
      const after = { decl: readTriggerDecl(file, resolve('.')), template: parseGraphTemplateYaml(weave, file).template, doc: readGraphFile(file) as unknown };
      results.registry = weave.startsWith('apiVersion:') && JSON.stringify(before.decl) === JSON.stringify(after.decl) && after.decl.owner === 'TC' && after.decl.maxAttempts === 2;
      results.parser = JSON.stringify(before.template?.nodes) === JSON.stringify(after.template?.nodes) && !!after.template;
      results.document = seen(before.doc) === seen(after.doc);
      const run = await runGraph(file, { quiet: true, deps: { root } });
      results.runs = run.status === 'done' && run.nodes.some(node => String(node.output ?? '').includes('weave-reader-ran'));

      // E1 the same text with a plugin, a member or in a copy: no internal command, not one of the new words, and a reader refuses it too
      for (const kind of ['plugin', 'member', 'copy']) {
        const dir = join(root, kind); mkdirSync(dir);
        const path = join(dir, 'graph.yaml'); writeFileSync(path, weave);
        const refused = (work: () => unknown): boolean => { try { work(); return false; } catch (error) { return String(error).includes('only allowed in verified shipped graphs'); } };
        results[`${kind}Runs`] = await runGraph(path, { quiet: true, deps: { root } }).then(() => false, error => String(error).includes('only allowed in verified shipped graphs'));
        results[`${kind}Reads`] = refused(() => graphDocument(weave, path)) && parseGraphTemplateYaml(weave, path).errors.length > 0;
      }
      const errors = lowerGraphV2(weave).errors.map(issue => issue.path);
      results.newWordsRefused = ['terminal_status', 'owner', 'goal', 'failure', 'managed_by'].every(word => errors.some(path => path.endsWith(`/${word}`)));
      // E2 a wrong word in our own graph is still refused
      results.typo = lowerGraphV2(weave.replace('managed_by:', 'managedby:'), { trustedRecipes: true }).errors.some(issue => issue.path.endsWith('/managedby'));
      // E3 the runner's own parser checks a carried word: a wrong value does not pass
      results.wrongValue = lowerGraphV2(weave.replace('failed: failed }', 'failed: nonsense }'), { trustedRecipes: true }).errors.length > 0;
    } finally {
      rmSync(ours, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
    ctx.recorder.event('weave runner words and one reader', results);
    const failed = Object.entries(results).filter(([, ok]) => !ok).map(([id]) => id);
    if (failed.length) throw new Error(`Weave checks failed: ${failed.join(', ')}`);
    return { ok: true };
  },
}];
