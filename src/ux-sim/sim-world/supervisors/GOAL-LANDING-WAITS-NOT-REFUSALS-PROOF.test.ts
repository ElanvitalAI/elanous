import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAudit } from '../../../kit/landing-audit/live.js';
import type { AuditRow } from '../../../kit/landing-audit/index.js';
import { managerLedgerTick } from '../../../land-graph/train/manager-act.js';

// Both real entry points read one ledger, in the shapes train.jsonl had on 2026-12-22. Only the mail runner is a recorder.
const NOW = Date.parse('2026-12-22T03:06:00Z');
const at = (min: number, now = NOW) => new Date(now - min * 60_000).toISOString();
const head = (n: number) => (1000 + n).toString(16).padEnd(40, '0');
const prev = process.env.ELANOUS_STATE_DIR;
let root: string, mail: string[][];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'land-waits-')); mail = [];
  process.env.ELANOUS_STATE_DIR = root;
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  for (const f of ['ledger.jsonl', 'train.jsonl']) writeFileSync(join(root, 'land-graph', f), '');
});
afterEach(() => {
  if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
  rmSync(root, { recursive: true, force: true });
});
const write = (file: 'ledger' | 'train', ...rows: object[]) => appendFileSync(join(root, 'land-graph', file + '.jsonl'), rows.map(r => JSON.stringify(r) + '\n').join(''));
const queued = (pr: number, min: number, now = NOW) => ({ at: at(min, now), event: 'train.parked', pr, head: head(pr), jobKey: 'cheap-check-4b51c724cad0952b', why: 'hold: cheap-check-4b51c724cad0952b queued' });
const inQueue = (pr: number, min: number) => ({ at: at(min), event: 'train.green-intake-skip', pr, head: head(pr), why: 'in-queue' });
const refused = (pr: number, min: number) => ({ at: at(min), event: 'decision', action: 'refuse', cls: 'merge-conflict', pr, head: head(pr), why: 'merge-tree conflict' });
const audit = (now = NOW) => runAudit({ stateRoot: root, nowMs: now, branchOf: () => null, run: argv => { mail.push([...argv]); return { rc: 0, out: '' }; } }) as AuditRow;
const lines = (row: AuditRow) => row.waits?.map(w => [w.id, w.owner, w.count, w.oldest.pr, w.oldest.min, w.over]);
const acted: string[] = [];
const manager = () => managerLedgerTick(root, new Date(NOW), new Proxy({}, { get: (_, door) => async () => { acted.push(String(door)); return 'recorded'; } }) as never);
const waits = () => {
  write('train', ...[1, 2, 3].flatMap(pr => [queued(pr, 20), queued(pr, 5)]), ...[11, 12].flatMap(pr => [inQueue(pr, 15), inQueue(pr, 2)]),
    { at: at(3), event: 'train.intake-skip', skipped: [{ pr: 21, kind: 'defer', reason: 'size', why: 'train composition: size' }] },
    { at: at(3), event: 'train.green-intake-skip', pr: 31, head: head(31), why: 'draft' });
};

test('only waits: neither organ has a first refusal, and each names the lines, their oldest wait and their owner', async () => {
  waits();
  const row = audit(), tick = await manager();
  expect([row.total, row.top, row.first, row.escalate, row.acts]).toEqual([0, [], null, null, []]);
  expect([tick.counts, tick.decisions]).toEqual([[], []]);
  expect(lines(row)).toEqual([
    ['gate-check-queue', 'GATE-DESK', 3, 1, 20, 0], ['train-queue', 'TRAIN-MANAGER', 3, 11, 15, 0], ['draft', 'author', 1, 31, 3, 0]]);
  expect(tick.waits).toEqual(row.waits!);
  expect(mail).toEqual([]);
});

test('one real refusal among many waits is the first class of both organs', async () => {
  waits();
  write('ledger', refused(41, 4));
  const row = audit(), tick = await manager();
  expect(row.first).toMatchObject({ class: 'repair-lane-conflict', count: 1 });
  expect(tick.counts.map(c => [c.code, c.count])).toEqual([['merge-conflict', 1]]);
});

