// A corrupt receipt collection must not hide an otherwise readable grid book.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGridRunTable } from '../../../kit/run-table/grids.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { envelope } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-ONE-VIEW-REST-REMAINING', title: 'Unreadable captain receipts do not hide their work',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'grid');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'broken-rows.json'), JSON.stringify({ batch: 'a', captain: 'captain-a', chunk: { envelopes: [envelope({ do: 'Work remains visible' })] }, running: {}, rows: { broken: true } }));
    const page = readGridRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'));
    assert.deepEqual(page.grids.grids.map(g => [g.captain, g.pieces.map(p => [p.work, p.state]), g.minutes, g.unread]), [
      ['captain-a', [['Work remains visible', 'unknown']], null, ['captain receipts could not be read', 'minutes could not be read for every captain turn', 'money could not be read from attributable receipts']],
    ]);
    assert.deepEqual(page.grids.unread, []);

    const done = envelope({ do: 'Captain B done work' });
    const running = envelope({ do: 'Captain B running work' });
    const waiting = envelope({ do: 'Captain B waiting work' });
    const stuck = envelope({ do: 'Captain B stuck work' });
    writeFileSync(join(dir, 'captain-b.json'), JSON.stringify({
      batch: 'b', captain: 'captain-b', chunk: { envelopes: [done, running, waiting, stuck] },
      running: { job: { job: { pieces: [envelopeId(running)] } } },
      turn: 2, endMinutes: { '1': 7, '2': 3 },
      rows: [
        { envelope: envelopeId(done), settled: 'taken', why: 'finished cleanly', money: 1.25 },
        { envelope: envelopeId(running), settled: 'unread', view: 'running', why: 'body is working', money: 2 },
        { envelope: envelopeId(waiting), settled: 'unread', view: 'waiting', why: 'waiting for a body', money: 0.5 },
        { envelope: envelopeId(stuck), settled: 'stuck', why: 'no available seat', money: 0.25 },
      ],
    }));

    const unread = envelope({ do: 'Captain C unreadable work' });
    writeFileSync(join(dir, 'captain-c.json'), JSON.stringify({
      batch: 'c', captain: 'captain-c', chunk: { envelopes: [unread] }, running: {},
      turn: 2, endMinutes: { '1': 4 },
      rows: [{ envelope: envelopeId(unread), settled: 'stuck', why: 'receipt says blocked' }, { broken: true }],
    }));
    const expanded = readGridRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'));
    const captainB = expanded.grids.grids.find(g => g.captain === 'captain-b');
    assert.deepEqual(captainB?.pieces.map(p => [p.state, p.why]), [
      ['done', 'finished cleanly'], ['running', 'body is working'], ['waiting', 'waiting for a body'], ['stuck', 'no available seat'],
    ], 'captain B shows every piece state and its reason');
    assert.equal(captainB?.minutes, 10, 'captain B shows minutes from both turns');
    assert.equal(captainB?.money, 4, 'captain B shows the sum of attributable receipt money');
    assert.deepEqual(captainB?.unread, [], 'captain B has no unread parts');

    const captainC = expanded.grids.grids.find(g => g.captain === 'captain-c');
    assert.deepEqual(captainC?.pieces.map(p => [p.state, p.why]), [['stuck', 'receipt says blocked']], 'captain C keeps readable work beside unread data');
    assert.equal(captainC?.minutes, null, 'captain C does not invent missing turn minutes');
    assert.equal(captainC?.money, null, 'captain C does not invent missing receipt money');
    assert.ok(captainC?.unread.includes('a captain receipt could not be read'), 'captain C names the unread receipt');
    assert.ok(captainC?.unread.includes('minutes could not be read for every captain turn'), 'captain C names unread minutes');
    assert.ok(captainC?.unread.includes('money could not be read from attributable receipts'), 'captain C names unread money');
    assert.deepEqual(expanded.grids.grids.map(g => g.captain), ['captain-a', 'captain-b', 'captain-c'], 'the page keeps every captain view');
    const reread = readGridRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'));
    assert.deepEqual(reread.grids, expanded.grids, 'reading again does not duplicate receipts or lose captain views');
    const repeated = envelope({ do: 'Captain D repeated receipts' });
    writeFileSync(join(dir, 'captain-d.json'), JSON.stringify({
      batch: 'd', captain: 'captain-d', chunk: { envelopes: [repeated] }, running: {},
      turn: 1, endMinutes: { '1': 0 },
      rows: [
        { envelope: envelopeId(repeated), settled: 'unread', view: 'waiting', why: 'queued', money: 0 },
        { envelope: envelopeId(repeated), settled: 'taken', why: 'finished', money: 2.5 },
      ],
    }));
    const withRepeated = readGridRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z'));
    const captainD = withRepeated.grids.grids.find(g => g.captain === 'captain-d');
    assert.deepEqual(captainD?.pieces.map(p => [p.state, p.why]), [['done', 'finished']], 'the latest receipt supplies the state');
    assert.equal(captainD?.minutes, 0, 'zero minutes remains a known value');
    assert.equal(captainD?.money, 2.5, 'all attributable receipts contribute, including a zero amount');
    assert.deepEqual(captainD?.unread, [], 'complete repeated receipts are readable');
    writeFileSync(join(dir, 'captain-d.json'), JSON.stringify({
      batch: 'd', captain: 'captain-d', chunk: { envelopes: [repeated] }, running: {},
      turn: 1, endMinutes: { '1': 0 },
      rows: [
        { envelope: envelopeId(repeated), settled: 'taken', why: 'finished', money: 2.5 },
        { envelope: 'unknown-envelope', settled: 'taken', money: 7 },
      ],
    }));
    const unattributed = readGridRunTable(ctx.universeRoot, new Date('2026-01-01T00:00:00Z')).grids.grids.find(g => g.captain === 'captain-d');
    assert.equal(unattributed?.money, null, 'an unattributable receipt cannot become a complete total');
    assert.ok(unattributed?.unread.includes('money could not be read from attributable receipts'), 'the missing attribution is visible');
    return { ok: true, reason: 'Malformed receipts stay visible while multiple captains show states, reasons, minutes, money and unread parts.' };
  },
}];
