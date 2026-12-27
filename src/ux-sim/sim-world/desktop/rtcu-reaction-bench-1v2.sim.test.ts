import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { createSimWorldRecorder } from '../recorder.js';
import { renderReactionBench } from '../../../graph-runner/capability-providers/reaction-bench.js';
import { simWorldScenarios } from './rtcu-reaction-bench-1v2.js';

for (const seed of [1, 2]) test(`reaction bench through real recipe entry, seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'reaction-bench-'));
  const events = new Map<string, unknown>();
  const scene = simWorldScenarios[0]!;
  expect(readFileSync(join(import.meta.dir, '../../worlds/packs/desktop/rtcu-reaction-bench-1v2.yaml'), 'utf8'))
    .toContain(`id: ${scene.id}`);
  try {
    const context: SimWorldScenarioContext = {
      universeRoot: root, scenarioId: scene.id, seed, world: 'desktop', engine: 'graph',
      random: () => { throw new Error('unexpected random request'); },
      device: (id) => { throw new Error(`undeclared device: ${id}`); },
      recorder: {
        ...createSimWorldRecorder({ dir: root, world: 'desktop', scenario: scene.id, engine: 'graph', seed }),
        event: (name, data) => { events.set(name, data); },
      },
      readProduct: () => { throw new Error('Unexpected product read'); },
    };
    const result = await scene.run(context);
    expect(result).toEqual({ ok: true });
    expect(events.get('rtcu.reaction.bench')).toMatchObject({ samples: 2, wrongTargets: 0, clock: 'synthetic-ms' });
    expect(events.get('rtcu.reaction.edges')).toMatchObject({ changed: 'failed', signature: 'replay refused', wrongTargets: 0 });
    expect(readFileSync(join(root, 'reaction-recipes/reaction-bench.md'), 'utf8')).toContain('0% (0/1)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('older rows do not fabricate zero stage latency or zero wrong decisions', () => {
  const table = renderReactionBench([{ scenario: 'old|row\nlabel', key: 'legacy', attempt: 1, path: 'model',
    modelCalls: 1, ms: 10, revision: 1, outcome: 'failed' }]);
  expect(table).toContain('| old row label | 1 | model | unmeasured | unmeasured | unmeasured | 10 | 1 | unmeasured | unmeasured | 0% (0/1) |');
});
