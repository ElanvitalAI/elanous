import { expect, test } from 'bun:test';
import { actingDoor, computePressure, handCensus, resolveTarget, sustainedDemand } from './pressure.js';

const owners = { ready: { owner: 'BRD', doors: ['eln release checklist list', 'eln release checklist move'] }, land: { owner: 'TRAIN-MANAGER', doors: ['eln work block'] } };
const now = new Date('2026-12-16T00:00:00Z');

test('phase target wins · need = target ÷ yield · first short stage gets the acting door and due', () => {
  const p = computePressure({ target: resolveTarget(30, 50), order: ['ready', 'land'], owners, dueMin: 60, now, supplier: 'GUARDIAN',
    facts: [{ stage: 'ready', ratePerH: 50, yieldToLand: 0.5 }, { stage: 'land', ratePerH: 40 }] });
  expect(p.rows[0]).toMatchObject({ stage: 'ready', needPerH: 60, state: 'short', yieldMeasured: true });
  expect(p.first).toMatchObject({ stage: 'ready', owner: 'BRD', door: 'eln release checklist move', supplier: null, due: '2026-12-16T01:00:00.000Z' });
});

test('unmeasured stage is blind (red) and named in front of the first short one', () => {
  const p = computePressure({ target: resolveTarget(null, 20), order: ['ready', 'land'], owners, dueMin: 30, now, supplier: 'GUARDIAN',
    facts: [{ stage: 'ready', ratePerH: null }, { stage: 'land', ratePerH: 5 }] });
  expect(p.target.source).toBe('standing');
  expect(p.blind).toEqual([{ stage: 'ready', owner: 'BRD', why: expect.stringContaining('unmeasured — red') }]);
  expect(p.first?.stage).toBe('land');
});

test('sustained demand = window median · census by behaviour · acting door skips reads', () => {
  expect(sustainedDemand([6, 7, 6, 5, 0])).toBe(6);
  expect(sustainedDemand([])).toBeNull();
  expect(handCensus([
    { id: 'a', holdsCell: false, workNextAgeMin: 2, progressAgeMin: null, pane: false },
    { id: 'b', holdsCell: true, workNextAgeMin: null, progressAgeMin: 45, pane: true },
    { id: 'c', holdsCell: true, workNextAgeMin: null, progressAgeMin: 5, pane: false },
  ], 15, 30)).toEqual({ asking: ['a'], stalled: ['b'] });
  expect(actingDoor(['eln job status', 'eln msg post', 'eln job dispatch'])).toBe('eln job dispatch');
  expect(actingDoor(['eln release checklist list', 'eln msg post'])).toBe('eln msg post');
});
