// Synthetic service: verifies the heard-sentence card countdown contract and pins LIVE-EYES-HEARD-FIRST boundaries (source PR #63695).
import assert from 'node:assert/strict';
import { HEARD_MS, heardRemainingMs, needsHeardShown } from '../../../../apps/pwa/src/lib/live-eyes/heard.js';
import { simWorldScenarios as heardFirst } from '../desktop/LIVE-EYES-HEARD-FIRST.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63695-PROOF',
  title: 'The sentence as it was heard stands on the card for two seconds before a job starts',
  async run(ctx) {
    assert.equal(HEARD_MS, 2000);
    assert.equal(needsHeardShown({ sentence: '표를 만들어 줘', state: 'heard' }, '표를 만들어 줘'), true);
    assert.equal(needsHeardShown({ sentence: '표를 만들어 줘', state: 'heard', startsAt: 5000 }, '표를 만들어 줘'), false);
    assert.equal(needsHeardShown({ sentence: '표를 만들어 줘', state: 'heard' }, '다른 문장'), false);
    assert.equal(needsHeardShown({ sentence: '표를 지워 줘', state: 'needs-press' }, '표를 지워 줘'), false);
    assert.equal(needsHeardShown(null, '표를 만들어 줘'), false);

    assert.equal(heardRemainingMs(undefined, 1000), HEARD_MS);
    assert.equal(heardRemainingMs(3500, 2000), 1500);
    assert.equal(heardRemainingMs(1500, 2000), 0);
    assert.equal(heardRemainingMs(9000, 2000), HEARD_MS);

    const outcome = await heardFirst[0]!.run({ ...ctx, scenarioId: 'LIVE-EYES-HEARD-FIRST' });
    if (!outcome.ok) return outcome;
    ctx.recorder.event('supervisors.rebuild-pr-63695-proof', { seed: ctx.seed, service: 'synthetic' });
    return { ok: true };
  },
}];
