import { expect, test } from 'bun:test';
import { openDrinksList, projectOpenDrinks } from './drinks-list.js';
import type { DoorSources } from './door.js';
import type { RawAsk, RawWork } from './what-it-sees.js';

test('projects open drink questions oldest first with kind, cups, place, and request time, excluding host refusals', async () => {
  const work: RawWork[] = [
    { id: 'w-late', text: '따뜻한 물 하나랑 차 두 잔 주세요', said: '따뜻한 물 하나랑 차 두 잔 주세요', status: 'running', start: 1_700_000_020_000, summary: '', seats: [] },
    { id: 'w-old', text: '커피 두 잔 주세요', said: '커피 두 잔 주세요', status: 'running', start: 1_700_000_000_000, summary: '', seats: [] },
    { id: 'w-mid', text: 'two coffees please', said: 'two coffees please', status: 'running', start: 1_700_000_010_000, summary: '', seats: [] },
    { id: 'w-other', text: '고래 그려 주세요', said: '고래 그려 주세요', status: 'running', start: 1_699_999_990_000, summary: '', seats: [] },
  ];
  const asks: RawAsk[] = [
    { key: 'ask-late', title: '거실 손님: 따뜻한 물 하나랑 차 두 잔 주세요', work: 'w-late', reversible: true, can: ['yes', 'no'], as: 'v1' },
    { key: 'ask-old', title: '창가 손님: 커피 두 잔 주세요', work: 'w-old', reversible: true, can: ['yes', 'no'], as: 'v1' },
    { key: 'ask-mid', title: '테라스 손님: two coffees please', work: 'w-mid', reversible: true, can: ['yes', 'no'], as: 'v1' },
    { key: 'ask-other', title: '입구 손님: 고래 그려 주세요', work: 'w-other', reversible: true, can: ['yes', 'no'], as: 'v1' },
  ];
  const sources: Pick<DoorSources, 'asks' | 'work'> = {
    asks: async () => asks,
    work: async () => work,
  };

  expect(await openDrinksList(sources)).toEqual([
    { key: 'ask-old', kind: '커피', cups: 2, place: '창가', requestedAt: 1_700_000_000_000 },
    { key: 'ask-mid', kind: '커피', cups: 2, place: '테라스', requestedAt: 1_700_000_010_000 },
    { key: 'ask-late', kind: '따뜻한 물', cups: 1, place: '거실', requestedAt: 1_700_000_020_000 },
    { key: 'ask-late', kind: '차', cups: 2, place: '거실', requestedAt: 1_700_000_020_000 },
  ]);

  // Host refuses the middle drink: it leaves asks (or its work fails) and is excluded.
  asks.splice(2, 1);
  work[2] = { ...work[2]!, status: 'failed' };
  expect(await openDrinksList(sources)).toEqual([
    { key: 'ask-old', kind: '커피', cups: 2, place: '창가', requestedAt: 1_700_000_000_000 },
    { key: 'ask-late', kind: '따뜻한 물', cups: 1, place: '거실', requestedAt: 1_700_000_020_000 },
    { key: 'ask-late', kind: '차', cups: 2, place: '거실', requestedAt: 1_700_000_020_000 },
  ]);

  // Race guard: even if asks() still holds a refused key while work() already marked it failed, exclude it.
  expect(projectOpenDrinks(
    [{ key: 'ask-mid', title: '테라스 손님: two coffees please', work: 'w-mid', reversible: true, can: ['yes', 'no'], as: 'v1' }],
    work,
  )).toEqual([]);
});

test('unread door sources fail loudly instead of returning an empty list', async () => {
  const broken: Pick<DoorSources, 'asks' | 'work'> = {
    asks: async () => { throw new Error('sqlite corrupt'); },
    work: async () => [],
  };
  await expect(openDrinksList(broken)).rejects.toThrow('could not read open drinks');

  const hanging: Pick<DoorSources, 'asks' | 'work'> = {
    asks: () => new Promise(() => {}),
    work: async () => [],
  };
  const shortWait = 20;
  await expect(openDrinksList(hanging, { timeoutMs: shortWait })).rejects.toThrow('could not read open drinks');
});

test('rejects an invalid door source response instead of returning an empty list', async () => {
  const invalid: Pick<DoorSources, 'asks' | 'work'> = {
    asks: async () => undefined as never,
    work: async () => [],
  };
  await expect(openDrinksList(invalid)).rejects.toThrow('could not read open drinks');
});

test('malformed or stale entries are skipped without blocking valid open drinks', () => {
  const now = 1_700_000_100_000;
  const ageWindow = 60_000;
  const result = projectOpenDrinks(
    [
      { key: 'bad-place', title: '커피 한 잔 주세요', requestedAt: 1_700_000_050_000, reversible: true, can: ['yes', 'no'], as: 'v1' },
      { key: 'stale', title: '창가 손님: 커피 한 잔 주세요', requestedAt: 1_699_000_000_000, reversible: true, can: ['yes', 'no'], as: 'v1' },
      { key: 'good', title: '안방 손님: 주스 세 잔 주세요', requestedAt: 1_700_000_080_000, reversible: true, can: ['yes', 'no'], as: 'v1' },
    ],
    [],
    { now: () => now, maxAgeMs: ageWindow },
  );
  expect(result).toEqual([
    { key: 'good', kind: '주스', cups: 3, place: '안방', requestedAt: 1_700_000_080_000 },
  ]);
});
