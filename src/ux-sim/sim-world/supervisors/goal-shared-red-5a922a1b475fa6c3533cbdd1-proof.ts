import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as recoveryScenes } from './goal-elan-gap-judge-butler-01a155674f8a7caa-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-5A922A1B475FA6C3533CBDD1-PROOF',
  title: 'Recovery moves review waiting and preserves unrelated PR changes',
  async run(ctx) {
    try {
      const unrelated = join(ctx.universeRoot, 'unrelated-pr', 'change.txt');
      mkdirSync(join(ctx.universeRoot, 'unrelated-pr'), { recursive: true });
      writeFileSync(unrelated, 'unrelated pull request change\n');
      const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
      const result = await recoveryScenes[0]!.run({ ...ctx, seed: 5, recorder: {
        ...ctx.recorder,
        event(kind, data) {
          events.push({ kind, data: data as Record<string, unknown> });
          ctx.recorder.event(kind, data);
        },
      } });
      deepStrictEqual(result, { ok: true });
      deepStrictEqual(events.filter(e => e.kind === 'review-recovery.missing').map(e => e.data), [
        { mode: 'pinned', waiting: 9, organ: 'review-loop-recovery' },
      ]);
      deepStrictEqual(events.filter(e => e.kind === 'review-recovery.refired').map(e => ({
        mode: e.data.mode, before: e.data.before, after: e.data.after,
      })), [
        { mode: 'incident', before: 9, after: 8 },
        { mode: 'synthetic', before: 14, after: 13 },
      ]);
      strictEqual(readFileSync(unrelated, 'utf8'), 'unrelated pull request change\n');
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
