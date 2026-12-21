import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';

const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const minute = 60_000, now = Date.UTC(2026, 11, 21, 5), head = 'a'.repeat(40); // source: 내부 문서 `MANUAL-time-and-windows-2026-08-02` · UTC fixture
const iso = (offset: number) => new Date(now + offset * minute).toISOString();

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'catch-'));
  roots.push(root);
  const calls: string[][] = [];
  const train = join(root, 'land-graph/train.jsonl');
  const event = (event: string, data: object) => appendJsonl(train, { at: iso(-1), event: 'train.' + event, ...data });
  const main = (offset: number, extra = {}) => writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: iso(offset), head, status: 'green', ...extra });
  main(0);
  const io = {
    snapshot: { at: now, count: 1 }, decisions: [] as { id: string; category: string }[],
    hosts: (_lane: string) => ['left', 'right'],
    git: (args: readonly string[]) => {
      if (args[0] === 'rev-list') expect(args).toEqual(['rev-list', '--first-parent', '--count', '--since=' + iso((io.snapshot.at - now) / minute - 30), head]);
      return { status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : String(count) };
    },
    door: (args: readonly string[]) => { calls.push([...args]); return { rc: refused ? 1 : 0, out: '' }; },
  };
  let count = 25, refused = false;
  const tick = (offset = 0, prs = 1) => {
    io.snapshot = { at: now + offset * minute, count: prs };
    return catchTick(root, io.snapshot.at, io);
  };
  return { root, event, main, io, calls, tick, slow: () => count--, refuse: (v: boolean) => refused = v };
}

test('HQ graph runs FED-AUDITOR on the ops period. Quiet and exact thresholds stay silent', () => {
  const decl = readTriggerDecl('graphs/triggers/director-catch-watch.yaml', process.cwd());
  expect(decl).toMatchObject({ owner: 'FED-AUDITOR', lane: 'reflex', cutoverAfter: 0 });
  expect(decl.period).toHaveProperty('file', 'director-catch.yaml');
  expect(decl.period).toHaveProperty('minutes', 3);
  const s = scene();
  for (let i = 0; i < 10; i++) s.event('check', { verdict: i < 3 ? 'unmeasured' : 'green' });
  for (let i = 0; i < 3; i++) s.event('receipt-regate', { action: 'requested', pr: 1, head });
  s.event('serve-done', { requeued: [1, 2, 3] });
  s.event('serve-done', { requeued: [1, 2, 3, 4], requeueGroups: [[1, 2], [3, 4]] });
  s.event('landed', { pr: 4 });
  expect(s.tick().outcome).toBe('ok');
  expect(s.calls).toEqual([]);
});

test('five landing incidents reach the inbox on the first tick, once across restart', () => {
  const s = scene();
  s.slow();
  s.event('green-intake', { pr: 7, head, at: iso(-16) });
  mkdirSync(join(s.root, "land-graph/train"));
  writeFileSync(join(s.root, 'land-graph/train/hq-lane.queue'), '7|p1 green-intake');
  for (let i = 0; i < 4; i++) s.event('receipt-regate', { action: 'requested', pr: 7, head });
  s.event('check', { verdict: 'unmeasured' });
  s.event('serve-done', { requeued: [1, 2, 3, 4] });
  s.tick();
  expect(s.calls.map(a => a[2]).sort()).toEqual(['Batch requeue', 'Landing rate below target', 'Receipt regate spike', 'Train stalled', 'Unmeasured train checks']);
  s.tick(3);
  expect(s.calls).toHaveLength(5);
  for (const a of s.calls) expect([a[0], a[1], a[4], a[8]]).toEqual(['fail', 'submit', 'loop', 'FED-AUDITOR']);
});

test('host disagreement, stale status, lane loss, growth and overdue organ. Digest survives recovery', () => {
  const s = scene();
  for (const path of ['loop-agents/steward-mail/last-tick.json', 'stage-meter/last-tick.json', 'elan/organs/op/ceo-ticks.jsonl']) {
    writeJsonAtomic(join(s.root, path), {});
    utimesSync(join(s.root, path), new Date(now), new Date(now));
  }
  s.main(-60); s.tick(-60);
  s.main(-30); s.tick(-30);
  s.calls.length = 0;
  for (const [host, verdict] of [['left', 'green'], ['right', 'red']])
    s.event('shard-attempt', { carsKey: JSON.stringify([[7, head]]), shard: 'tsc', host, verdict });
  s.io.hosts = lane => lane === 'pregate' ? ['left'] : ['left', 'right'];
  const audit = join(s.root, 'elan/organs/op/landing-audit.jsonl');
  appendJsonl(audit, { at: iso(-121) });
  utimesSync(audit, new Date(iso(-121)), new Date(iso(-121)));
  s.tick(0, 32);
  expect(s.calls.filter(a => a[0] === 'fail').map(a => a[2]).sort()).toEqual(['Gate capacity low', 'Host environment suspected', 'Main status stale', 'Open PR growth', 'Organ tick stale']);
  expect(s.calls.filter(a => a[0] === 'notify').map(a => a[2])).toEqual(['op-report']);
  s.tick(3, 32);
  expect(s.calls).toHaveLength(6);
});

test('retry refused doors, immediate OP only for current RED, cost and CEO decisions', () => {
  const s = scene();
  s.main(0, { status: 'red', redSince: iso(-1), failingChecks: ['test'] });
  s.io.decisions.push({ id: 'bill', category: 'money' }, { id: 'approval', category: 'irreversible' }, { id: 'routine', category: 'other' });
  s.refuse(true);
  expect(s.tick().outcome).toBe('fail');
  s.calls.length = 0; s.refuse(false);
  expect(s.tick(3).outcome).toBe('ok');
  s.tick(6);
  expect(s.calls.filter(a => a[0] === 'notify').map(a => a[3])).toEqual(['Main RED ' + head, 'Cost approval required bill', 'CEO decision required approval']);
  expect(s.calls.filter(a => a[0] === 'fail')).toHaveLength(1);
});

test('a green retry of one car does not contradict a red batch on another host', () => {
  const s = scene();
  const attempt = (host: string, verdict: string, cars: [number, string][]) =>
    s.event('shard-attempt', { carsKey: JSON.stringify(cars), shard: 'tsc', host, verdict });
  attempt('spot', 'red', [[7, head], [8, 'b']]);
  attempt('fixed', 'green', [[7, head]]);
  attempt('fixed', 'green', [[7, head], [8, 'c']]);
  s.tick();
  expect(s.calls).toEqual([]);
  attempt('fixed', 'green', [[7, head], [8, 'b']]);
  s.tick();
  expect(s.calls.map(a => a[6])).toEqual(['7@' + head + '/tsc', '8@b/tsc']);
});
