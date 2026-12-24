import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios as supervisors } from '../supervisors/child-harness-salvage-push-4.js';
import { simWorldScenarios as fleet } from './child-harness-salvage-push.js';

for (const [world, scenario] of [['fleet', fleet[0]!], ['supervisors', supervisors[0]!]] as const) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(realpathSync(tmpdir()), 'salvage-push-'));
    try {
      const run = { world, engine: 'graph', seed: 1 } as const;
      const recorder = createSimWorldRecorder({ ...run, dir: universeRoot, scenario: scenario.id });
      const events: unknown[] = [];
      const result = await scenario.run({
        ...run, scenarioId: scenario.id, universeRoot, random: () => 0,
        device: () => { throw new Error('Unexpected device request'); },
        readProduct: () => { throw new Error('Unexpected product read'); },
        recorder: {
          ...recorder,
          event(kind, data) {
            recorder.event(kind, data);
            if (kind === 'salvage.seed-result' || kind === 'salvage.restart' && world === 'supervisors') {
              events.push(data);
            }
          },
        },
      });
      expect(result).toEqual({ ok: true });
      if (world === 'supervisors') {
        expect(events).toEqual([{ swept: true, drafts: 1, recovered: ['staged.txt', 'untracked.txt'] }]);
      } else {
        // Pin outcomes independently of the seed pack's expected values.
        expect(events).toEqual(expect.arrayContaining([
          expect.objectContaining({ axis: 'DONE-NEEDS-ARTIFACT', endState: 'done', remoteTip: true, worktreeExists: false }),
          expect.objectContaining({ axis: 'TOOLCAP', endState: 'budget', remoteTip: true, worktreeExists: true }),
          expect.objectContaining({ axis: 'DONE-NEEDS-ARTIFACT', endState: 'blocked', remoteTip: false, drafts: [], worktreeExists: true }),
          expect.objectContaining({ axis: 'TOOLCAP', endState: 'budget', remoteTip: false, drafts: [], worktreeExists: true }),
        ]));
      }
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 30_000);
}
