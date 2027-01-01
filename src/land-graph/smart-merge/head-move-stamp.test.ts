import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queueHeadMoves } from './head-move.js';
import type { PrInfo } from '../land-graph.js';

test('given-up heads get a new turn only after the solver stamp changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'head-stamp-'));
  const file = join(root, 'land-graph', 'head-moves.jsonl');
  const pr = (number: number) => ({ number, head: `head${number}`, state: 'OPEN', base: 'main', headRef: `pr${number}`, title: 'change', headMove: 'CONFLICTING', draft: false }) as PrInfo;
  const p = pr(1), fresh = pr(2), red = pr(3);
  const old = { at: 1, observed: 1, pr: 1, head: p.head, event: 'clash', why: 'given up after 3 tries', stamp: 'old' };
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(file, JSON.stringify(old) + '\n' + JSON.stringify({ ...old, pr: 3, head: red.head, why: 'branch red' }) + '\n');
    const asked: number[] = [];
    queueHeadMoves(root, [p, red, fresh], 10_000_000, new Set(), () => false, x => { asked.push(x.number); return 'ok'; }, 'main');
    expect(asked).toEqual([2, 1]);
    const rows = readFileSync(file, 'utf8').trim().split('\n').map(x => JSON.parse(x));
    const stamp = rows.at(-1).stamp;
    expect(stamp).toMatch(/^[a-f0-9]{12}$/);
    const retries = [1, 2, 3].map(i => ({ ...old, event: 'retry', at: i, observed: i, stamp }));
    writeFileSync(file, [...retries, { ...old, stamp }].map(x => JSON.stringify(x)).join('\n') + '\n');
    asked.length = 0;
    queueHeadMoves(root, [p], 20_000_000, new Set(), () => false, x => { asked.push(x.number); return 'ok'; }, 'main');
    expect(asked).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('revived retries remain behind never-asked heads and two timeouts consume a try', async () => {
  const { notMeasuredHeadMove } = await import('./head-move.js');
  const root = mkdtempSync(join(tmpdir(), 'head-revived-'));
  const ledger = join(root, 'land-graph', 'head-moves.jsonl');
  const pr = (number: number) => ({ number, head: `head${number}`, state: 'OPEN', base: 'main', headRef: `pr${number}`, title: 'change', headMove: 'CONFLICTING', draft: false }) as PrInfo;
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(ledger, JSON.stringify({ at: 1, observed: 1, pr: 1, head: 'head1', event: 'clash', why: 'given up after 3 tries', stamp: 'old' }) + '\n');
    queueHeadMoves(root, [pr(1)], 10_000_000, new Set(), () => false, () => 'ok', 'main');
    const submitted = JSON.parse(readFileSync(ledger, 'utf8').trim().split('\n').at(-1)!);
    notMeasuredHeadMove(root, pr(1), submitted.observed, 10_000_001);
    const asked: number[] = [];
    queueHeadMoves(root, [pr(1), pr(2)], 30_000_000, new Set(), () => false, p => { asked.push(p.number); return 'ok'; }, 'main');
    expect(asked).toEqual([2, 1]);
    const retry = JSON.parse(readFileSync(ledger, 'utf8').trim().split('\n').at(-1)!);
    expect(retry.revived).toBe(true);
    notMeasuredHeadMove(root, pr(1), retry.observed, 30_000_001);
    queueHeadMoves(root, [pr(1)], 50_000_000, new Set(), () => false, () => 'ok', 'main');
    const last = JSON.parse(readFileSync(ledger, 'utf8').trim().split('\n').at(-1)!);
    notMeasuredHeadMove(root, pr(1), last.observed, 50_000_001);
    queueHeadMoves(root, [pr(1)], 70_000_000, new Set(), () => false, () => { throw Error('must give up'); }, 'main');
    expect(JSON.parse(readFileSync(ledger, 'utf8').trim().split('\n').at(-1)!).why).toContain('given up after 3 tries');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a head given up before is asked once by a new solver, and a try without an answer is not that once', () => {
  const root = mkdtempSync(join(tmpdir(), 'head-once-'));
  const file = join(root, 'land-graph', 'head-moves.jsonl');
  const p = { number: 1, head: 'head1', state: 'OPEN', base: 'main', headRef: 'pr1', title: 'change', headMove: 'CONFLICTING', draft: false } as PrInfo;
  const rows = () => readFileSync(file, 'utf8').trim().split('\n').map(x => JSON.parse(x));
  let now = 10_000_000, asked = 0;
  const turn = () => { queueHeadMoves(root, [p], now, new Set(), () => false, () => { asked++; return 'ok'; }, 'main'); now += 86_400_000; };
  const ends = (why: string) => { writeFileSync(file, readFileSync(file, 'utf8') + JSON.stringify({ ...rows().at(-1), event: 'retry', why, at: now }) + '\n'); now += 86_400_000; };
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(file, JSON.stringify({ at: 1, observed: 1, pr: 1, head: p.head, event: 'clash', why: 'given up after 3 tries', stamp: 'old' }) + '\n');
    turn(); expect(asked).toBe(1);
    ends('not measured on two servers'); turn(); expect(asked).toBe(2);   // nobody judged it
    ends('merge-conflict'); turn(); turn(); expect(asked).toBe(2);
    expect(rows().at(-1)).toMatchObject({ event: 'clash', revived: true, why: 'given up after 2 tries: merge-conflict' });
    // the next version of the solver asks again, once
    writeFileSync(file, rows().map(r => JSON.stringify({ ...r, stamp: 'older' })).join('\n') + '\n');
    turn(); expect(asked).toBe(3);
    ends('verify-red'); turn(); turn(); expect(asked).toBe(3);
    // a head that was never given up gets two answers
    writeFileSync(file, ''); asked = 0;
    for (let i = 0; i < 5; i++) { turn(); if (rows().at(-1).event === 'submitted') ends('merge-conflict'); }
    expect(asked).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
