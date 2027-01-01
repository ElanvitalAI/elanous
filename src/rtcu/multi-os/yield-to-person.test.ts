import { test, expect } from 'bun:test';
import { runBothHands } from './both-hands.js';

test('a person active at the Mac must prevent Mac input while Windows continues', async () => {
  let macInputs = 0;
  let windowsCompleted = false;
  const cards: string[] = [];
  const rows = await runBothHands([{ id: 'mac', hand: 'mac' }, { id: 'windows', hand: 'windows' }], {
    signal: new AbortController().signal,
    now: () => 0,
    windows: async () => { windowsCompleted = true; return Buffer.from('windows result'); },
    mac: async () => { macInputs++; return Buffer.from('mac result'); },
    macWatch: { personActive: () => true, front: () => 'Notes' },
    macYield: { onCard: card => { cards.push(card.message); } },
  });
  expect(windowsCompleted).toBe(true);
  expect(cards[0]).toBe('Mac waits for you, Windows goes on');
  expect(macInputs, `Expected no Mac input while the person is active; observed ${macInputs}`).toBe(0);
  expect(rows[0]).toMatchObject({ status: 'blocked', why: 'Expected a bounded wait or go on; observed no safe way to resume' });
});

test('the Mac resumes after quiet time only when its window is unchanged', async () => {
  let now = 0;
  let active = true;
  let macInputs = 0;
  let focusCalls = 0;
  const cards: string[] = [];
  const rows = await runBothHands([{ id: 'windows', hand: 'windows' }, { id: 'mac', hand: 'mac' }], {
    signal: new AbortController().signal,
    now: () => now,
    windows: async () => Buffer.from('windows result'),
    mac: async () => { macInputs++; return Buffer.from('mac result'); },
    macWatch: { personActive: () => active, front: () => 'Job window' },
    macYield: {
      quietMs: 5,
      maxWaitMs: 20,
      wait: async ms => { now += ms; if (now >= 10) active = false; },
      focusWindow: front => { focusCalls++; return front === 'Job window'; },
      onCard: card => { cards.push(card.message); },
    },
  });
  expect(rows.map(row => row.status)).toEqual(['done', 'done']);
  expect(macInputs).toBe(1);
  expect(focusCalls).toBe(1);
  expect(now).toBe(10);
  expect(cards).toEqual(['Mac waits for you, Windows goes on']);
});

test('a changed job window is offered for later without sending Mac input', async () => {
  let active = true;
  let front = 'Job window';
  let macInputs = 0;
  const rows = await runBothHands([{ id: 'windows', hand: 'windows' }, { id: 'mac', hand: 'mac' }], {
    signal: new AbortController().signal,
    now: () => 0,
    windows: async () => Buffer.from('windows result'),
    mac: async () => { macInputs++; return Buffer.from('mac result'); },
    macWatch: { personActive: () => active, front: () => front },
    macYield: {
      quietMs: 5,
      maxWaitMs: 10,
      wait: async () => { active = false; front = 'Person window'; },
    },
  });
  expect(rows[0]).toMatchObject({ status: 'done' });
  expect(rows[1]).toMatchObject({ status: 'blocked' });
  expect(rows[1]?.why).toContain('Expected the job window Job window unchanged; observed Person window');
  expect(macInputs).toBe(0);
});

test('a person active past the maximum wait is offered the Mac part later', async () => {
  let waits = 0;
  let macInputs = 0;
  const rows = await runBothHands([{ id: 'windows', hand: 'windows' }, { id: 'mac', hand: 'mac' }], {
    signal: new AbortController().signal,
    now: () => waits,
    windows: async () => Buffer.from('windows result'),
    mac: async () => { macInputs++; return Buffer.from('mac result'); },
    macWatch: { personActive: () => true, front: () => 'Job window' },
    macYield: { quietMs: 5, maxWaitMs: 10, wait: async () => { waits += 5; } },
  });
  expect(rows[0]).toMatchObject({ status: 'done' });
  expect(rows[1]).toMatchObject({ status: 'blocked', why: 'Expected the person to become quiet within 10ms; observed continued Mac activity' });
  expect(macInputs).toBe(0);
});

test('go on permits the Mac step immediately', async () => {
  let macInputs = 0;
  const rows = await runBothHands([{ id: 'mac', hand: 'mac' }], {
    signal: new AbortController().signal,
    now: () => 0,
    windows: async () => Buffer.from('unused'),
    mac: async () => { macInputs++; return Buffer.from('mac result'); },
    macWatch: { personActive: () => true, front: () => 'Job window' },
    macYield: { goOn: () => true },
  });
  expect(rows[0]?.status).toBe('done');
  expect(macInputs).toBe(1);
});
