// CANVAS-AUTHOR-RUNTIME-LINT — Author dry-run rejects runtime-only defects
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { authorGraph } from '../../../graph-v2/author/author.js';
import type { SimWorldScenario } from '../types.js';

const base = `apiVersion: elanous.dev/graph/v2
graph: { id: author-runtime-lint, version: 1.0.0, layer: flow, purpose: Validate a draft }
entry: step
terminal: [done]
nodes:
  - { id: step, type: gate }
edges:
  - { from: step, to: done }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CANVAS-AUTHOR-RUNTIME-LINT',
    title: "Author dry-run rejects runtime-only defects",
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'fake-author');
      mkdirSync(dir, { recursive: true });
      const cases = [
        { id: 'context-probe', node: 'step', needle: '$context.missing', yaml: base.replace('type: gate', 'type: extract, requires: extract.item@1, with: { url: "$context.missing" }') },
        { id: 'write-probe', node: 'step', needle: 'owner', yaml: base.replace('type: gate', 'type: store, requires: store.write@1, with: { op: upsert, collection: notes, key: item, value: text }') },
        { id: 'classify-probe', node: 'step', needle: 'classify', yaml: base.replace('type: gate', 'type: classify') },
        { id: 'bound-probe', node: 'step', needle: '', yaml: base },
      ];
      for (const sample of cases) {
        const path = join(dir, `${sample.id}.yaml`);
        writeFileSync(path, sample.yaml);
        const result = await authorGraph({ request: sample.id }, { callLLM: async () => readFileSync(path, 'utf8'), existingIds: () => new Set(), maxAttempts: 1 });
        ctx.recorder.event('author.check', { id: sample.id, applicable: result.applicable, dryRun: result.checks.dryRun });
        const valid = sample.id === 'bound-probe'
          ? result.applicable === true && result.checks.dryRun.pass === true
          : result.applicable === false && result.checks.dryRun.pass === false
            && result.checks.dryRun.reason?.includes(`node ${sample.node}:`) === true
            && result.checks.dryRun.reason?.includes(sample.needle) === true;
        if (!valid) return { ok: false, diff: `${sample.id}: ${JSON.stringify(result.checks.dryRun)}`, reason: `${sample.id} violated author validation` };
      }
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, costUsd: 0, timeMs: 4 });
      return { ok: true };
    },
  },
];
