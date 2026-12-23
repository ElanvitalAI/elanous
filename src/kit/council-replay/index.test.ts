import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { asItWas, blind, decideWith, gradeOne, nothing, replay, type Decide, type LeverPolicy, type Meeting, type StageIn } from './index.js';

const policy = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/council-levers.yaml'), 'utf8')) as LeverPolicy;
const at = '2026-12-22T22:00:00.000Z', r = (value: number | null) => ({ value, at, source: 'x' });
const stage = (x: Partial<StageIn> = {}): StageIn => ({ id: 'pregate', owner: 'GATE-DESK', lever: 'gate-room-request', target: 700, red: true, room: 5, running: 3,
  shown: r(30), queue: r(40), read: { value: 30, queue: 40, target: 100, red: true }, true: r(30), ...x });
const meeting = (x: Partial<Meeting> = {}): Meeting => ({ at, stages: [stage()], levers: [], ordered: [{ stage: 'pregate', lever: 'gate-room-request' }],
  after: [{ lever: 'gate-room-request', at, result: 'pulled', why: '' }], ...x });
const full = decideWith(policy, { context: true, sight: true, logic: true });

test('a lever that has work is named, and one with nothing to do is not', () => {
  expect(full(blind(meeting()))[0]).toMatchObject({ choice: 'act', lever: 'gate-room-request' });
  expect(full(blind(meeting({ stages: [stage({ queue: r(1), running: 1 })] })))[0]).toMatchObject({ choice: 'none' });
});

test('the decision never sees the truth or what happened next', () => {
  const seen: Meeting[] = [], spy: Decide = m => { seen.push(m); return []; };
  replay([meeting()], spy);
  expect(JSON.stringify(seen)).not.toMatch(/"true"|"trueQueue"|"after"|"ordered"/);
});

test('a number nobody measured is «unknown», never 0', () => {
  const m = meeting({ stages: [stage({ read: { value: null, queue: null, target: 100, red: null } })] });
  expect(full(blind(m))[0]!.choice).toBe('unknown');
  expect(replay([m], full)).toMatchObject({ right: 0, wrong: 0, unknown: 1 });
});

test('handing over to an owner without a command is a wrong answer, and leaving out a lever that ran is a wrong one', () => {
  const idle = meeting({ after: [], stages: [stage({ queue: r(1), running: 1 })] });
  expect(replay([idle], full)).toMatchObject({ right: 0, wrong: 1, handed: 1, missed: 0 });
  expect(replay([meeting()], nothing)).toMatchObject({ right: 0, wrong: 1, missed: 1 });
});

test('a wrong number makes the decision wrong, whatever it chose', () => {
  const m = meeting({ stages: [stage({ id: 'land', owner: 'TRAIN-MANAGER', true: r(45) })] });
  expect(gradeOne({ stage: 'land', choice: 'none', cause: '', on: 0, target: 50 }, m).grade).toBe('wrong');
});

test('without another ledger there is no answer, and one is not close to two', () => {
  const g = (on: number, real: number | null) => gradeOne({ stage: 'pregate', choice: 'none', cause: '', on, target: 100 }, meeting({ after: [], stages: [stage({ id: 'pregate', true: r(real) })] })).grade;
  expect(g(30, null)).toBe('unknown');
  expect(gradeOne({ stage: 'land', choice: 'none', cause: '', on: 2, target: 1 }, meeting({ after: [], stages: [stage({ id: 'land', true: r(1), read: { value: 2, queue: 0, target: 1, red: false } })] }))).toMatchObject({ grade: 'wrong', why: 'it read 2, the ledger says 1' });
});

test('a lever that failed in the last day is not named again, also when it seems to have work', () => {
  const m = meeting({ levers: [{ lever: 'gate-room-request', at: '2026-12-22T20:00:00.000Z', result: 'failed', why: 'no room asked' }] });
  expect(full(blind(m))[0]).toMatchObject({ choice: 'none' });
});

test('every lever of the policy can be asked whether it has work', () => {
  const p = (id: string, x: Partial<StageIn>) => full(blind(meeting({ stages: [stage({ id, ...x })], levers: [{ lever: 'reviewer-swap', at: '2026-12-22T21:00:00.000Z', result: 'pulled', why: '' }] })))[0]!.choice;
  expect(policy.levers.map(l => p(l.stage, {}))).toEqual(policy.levers.map(() => 'act'));
});

test('a lever of the stage that ran without an order was missed too', () => {
  expect(replay([meeting({ ordered: [] })], nothing)).toMatchObject({ wrong: 1, missed: 1 });
});

test('the same wrong order twice is counted', () => {
  const m = (h: number) => meeting({ at: `2026-12-22T${h}:00:00.000Z`, after: [{ lever: 'gate-room-request', at, result: 'failed', why: 'no room asked' }] });
  expect(replay([m(20), m(21), m(22)], asItWas)).toMatchObject({ acts: 3, actsRight: 0, repeated: 2 });
});
