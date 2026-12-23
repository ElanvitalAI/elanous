import { expect, test } from 'bun:test';
import { cardMap, stopAll } from './card-map.js';

test('maps rows in a stable order, including silence and sources', () => {
  const rows = [
    { place: 'mac', name: '', did: 'Made a slide: 1482.5', status: 'done' },
    { place: 'guest', name: 'Guest 1', did: 'Read 1482.5', status: 'done', source: 'sales.xlsx B2' },
    { place: 'guest', name: 'Guest 2', did: 'Waited', status: 'no-answer' },
  ] as const;
  const expected = { run: 'run-1', status: 'needs-human' as const, result: 'This Mac: Made a slide: 1482.5 — done\nGuest 1: Read 1482.5 — done (source: sales.xlsx B2)\nGuest 2: Waited — no answer', lines: ['This Mac: Made a slide: 1482.5 — done', 'Guest 1: Read 1482.5 — done (source: sales.xlsx B2)', 'Guest 2: Waited — no answer'] };
  expect(cardMap('run-1', rows)).toEqual(expected);
  expect(cardMap('run-1', rows)).toEqual(expected);
  expect(cardMap('run-1', []) .status).toBe('needs-human');
});

test('stops concurrently and reports rejection and silence', async () => {
  const called: number[] = [];
  expect(await stopAll('run-1', [async () => { called.push(1); }, async () => { called.push(2); throw Error('no'); }, () => { called.push(3); return new Promise(() => {}); }])).toEqual({ stopped: 1, unsure: 2 });
  expect(called).toEqual([1, 2, 3]);
});
