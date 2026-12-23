import { strict as assert } from 'node:assert';
import { closeFailure, submitFailure } from '../../../kit/failure-inbox/index.js';
import { closeAgenda } from '../../../kit/stage-capacity/council-node.js';
import type { SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-22T00:00:00Z');
const read = (root: string) => closeAgenda(root, 'TC', new Date(now).toISOString(), null, []).failures;

// In-process ledger and council only. No process lifecycle or inherited descriptors.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-FAILURE-WEEKLY-RETRO-PROOF',
  title: 'Prioritize outstanding incidents over a more frequent closed pattern',
  async run({ universeRoot: root }) {
    for (const ref of ['a', 'b', 'c']) {
      const row = await submitFailure('Recovered', { kind: 'host', ref }, root, now - 10);
      await closeFailure(row.id, 'test green synthetic receipt', root, now - 5);
    }
    const first = await submitFailure('Still blocked', { kind: 'loop', ref: 'x' }, root, now);
    await submitFailure('Still blocked', { kind: 'loop', ref: 'y' }, root, now);
    const result = read(root);
    assert.deepEqual(result.retro.repeats.map(r => [r.kind, r.incidents, r.open]), [['loop', 2, 2], ['host', 3, 0]]);
    assert.ok(result.line.includes(`L4 2 repeated patterns across 5 incidents · L5 Investigate loop · 2 open of 2 · eln fail show ${first.id}`));
    return { ok: true };
  },
}, {
  id: 'GOAL-IMMUNE-FAILURE-WEEKLY-RETRO-PROOF-WINDOW',
  title: 'Exclude stale and future incidents and distinguish empty from singleton',
  async run({ universeRoot: root }) {
    const start = Date.parse('2026-12-15T00:00:00Z');
    await submitFailure('Timeout', { kind: 'loop', ref: 'old' }, root, start);
    await submitFailure('Timeout', { kind: 'loop', ref: 'future' }, root, now + 1);
    assert.ok(read(root).line.includes('L5 No incidents in window'));
    await submitFailure('Timeout', { kind: 'loop', ref: 'recent' }, root, start + 1);
    assert.ok(read(root).line.includes('L4 0 repeated patterns across 1 incident · L5 No repeated pattern'));
    return { ok: true };
  },
}, {
  id: 'GOAL-IMMUNE-FAILURE-WEEKLY-RETRO-PROOF-DEDUPE',
  title: 'Count a reopened fault once more, ignoring revisions and unrelated targets',
  async run({ universeRoot: root }) {
    const report = { kind: 'host', signature: 'timeout', ref: 'x' } as const;
    const row = await submitFailure('Attempt one', report, root, now - 4);
    await submitFailure('Attempt two', report, root, now - 3);
    await submitFailure('Attempt one', { ...report, ref: 'y' }, root, now - 2);
    assert.equal(read(root).retro.focus, null);
    await closeFailure(row.id, 'test green synthetic receipt', root, now - 1);
    const again = await submitFailure('Attempt three', report, root, now);
    const result = read(root);
    assert.equal(result.retro.incidents, 3);
    assert.ok(result.line.includes(`L5 Investigate host · 1 open of 2 · eln fail show ${again.id}`));
    return { ok: true };
  },
}];
