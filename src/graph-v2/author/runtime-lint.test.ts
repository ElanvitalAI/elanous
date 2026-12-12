import { expect, test } from 'bun:test';
import { authorGraph } from './author.js';
import { canvasGraph } from '../../ux-sim/sim-world/graph/canvas-chat-author.js';

const cases = [
  ['unbound context', 'fetch', 'type: gate', 'type: extract, requires: extract.item@1, with: { url: "$context.missing" }', '$context.missing'],
  ['ownerless write', 'summarize', 'type: gate', 'type: store, requires: store.write@1, with: { op: upsert, collection: notes, key: item, value: text }', 'owner'],
  ['missing classify config', 'route', 'type: gate', 'type: classify', 'classify'],
] as const;

for (const [label, id, before, after, reason] of cases) {
  test(`author fifth check refuses ${label} at ${id}`, async () => {
    const yaml = canvasGraph.replace(`id: ${id}, ${before}`, `id: ${id}, ${after}`);
    const result = await authorGraph({ request: label }, { callLLM: async () => yaml, existingIds: () => new Set(), maxAttempts: 1 });
    expect(result.checks.schema.pass).toBe(true);
    expect(result.checks.dryRun.pass).toBe(false);
    expect(result.checks.dryRun.reason).toContain(`node ${id}:`);
    expect(result.checks.dryRun.reason).toContain(reason);
    expect(result.applicable).toBe(false);
  });
}

test('bound draft still passes author validation', async () => {
  const result = await authorGraph({ request: 'pass' }, { callLLM: async () => canvasGraph, existingIds: () => new Set(), maxAttempts: 1 });
  expect(result.checks.dryRun).toEqual({ pass: true });
  expect(result.applicable).toBe(true);
});
