// TM-LEVERS-FROM-REFUSAL-TAXONOMY — the five tracked bottlenecks each name one of the three levers, and a class with no lever
// leaves one Rx row. Expectations are independent literals. The mutation (the mapped lever unwired AND the row skipped) is red.
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRx, rxPath, loadElanLedgerPolicy } from '../../kit/elan-ledger/index.js';
import { applyTaxonomyRemedies, TAXONOMY_LEVER, type SuperviseAct } from './refusals.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { livePorts } from './live.js';
import { emptyTrainResult, trainHandlers } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import type { SelfLever } from '../../kit/elan-organ/self-breach-act.js';

const NOW = new Date('2026-12-19T06:00:00.000Z');
const act = (code: string, over: Partial<SuperviseAct> = {}): SuperviseAct => ({
  act: 'repair', code, category: 'land', to: 'TRAIN-MANAGER', step: 0, count: 24, prs: 6, hosts: [], reason: 'top-1 of 24',
  ...over,
});
const ok: SelfLever = { pull: () => ({ ok: true, why: 'moved' }) };

describe('taxonomy remedy — five bottlenecks, three levers', () => {
  test('each tracked class names its lever and a wired lever pulls with no row', () => {
    expect(TAXONOMY_LEVER).toEqual({
      'train.check:red': 'land-order-pin',
      'train.conflict': 'land-repair-lane',
      'no-receipt': 'land-stack-rebind',
      'win-real-machine-missing': 'land-repair-lane',
      'tsc-timeout:no-free-slot': 'land-order-pin',
    });
    const root = mkdtempSync(join(tmpdir(), 'tm-tax-'));
    const levers = { 'land-order-pin': ok, 'land-repair-lane': ok, 'land-stack-rebind': ok };
    const got = applyTaxonomyRemedies(Object.keys(TAXONOMY_LEVER).map(code => act(code)), { stateRoot: root, levers, now: NOW });
    expect(got.map(r => [r.code, r.lever, r.pulled, r.rx])).toEqual([
      ['train.check:red', 'land-order-pin', true, null],
      ['train.conflict', 'land-repair-lane', true, null],
      ['no-receipt', 'land-stack-rebind', true, null],
      ['win-real-machine-missing', 'land-repair-lane', true, null],
      ['tsc-timeout:no-free-slot', 'land-order-pin', true, null],
    ]);
    expect(readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()))).toEqual([]);
  });

  test('a class with no lever leaves one Rx row: cause, owner, due, machine verify', () => {
    const root = mkdtempSync(join(tmpdir(), 'tm-tax-'));
    const got = applyTaxonomyRemedies([act('review-required', { category: 'review', to: 'REVIEW-LOOP' })], { stateRoot: root, levers: {}, now: NOW });
    expect(got.map(r => [r.owner, r.lever, r.pulled, r.rx])).toEqual([['REVIEW-LOOP', null, false, 'tm:taxonomy:review-required@2026-12-19T06']]);
    const row = readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()))[0]!;
    expect(row.actor).toBe('REVIEW-LOOP');
    expect(row.symptom.startsWith('review-required · review · 24x/6PR')).toBe(true);
    expect(row.due).toBe('2026-12-19T07:00:00.000Z');
    expect(row.verify).toBe('land_refusal_top1_cleared_1h measured');
    // the same hour again does not write a second row
    applyTaxonomyRemedies([act('review-required', { category: 'review', to: 'REVIEW-LOOP' })], { stateRoot: root, levers: {}, now: new Date(NOW.getTime() + 600_000) });
    expect(readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()))).toHaveLength(1);
  });

  test('an unclassified class is a TC defect row · a zero count and a cleared act do nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'tm-tax-'));
    const got = applyTaxonomyRemedies([
      act('brand-new-gap', { category: 'unclassified-refusal', to: 'TRAIN-MANAGER' }),
      act('review-required', { count: 0, category: 'review', to: 'REVIEW-LOOP' }),
      act('merge-conflict', { act: 'cleared', to: null }),
    ], { stateRoot: root, levers: {}, now: NOW });
    expect(got.map(r => [r.code, r.owner])).toEqual([['brand-new-gap', 'TC']]);
  });

  test('MUTATION: the mapped lever unwired and the row not written is red', () => {
    const root = mkdtempSync(join(tmpdir(), 'tm-tax-'));
    const got = applyTaxonomyRemedies([act('train.conflict')], { stateRoot: root, levers: {}, now: NOW });
    // red if the class is silent: no pull and no row
    expect(got.length).toBe(1);
    expect(got[0]!.pulled).toBe(false);
    expect(got[0]!.rx).toBe('tm:taxonomy:train.conflict@2026-12-19T06');
    expect(got[0]!.why).toBe('lever land-repair-lane not wired');
    expect(got[0]!.owner).toBe('TC');
  });
});

