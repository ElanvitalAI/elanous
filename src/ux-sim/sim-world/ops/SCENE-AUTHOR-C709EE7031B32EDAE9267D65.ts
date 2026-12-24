import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldScenarios as proof } from '../supervisors/GOAL-FU-RECOVERY-B57D5757392989BC79BB-19-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-C709EE7031B32EDAE9267D65',
  title: 'Verify the recovery proof registration and literal outcomes',
  async run(ctx) {
    const pack = readFileSync(resolve(import.meta.dir, '../../worlds/packs/supervisors/GOAL-FU-RECOVERY-B57D5757392989BC79BB-19-PROOF.yaml'), 'utf8');
    assert.match(pack, /world: supervisors\nscenarios:\n  - id: GOAL-FU-RECOVERY-B57D5757392989BC79BB-19-PROOF\n    module: src\/ux-sim\/sim-world\/supervisors\/GOAL-FU-RECOVERY-B57D5757392989BC79BB-19-PROOF\.ts/);
    assert.equal(proof[0]?.id, 'GOAL-FU-RECOVERY-B57D5757392989BC79BB-19-PROOF');
    const events: { kind: string; data: Readonly<Record<string, unknown>> | undefined }[] = [];
    const result = await proof[0]!.run({ ...ctx, recorder: { ...ctx.recorder, event(kind, data) {
      events.push({ kind, data });
      ctx.recorder.event(kind, data);
    } } });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(events, [
      { kind: 'steward-restart', data: { before: '2026-12-21T08:06:17.686Z', starts: ['steward-mail condition', 'steward-mail max-wait'], after: '2026-12-21T08:31:00.000Z' } },
      { kind: 'first-capsule', data: { state: 'refused', launches: 1 } },
      { kind: 'replacement-capsule', data: { outcome: 'placed', launches: 2, id: 'FU-RECOVERY-B57D5757392989BC79BB-19' } },
      { kind: 'recovery-retry', data: { launches: 2, pr: 424, goalStatus: 'done', pregateState: 'queued', prState: 'OPEN' } },
    ]);
    return { ok: true };
  },
}];