test('a line that ended badly is still a refusal', async () => {
  const tmDir = join(root, 'loop-agents', 'train-manager');
  mkdirSync(tmDir, { recursive: true });
  const tmTick = join(tmDir, 'train-supervision.json');
  writeFileSync(tmTick, '{}');
  utimesSync(tmTick, new Date(NOW), new Date(NOW));
  write('train', { at: at(3), event: 'train.intake-skip', skipped: [{ pr: 21, kind: 'defer', reason: 'resolution-missing', why: 'queue resolution did not return a result' }] },
    { ...queued(5, 4), why: 'hold: cheap-check-4b51c724cad0952b unmeasured' });
  const row = audit();
  expect(row.first).toMatchObject({ class: 'check-unmeasured', count: 1, owner: 'TRAIN-MANAGER' });
  expect(row.acts).toEqual([]);
  expect(row.escalate).toBeNull();
  expect(mail).toEqual([]);
  expect((await manager()).counts.map(c => c.code)).toEqual(['resolution-missing']);
});

test('a line over its target goes to the door owner once, then one step up while the same PR is still the oldest', () => {
  write('train', queued(1, 50), queued(1, 10), queued(2, 5));
  const first = audit();
  expect(lines(first)).toEqual([['gate-check-queue', 'GATE-DESK', 2, 1, 50, 1]]);
  expect(mail.map(m => m[m.indexOf('--to') + 1])).toEqual(['GATE-DESK']);
  expect(mail[0]!.at(-1)).toContain('2 waiting · 1 over 30 min · oldest #1');
  const later = NOW + 40 * 60_000;
  write('train', queued(1, 1, later));
  audit(later);
  expect(mail.map(m => m[m.indexOf('--to') + 1])).toEqual(['GATE-DESK', 'TC']);
});

test('historical prefixed shadow verdicts are hand-line waits, not other holds', () => {
  write('train', { at: at(3), event: 'train.parked', pr: 42, head: head(42), why: 'hold: shadow: the hand line lands this PR (system share 50%)' });
  const row = audit();
  expect(row.top).toEqual([]);
  expect(lines(row)).toEqual([['hand-line', 'TRAIN-MANAGER', 1, 42, 3, 0]]);
});

test('a PR that landed, or a new head, starts no old wait', () => {
  write('train', queued(1, 50), queued(2, 50), queued(3, 90), { at: at(8), event: 'train.landed', pr: 1 }, { ...queued(2, 6), head: head(99) });
  expect(lines(audit())).toEqual([['gate-check-queue', 'GATE-DESK', 1, 2, 6, 0]]);
  expect(mail).toEqual([]);
});

// 2026-12-22 20:24 KST: the audit's first class was «other:hold» 28 and it named no owner. These are its real sentences.
test('a check that has not answered is a wait, a check that could not be measured names its owner', async () => {
  const hold = (pr: number, why: string) => ({ at: at(3), event: 'train.parked', pr, head: head(pr), why });
  write('train', ...[1, 2, 3].map(pr => hold(pr, 'hold: cheap-check-4b51c724cad0952b')),
    hold(11, 'hold: pretsc-timeout · no answer in 600 s · retry later'),
    hold(12, 'hold: tsc@msb1 rc=2 · LAND_CHECK_TRIED msb1:unmeasured:timeout | TSC_PREFLIGHT result=unmeasured'),
    hold(13, 'Infrastructure retry exhausted'),
    hold(14, 'hold: freshness pre-tsc unmeasured · pre-tsc@minim5 rc=2'));
  const row = audit();
  expect(lines(row)).toEqual([['gate-check-queue', 'GATE-DESK', 3, 1, 3, 0]]);
  expect(row.top.map(t => [t.id, t.count])).toEqual([['check-unmeasured', 4]]);
  expect(row.escalate).toBeNull();
  expect((await manager()).waits).toEqual(row.waits!);
});
