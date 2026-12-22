import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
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
  const episodes = () => Object.values(readJson<any>(join(root, 'loop-agents/fed-auditor/catch/heal.json')).episodes) as any[];
  return { root, event, main, io, calls, tick, episodes, slow: () => count--, refuse: (v: boolean) => refused = v };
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

test('five landing findings become incidents; known recipes dispatch once and missing recipes request an owner', () => {
  const s = scene();
  s.slow();
  s.event('green-intake', { pr: 7, head, at: iso(-16) });
  mkdirSync(join(s.root, "land-graph/train"));
  writeFileSync(join(s.root, 'land-graph/train/hq-lane.queue'), '7|p1 green-intake');
  for (let i = 0; i < 4; i++) s.event('receipt-regate', { action: 'requested', pr: 7, head });
  s.event('check', { verdict: 'unmeasured' });
  s.event('serve-done', { requeued: [1, 2, 3, 4] });
  s.tick();
  expect(s.calls.map(a => a[2]).sort()).toEqual(['Train stalled']);
  expect(s.episodes().find(e => e.line === 'Landing rate below target')).toMatchObject({ owner: 'TRAIN-MANAGER', status: 'open', dispatched: true });
  expect(s.episodes().filter(e => e.status === 'unhealable').map(e => e.line).sort()).toEqual(['Batch requeue', 'Receipt regate spike', 'Unmeasured train checks']);
  s.tick(3);
  expect(s.calls).toHaveLength(1);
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
    s.event('shard-attempt', { carsKey: JSON.stringify([[7, head]]), main: 'm1', shard: 'tsc', host, verdict }); // finishShard names the main it measured
  s.io.hosts = lane => lane === 'pregate' ? ['left'] : ['left', 'right'];
  const audit = join(s.root, 'elan/organs/op/landing-audit.jsonl');
  appendJsonl(audit, { at: iso(-121) });
  utimesSync(audit, new Date(iso(-121)), new Date(iso(-121)));
  s.tick(0, 32);
  expect(s.calls.filter(a => a[0] === 'fail').map(a => a[2]).sort()).toEqual(['Main status stale']);
  expect(s.episodes().find(e => e.line === 'Gate capacity low').status).toBe('approval');
  expect(s.episodes().filter(e => e.status === 'unhealable').map(e => e.line)).toEqual(expect.arrayContaining(['Host environment suspected', 'Open PR growth', 'Organ tick stale']));
  expect(s.calls.filter(a => a[0] === 'notify').map(a => a[2])).toEqual(['op-report']);
  s.tick(3, 32);
  expect(s.calls).toHaveLength(2);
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
  expect(s.calls.filter(a => a[0] === 'fail')).toHaveLength(0);
  expect(s.episodes().find(e => e.line === 'Main RED').rung).toBe(1);
});

test('WATCH-SECOND-ROUTE: a notify without an answer goes to the Director mailbox; the tick fails only when both routes do', () => {
  const s = scene();
  s.main(0, { status: 'red', redSince: iso(-1), failingChecks: ['test'] });
  const door = s.io.door; let mail = 0 as number | null;
  s.io.door = (args) => { door(args); return { rc: args[0] === 'notify' ? null : args[0] === 'msg' ? mail : 0, out: '' } as { rc: number; out: string }; };
  expect(s.tick().outcome).toBe('ok');
  const posts = s.calls.filter(a => a[0] === 'msg');
  expect(posts.map(a => a[a.indexOf('--to') + 1])).toContain('DIRECTOR');
  expect(posts[0]!.at(-1)).toBe('Main RED ' + head);
  const t = scene();
  t.main(0, { status: 'red', redSince: iso(-1), failingChecks: ['test'] });
  mail = 2; t.io.door = s.io.door;
  const failed = t.tick();
  expect(failed.outcome).toBe('fail');
  expect(failed.reason).toContain('no answer in');
  expect(failed.reason).toContain('mail rc 2');
});

test('a green retry of one car does not contradict a red batch on another host', () => {
  const s = scene();
  const attempt = (host: string, verdict: string, cars: [number, string][]) =>
    s.event('shard-attempt', { carsKey: JSON.stringify(cars), main: 'm1', shard: 'tsc', host, verdict });
  attempt('spot', 'red', [[7, head], [8, 'b']]);
  attempt('fixed', 'green', [[7, head]]);
  attempt('fixed', 'green', [[7, head], [8, 'c']]);
  s.tick();
  expect(s.calls).toEqual([]);
  attempt('fixed', 'green', [[7, head], [8, 'b']]);
  s.tick();
  expect(s.episodes().filter(e => e.line === 'Host environment suspected').map(e => e.ref)).toEqual(['7@' + head + '/tsc', '8@b/tsc']);
});

test('individual landings and parked queue lines do not fire Train stalled (FAIL-STRUCT-97F3B4A70EC83C3C7335-13)', () => {
  const s = scene();
  s.event('green-intake', { pr: 7, head, at: iso(-20) });
  s.event('green-intake', { pr: 8, head, at: iso(-20) });
  appendJsonl(join(s.root, 'land-graph/train.jsonl'), { at: iso(-5), event: 'individual.landed', lane: 'individual', pr: 7, head });
  mkdirSync(join(s.root, 'land-graph/train'), { recursive: true });
  writeFileSync(join(s.root, 'land-graph/train/hq-lane.queue'), '8|p1 green-intake\n');
  s.tick();
  expect(s.calls.filter(a => a[2] === 'Train stalled')).toEqual([]);

  const parked = scene();
  parked.event('green-intake', { pr: 9, head, at: iso(-20) });
  mkdirSync(join(parked.root, 'land-graph/train'), { recursive: true });
  writeFileSync(join(parked.root, 'land-graph/train/hq-lane.queue'), '9|p1 green-intake · parked: review-required\n');
  parked.tick();
  expect(parked.calls.filter(a => a[2] === 'Train stalled')).toEqual([]);
});
