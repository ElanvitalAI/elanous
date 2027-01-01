import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-2DDBA4B755DBBB4396D6-REST-REMAINING',
  title: 'Pregate pins supersede old mains and duplicate condition answers are not proof',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    mkdirSync(root, { recursive: true });
    const store = fileDeskStore(root);
    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    const head = 'a'.repeat(40);
    const mains = ['b', 'c', 'd'].map(value => value.repeat(40));
    const ask = (main: string, pr = '42', h = head) => submit(store, kinds,
      { kind: 'pregate-light', by: 'sim', params: { pr, head: h, main } }, Date.parse('2026-12-22T03:00:00Z'));
    const otherPr = ask(mains[0]!, '43').job;
    const otherHead = ask(mains[0]!, '42', 'e'.repeat(40)).job;
    const pins = mains.map(main => ask(main).job);
    assert.deepEqual(pins.map(job => store.read(job.key)?.status), ['cancelled', 'cancelled', 'queued']);
    assert.deepEqual(pins.slice(0, 2).map(job => store.read(job.key)?.cancellation), [
      { by: 'gate-desk', why: 'superseded' }, { by: 'gate-desk', why: 'superseded' },
    ]);
    assert.equal(store.read(otherPr.key)?.status, 'queued');
    assert.deepEqual(store.read(otherHead.key)?.cancellation,
      { by: 'gate-desk', why: 'superseded:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    assert.equal(ask(mains[2]!).reused, true);
    assert.equal(ask(mains[0]!).job.status, 'cancelled');
    assert.equal(store.read(pins[2]!.key)?.status, 'queued');
    const events = readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(events.filter(event => event.ev === 'cancelled' && event.why === 'superseded').length, 2);

    const goal = { contract: { core: [{ id: 'C1', claim: 'three mains leave one queued' }] } } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed'), null);
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed\nDONE_CONDITION C1 proven observed'),
      'REST: REMAINING — C1: three mains leave one queued (not-measured: duplicate answers)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C2 proven observed'),
      'REST: REMAINING — C1: three mains leave one queued (not-measured: no valid answer)');
    ctx.recorder.event('pregate-pins-and-condition-evidence', { queued: 1, superseded: 2, duplicateAnswers: 'not-measured' });
    return { ok: true };
  },
}];
