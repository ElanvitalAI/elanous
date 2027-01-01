import { expect, test } from 'bun:test';
import { runBothHands } from './both-hands.js';

test('stopping Windows leaves independent Mac work running', async () => {
  const stop = new AbortController();
  const calls: string[] = [];
  const rows = await runBothHands([
    { id: 'win1', hand: 'windows' }, { id: 'win2', hand: 'windows' }, { id: 'mac', hand: 'mac' },
  ], {
    signal: new AbortController().signal, handSignals: { windows: stop.signal }, now: () => 1,
    windows: async part => { calls.push(part.id); stop.abort(); return Buffer.from('x'); },
    mac: async part => { calls.push(part.id); return Buffer.from('y'); },
  });
  expect(rows.map(row => row.status)).toEqual(['stopped', 'stopped', 'done']);
  expect(calls.sort()).toEqual(['mac', 'win1']);
});

test('a stop during the Mac safety check prevents Mac input', async () => {
  const stop = new AbortController();
  const calls: string[] = [];
  const rows = await runBothHands([{ id: 'mac', hand: 'mac' }, { id: 'windows', hand: 'windows' }], {
    signal: new AbortController().signal, handSignals: { mac: stop.signal }, now: () => 1,
    macWatch: { personActive: () => true, front: () => 'Notes' },
    macYield: { goOn: async () => { stop.abort(); return true; } },
    mac: async () => { calls.push('mac'); return Buffer.from('mac'); },
    windows: async () => { calls.push('windows'); return Buffer.from('windows'); },
  });
  expect(calls).toEqual(['windows']);
  expect(rows.map(row => row.status)).toEqual(['stopped', 'done']);
});