test('livePorts routes a ledger refusal through adapt to the universe Rx ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tm-live-'));
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
  const ports = livePorts(policy, {
    stateRoot: root, seatState: root, repo: root, tools: root, ledgerFile: join(root, 'train.jsonl'),
    landLock: join(root, 'land.lk'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'lessons.md'),
  });
  ports.supervise!.act = undefined; // Exercise the legacy taxonomy lever adapter.
  ports.now = () => NOW.getTime();
  ports.supervise!.post = () => 'signal';
  expect(Object.keys(ports.supervise!.remedy!.levers).sort()).toEqual(['land-order-pin', 'land-repair-lane', 'land-stack-rebind']);
  const rows = Array.from({ length: 24 }, (_, i) => JSON.stringify({
    event: 'decision', action: 'wait', cls: 'review-required', pr: 48000 + i % 6, mode: 'live', at: NOW.toISOString(),
  }));
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), rows.join('\n') + '\n');
  await trainHandlers([], ports, policy, emptyTrainResult())['land-train-adapt']!({} as never);
  const rx = readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
  expect(rx.map(r => r.id)).toEqual(['tm:taxonomy:review-required@2026-12-19T06']);
  expect(rx[0]!.symptom).toContain('#48000');
});

test('adapt recovers an interrupted claim on a still-open pattern in the same hour', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tm-interrupted-'));
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
  const ledgerFile = join(root, 'train.jsonl');
  const ports = livePorts(policy, {
    stateRoot: root, seatState: root, repo: root, tools: root, ledgerFile,
    landLock: join(root, 'land.lk'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'lessons.md'),
  });
  ports.supervise!.act = undefined; // Exercise the legacy taxonomy lever adapter.
  ports.now = () => NOW.getTime();
  const code = 'review-required';
  const dir = join(root, 'land-graph', 'taxonomy', '2026-12-19T06');
  mkdirSync(dir, { recursive: true });
  const id = 'tm:taxonomy:review-required@2026-12-19T06';
  const release = tryAdvisoryFileLock(join(dir, createHash('sha256').update(code).digest('hex')))!;
  writeFileSync(ledgerFile, JSON.stringify({ event: 'train.supervise', at: NOW.toISOString(),
    ...act(code, { category: 'review', to: 'REVIEW-LOOP', prIds: [48000] }) }) + '\n');
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), Array.from({ length: 24 }, (_, i) => JSON.stringify({
    event: 'decision', action: 'wait', cls: code, pr: 48000 + i % 6, at: NOW.toISOString(),
  })).join('\n'));
  const tick = () => trainHandlers([], ports, policy, emptyTrainResult())['land-train-adapt']!({} as never);
  try {
    await tick();
    expect(ports.history!().some(r => r.event === 'train.taxonomy')).toBe(false);
  } finally { release(); } // same on-disk state as exit immediately after claim
  await tick();
  await tick();
  expect(readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy())).map(r => r.id)).toEqual([id]);
  expect(ports.history!().filter(r => r.event === 'train.taxonomy')).toHaveLength(1);
});

test('one pull and side effect per class and UTC hour across fresh ports', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'tm-once-'));
  const file = join(stateRoot, 'effects');
  let calls = 0;
  const run = (now: Date) => applyTaxonomyRemedies([act('train.conflict', { prIds: [48000] })], {
    stateRoot, now, levers: { 'land-repair-lane': { pull() {
      calls++;
      appendFileSync(file, 'wake\n');
      return { ok: true, why: 'woken' };
    } } },
  });
  expect(run(NOW)[0]?.pulled).toBe(true);
  expect(run(new Date(NOW.getTime() + 600_000))).toEqual([]);
  expect(calls).toBe(1);
  expect(readFileSync(file, 'utf8')).toBe('wake\n');
  expect(run(new Date(NOW.getTime() + 3_600_000))[0]?.pulled).toBe(true);
  expect(calls).toBe(2);
  expect(readFileSync(file, 'utf8')).toBe('wake\nwake\n');
});
