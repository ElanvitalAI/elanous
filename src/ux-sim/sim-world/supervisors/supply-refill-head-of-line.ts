import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { runSupplyRefill, type RefillWorld } from '../../../kit/supply-refill/live.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

function cell(id: string, body: string): ChecklistItem {
  return { id, title: id, status: 'yellow', priority: 'P0', owner: 'DSP', dispatchKind: 'code',
    body, doneCriterion: 'Exercise the pinned path', updatedAt: '', updatedBy: 'BRD' };
}

function refillFixture(root: string, files: readonly string[], items: ChecklistItem[], overrides: Partial<RefillWorld> = {}) {
  const conductor = join(root, 'loop-agents/fleet-conductor');
  const pipeline = join(root, loadPipelineCheckPolicy().run.stateDir);
  let time = Date.parse('2026-12-13T03:10:00Z');
  mkdirSync(conductor, { recursive: true });
  mkdirSync(pipeline, { recursive: true });
  const world: RefillWorld = {
    now: () => new Date(time),
    boards: () => [{ version: 'test', items }],
    openPrs: () => [],
    hotFiles: () => [],
    setCellBody: () => {},
    git: args => args[0] === 'ls-tree' ? files.flatMap(f => [f, f.replace('.ts', '.test.ts')]).join('\n') : '',
    ...overrides,
  };
  return async (held: readonly string[], elapsedMinutes = 0) => {
    time += elapsedMinutes * 60_000;
    const goals = Object.fromEntries(held.map((file, i) => [`OTHER-${i}`, { status: 'running', files: [file] }]));
    writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ goals }));
    writeFileSync(join(pipeline, 'last.json'), JSON.stringify({ facts: { at: world.now().toISOString(), idleHosts: ['idle'] } }));
    return (await runSupplyRefill(root, world)).result;
  };
}

async function proveRefillWindow(root: string) {
  const files = Array.from({ length: 42 }, (_, i) => `src/hol/f${i}.ts`);
  const items = files.slice(0, 41).map((file, i) => cell(`HOL-${i}`, `Target paths: ${file}`));
  const held = files.slice(0, 40);
  const run = refillFixture(join(root, 'window'), files, items);
  const first = await run(held);
  assert.deepEqual(first.injected, []);
  assert.equal(first.skipped['live-files'], 40);
  assert.deepEqual((await run(held)).injected, ['HOL-40']);
  items[0] = cell('HOL-0', 'Target paths: src/hol/f41.ts');
  assert.deepEqual((await run(held)).injected, ['HOL-0']);
  assert.deepEqual((await run(held.filter(f => f !== 'src/hol/f1.ts'))).injected, ['HOL-1']);
  const expired = await run(held, 30);
  assert.equal(expired.skipped['live-files'], 38);

  const slowItems = files.map((file, i) => cell(`SLOW-${i}`, `Target paths: ${file}`));
  const slowRun = refillFixture(join(root, 'slow-window'), files, slowItems);
  assert.deepEqual((await slowRun(held)).injected, []);
  assert.deepEqual((await slowRun(held, 30)).injected, ['SLOW-40', 'SLOW-41']);
  assert.equal((await slowRun(held, 30)).skipped['live-files'], 40);

  const promoted = 'src/hol/promoted.ts';
  const distractor = 'src/hol/distractor.ts';
  let brainCalls = 0;
  const promote = refillFixture(join(root, 'promotion'), [promoted, distractor],
    [cell('DISTRACTOR', 'distractor')], {
      brain: async () => {
        brainCalls++;
        return JSON.stringify({ files: [promoted], tests: ['src/hol/promoted.test.ts'], world: null });
      },
    });
  assert.deepEqual((await promote([promoted, distractor])).injected, []);
  assert.deepEqual((await promote([promoted, distractor])).injected, []);
  const released = await promote([distractor]);
  assert.deepEqual(released.injected, ['DISTRACTOR']);
  assert.deepEqual(released.ladder?.promoted, ['DISTRACTOR']);
  assert.equal(brainCalls, 1);
  return { held: first.skipped['live-files'], promoted: released.injected };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPPLY-REFILL-HEAD-OF-LINE',
  title: 'Supply refill advances past a held window and retries changed or released pins',
  async run(ctx) {
    const result = await proveRefillWindow(ctx.universeRoot);
    ctx.recorder.event('supply-refill-head-of-line', result);
    return { ok: true };
  },
}];
