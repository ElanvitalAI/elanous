import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGridRunTable } from '../../../kit/run-table/grids.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { envelope } from '../fleet/grid-work-envelope.js';
import { simWorldScenarios as previous } from './grid-one-view-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-GRID-ONE-VIEW-REST-REMAINING', title: 'Captain work and attributable receipt amounts on the run table',
  async run(ctx) {
    const prior = await previous[0]!.run(ctx);
    assert.equal(prior.ok, true, 'the earlier scene remains green');
    const done = envelope({ do: 'Done' }), stuck = envelope({ do: 'Stuck' }), running = envelope({ do: 'Running' }), waiting = envelope({ do: 'Waiting' });
    const dir = join(ctx.universeRoot, 'loop-agents', 'grid');
    writeFileSync(join(dir, 'complete.json'), JSON.stringify({ batch: 'complete', captain: 'captain-complete', chunk: { envelopes: [done, stuck, running, waiting] }, running: { job: { job: { pieces: [envelopeId(running)] } } }, turn: 2, endMinutes: { '1': 7, '2': 3 }, rows: [
      { envelope: envelopeId(done), settled: 'taken', why: 'finished', money: 1.25 },
      { envelope: envelopeId(stuck), settled: 'stuck', why: 'no seat', money: 2 },
      { envelope: envelopeId(running), settled: 'unread', view: 'running', why: 'working', money: 0 },
      { envelope: envelopeId(waiting), settled: 'unread', view: 'waiting', why: 'no body', money: 0.5 },
    ] }));
    writeFileSync(join(dir, 'partial.json'), JSON.stringify({ batch: 'partial', captain: 'captain-partial', chunk: { envelopes: [done, stuck] }, running: {}, endMinutes: { '1': 4 }, rows: [
      { envelope: envelopeId(done), settled: 'taken', money: 5 },
      { envelope: envelopeId(stuck), settled: 'stuck', why: 'blocked' },
    ] }));
    const page = readGridRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'));
    const complete = page.grids.grids.find(g => g.captain === 'captain-complete');
    assert.deepEqual(complete?.pieces.map(p => [p.state, p.why]), [['done', 'finished'], ['stuck', 'no seat'], ['running', 'working'], ['waiting', 'no body']], 'work states and reasons');
    assert.equal(complete?.minutes, 10, 'minutes across captain turns');
    assert.equal(complete?.money, 3.75, `expected attributable receipt money 3.75; observed ${complete?.money}`);
    assert.deepEqual(complete?.unread, [], 'complete amounts are not called unread');
    const partial = page.grids.grids.find(g => g.captain === 'captain-partial');
    assert.equal(partial?.money, null, 'an incomplete amount is not a complete total');
    assert.ok(partial?.unread.includes('money could not be read from attributable receipts'), 'missing amount is named');
    return { ok: true, reason: 'The earlier unread-receipt check and captain work, minutes, money and unread amounts are visible.' };
  },
}];
