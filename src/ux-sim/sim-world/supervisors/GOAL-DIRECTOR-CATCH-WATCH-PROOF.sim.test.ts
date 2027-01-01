import { trainAsidesPath } from '../../../land-graph/train/queue.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';

const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const minute = 60_000, now = Date.UTC(2026, 11, 21, 5), head = 'a'.repeat(40); // source: 내부 문서 `MANUAL-time-and-windows-2026-08-02` · UTC fixture
const iso = (offset: number) => new Date(now + offset * minute).toISOString();

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'catch-'));
  roots.push(root);
  const calls: string[][] = [], woken: string[] = [], repairs: { id: string; body?: string }[] = [];
  const train = join(root, 'land-graph/train.jsonl');
  const event = (event: string, data: object) => appendJsonl(train, { at: iso(-1), event: 'train.' + event, ...data });
  const main = (offset: number, extra = {}) => writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: iso(offset), head, status: 'green', ...extra });
  main(0);
  const io = {
    snapshot: { at: now, count: 1 }, decisions: [] as { id: string; category: string }[],
    hosts: (_lane: string) => ['left', 'right'],
    git: (args: readonly string[]) => {
      if (args[0] === 'rev-list' && args.at(-1) === 'origin/main') return { status: 0, stderr: '', stdout: '0' }; // main took nothing in the stall window
      if (args[0] === 'rev-list') expect(args).toEqual(['rev-list', '--first-parent', '--count', '--since=' + iso((io.snapshot.at - now) / minute - 30), head]);
      return { status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : String(count) };
    },
    // 80f32af5b52c: SurgeryPorts wake/value return true | string (a string explains why it did not)
    surgery: { wake: (graph: string) => { woken.push(graph); return true as const; }, value: () => 'not asked', repair: (cell: { id: string; body?: string }) => { repairs.push(cell); return cell.id; } },
    door: (args: readonly string[]) => { calls.push([...args]); return { rc: refused ? 1 : 0, out: '' }; },
  };
  let count = 25, refused = false;
  const tick = (offset = 0, prs = 1) => {
    io.snapshot = { at: now + offset * minute, count: prs };
    return catchTick(root, io.snapshot.at, io);
  };
  const episodes = () => Object.values(readJson<any>(join(root, 'loop-agents/fed-auditor/catch/heal.json')).episodes) as any[];
  return { root, event, main, io, calls, woken, repairs, tick, episodes, slow: () => count--, refuse: (v: boolean) => refused = v };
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

test('five landing findings become incidents; WATCH frees the line itself, once, a line of one pull request too', () => {
  const s = scene();
  s.slow();
  s.event('green-intake', { pr: 7, head, at: iso(-16) });
  mkdirSync(join(s.root, "land-graph/train"));
  writeFileSync(join(s.root, 'land-graph/train/hq-lane.queue'), '7|p1 green-intake');
  for (let i = 0; i < 4; i++) s.event('receipt-regate', { action: 'requested', pr: 7, head, why: 'ask-' + i });
  // FAIL-STRUCT-AA5A00AA9F5ADEAFAD4E-256: a single unmeasured car no longer opens the
  // episode (min-sample guard); two unmeasured rows in the window still do.
  s.event('check', { verdict: 'unmeasured', run: 'run-9', detail: 'box-3 gave no result' });
  s.event('check', { verdict: 'unmeasured', run: 'run-10', detail: 'box-4 gave no result' });
  s.event('serve-done', { requeued: [1, 2, 3, 4], run: 'run-8' });
  s.tick();
  // a hand on another host cannot open HQ's ledger: the rows themselves are in the evidence
  const saw = (line: string) => s.episodes().find(e => e.line === line).evidence;
  expect(saw('Unmeasured train checks')).toContain('"run":"run-9","detail":"box-3 gave no result"');
  expect(saw('Batch requeue')).toContain('"run":"run-8"');
  for (let i = 0; i < 4; i++) expect(saw('Receipt regate spike')).toContain('"why":"ask-' + i + '"');
  expect(s.woken.sort()).toEqual(['gate-desk-agent', 'land-graph', 'land-graph', 'pregate-receipt-collect', 'train-manager-agent']);
  expect(s.episodes().find(e => e.line === 'Landing rate below target')).toMatchObject({ owner: 'TRAIN-MANAGER', status: 'open', dispatched: true });
  expect(s.episodes().filter(e => e.status !== 'open').map(e => e.line)).toEqual(['Heal organ not ticking']);
  s.tick(3);
  expect([s.woken.length, s.calls.length]).toEqual([5, 0]);
});

test('host disagreement, stale status, lane loss, growth and overdue organ. Digest survives recovery', () => {
  const s = scene();
  const db = openTriggerRegistry(s.root);
  try { registerTrigger(db, readTriggerDecl('graphs/triggers/op-landing-auditor.yaml', process.cwd()), { now: new Date(now) }); } finally { db.close(); }
  for (const path of ['loop-agents/steward-mail/last-tick.json', 'stage-meter/last-tick.json', 'elan/organs/op/ceo-ticks.jsonl']) {
    writeJsonAtomic(join(s.root, path), {});
    utimesSync(join(s.root, path), new Date(now), new Date(now));
  }
  s.main(-60); s.tick(-60);
  s.main(-30); s.tick(-30);
  s.calls.length = 0;
  for (const [host, verdict] of [['left', 'green'], ...['right', 'r2', 'r3', 'r4', 'r5'].map(h => [h, 'red'])])
    s.event('shard-attempt', { carsKey: JSON.stringify([[7, head]]), main: 'm1', shard: 'tsc', host, verdict, log: 'log of ' + host }); // finishShard names the main it measured
  s.io.hosts = lane => lane === 'pregate' ? ['left'] : ['left', 'right'];
  const audit = join(s.root, 'elan/organs/op/landing-audit.jsonl');
  appendJsonl(audit, { at: iso(-121) });
  utimesSync(audit, new Date(iso(-121)), new Date(iso(-121)));
  s.tick(0, 32);
  const seen = s.episodes().find(e => e.line === 'Host environment suspected').evidence;
  for (const host of ['left', 'r4', 'r5']) expect(seen).toContain('"log":"log of ' + host + '"'); // five red hosts do not push the green one out
  expect(new Set(s.woken)).toEqual(new Set(['silence-watch-agent', 'host-readiness', 'guardian-spot-workers', 'landing-repair', 'op-landing-auditor']));
  expect(s.episodes().filter(e => e.status === 'unhealable')).toEqual([]);
  expect(s.calls.filter(a => a[0] === 'notify').map(a => a[2])).toEqual(['op-report']);
  s.tick(3, 32);
  expect(s.calls).toHaveLength(1);
});

test('Main RED carries observed checks into the episode and repair and clears on green', () => {
  const s = scene();
  s.main(0, { status: 'red', redSince: iso(-1), failingChecks: ['unit: lantern', 'ratchet: harbor'], ratchetNames: ['harbor-boundary'] });
  s.tick();
  const red = s.episodes().find(e => e.line === 'Main RED');
  expect(red.ref).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  const body = s.repairs.find(cell => cell.id.startsWith('HEAL-FIX-MAIN-RED-'))?.body ?? '';
  for (const evidence of [red.evidence, body]) {
    for (const detail of ['land-rail/main-status.json', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'unit: lantern', 'ratchet: harbor', 'harbor-boundary']) expect(evidence).toContain(detail);
  }
  s.main(30);
  s.tick(30);
  expect(s.episodes().find(e => e.line === 'Main RED').status).toBe('closed');
});

test('retry refused doors, immediate OP only for current RED, cost and CEO decisions', () => {
  const s = scene();
  s.main(0, { status: 'red', redSince: iso(-1), failingChecks: ['test'] });
  s.io.decisions.push({ id: 'bill', category: 'money' }, { id: 'approval', category: 'irreversible' }, { id: 'routine', category: 'other' });
  s.refuse(true);
  const unheard = s.tick();
  expect([unheard.outcome, unheard.result.numbers.undelivered]).toEqual(['ok', 3]); // it looked and healed; nobody heard it
  s.calls.length = 0; s.refuse(false);
  expect(s.tick(3).outcome).toBe('ok');
  s.tick(6);
  expect(s.calls.filter(a => a[0] === 'notify').map(a => a[3])).toEqual(['Main RED ' + head, 'Cost approval required bill', 'CEO decision required approval']);
  expect(s.calls.filter(a => a[0] === 'fail')).toHaveLength(0);
  expect(s.episodes().find(e => e.line === 'Main RED').rung).toBe(1);
});

/** The loops the watch asks to run exist here, so only its letters can fail. */
const known = (root: string) => {
  const db = openTriggerRegistry(root);
  try { for (const loop of ['fleet-conductor', 'pr-triage']) registerTrigger(db, readTriggerDecl(`graphs/triggers/${loop}.yaml`, process.cwd()), { now: new Date(now - minute) }); } finally { db.close(); }
};

test('WATCH-SECOND-ROUTE: a notify without an answer goes to the Director mailbox; the tick fails only when nobody hears it for an hour', () => {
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
  known(t.root);
  const red = (offset: number) => { t.main(offset, { status: 'red', redSince: iso(-1), failingChecks: ['test'] }); return t.tick(offset); };
  expect(red(0)).toMatchObject({ outcome: 'ok', result: { numbers: { undelivered: 1, mute_min: 0 } } });
  expect(red(59.5)).toMatchObject({ outcome: 'ok', result: { numbers: { mute_min: 59 } } });
  const failed = red(60);
  expect(failed.outcome).toBe('fail');
  expect(failed.reason).toContain('no answer in');
  expect(failed.reason).toContain('mail rc 2');
  const heard: string[] = []; // the mailbox is written in this process: a loaded HQ cannot kill it
  Object.assign(t.io, { post: (body: string) => { heard.push(body); } });
  expect(red(63)).toMatchObject({ outcome: 'ok', result: { numbers: { undelivered: 0, mute_min: 0 } } });
  expect(heard[0]).toBe('Main RED ' + head);
  // One letter arrives and one does not: somebody hears the watch, so the hour starts again.
  const u = scene();
  known(u.root);
  let through = false;
  u.io.decisions.push({ id: 'bill', category: 'money' }, { id: 'approval', category: 'irreversible' });
  u.io.door = args => ({ rc: args[0] === 'notify' && !(through && args.at(-1)!.includes('bill')) || args[0] === 'msg' ? 1 : 0, out: '' });
  const at = (offset: number) => { u.main(offset); return u.tick(offset); };
  expect(at(0).result.numbers.undelivered).toBe(2);
  through = true;
  expect(at(59.5)).toMatchObject({ outcome: 'ok', result: { numbers: { mute_min: 0 } } });
  expect(at(61).outcome).toBe('ok');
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

test('a new council goal gets two of its periods even when the watcher is older', () => {
  const s = scene();
  const db = openTriggerRegistry(s.root);
  try { registerTrigger(db, readTriggerDecl('graphs/triggers/capacity-council.yaml', process.cwd()), { now: new Date(now) }); } finally { db.close(); }
  const ref = 'stage-capacity/council/checked.json';
  writeJsonAtomic(join(s.root, 'loop-agents/fed-auditor/catch/state.json'), {
    started: now - 180 * minute, samples: [], sent: [], alerts: [], digestAt: now, summary: [], pending: {}, urgent: {},
    organStarted: { 'stage-capacity/council/last-tick.json': now - 180 * minute },
  });
  expect(s.tick().result.missing).toContain(ref);
  const period = 150; // its own goal_deadline_min: longer than the hour it starts in
  expect(s.tick(2 * period).result.active).not.toContain('Organ tick stale:' + ref);
  expect(s.episodes().filter(e => e.ref === ref)).toEqual([]);
  expect(s.tick(2 * period + 3).result.active).toContain('Organ tick stale:' + ref);
  expect(s.episodes().find(e => e.ref === ref)).toMatchObject({
    line: 'Organ tick stale',
    ref,
    status: 'open',
    evidence: 'No tick since watcher start',
  });
});

test('PRs that stand aside for a check while the train calls nobody back are heard after 30 minutes', () => {
  const heard = (called: number | null, waiting: [number, number][], rows: [string, number, object][] = []) => {
    const s = scene();
    if (waiting) writeJsonAtomic(trainAsidesPath(s.root), { at: iso(-1), called: called === null ? null : iso(-called), waiting: waiting.map(([pr, ago]) => ({ pr, since: iso(-ago) })) });
    for (const [event, ago, data] of rows) s.event(event, { at: iso(-ago), ...data });
    s.tick();
    return s.episodes().filter(e => e.line === 'Train wakes nobody').map(e => [e.owner, /[0-9]+ PRs stand aside/.exec(e.evidence)?.[0]]);
  };
  const loud = [['TRAIN-MANAGER', '2 PRs stand aside']];
  expect(heard(null, [[7, 140], [8, 40], [9, 5]])).toEqual(loud);            // nothing of it is in the ledger any more
  expect(heard(45, [[7, 140], [8, 40]])).toEqual(loud);                      // the last one was called back too long ago
  // PRs called back from a review hold are not PRs called back from a check
  expect(heard(null, [[7, 140], [8, 40]], [3, 9, 15].map(ago => ['unpark', ago, { pr: 60 + ago, why: 'review hold lifted' }]))).toEqual(loud);
  expect(heard(10, [[7, 140], [8, 40]])).toEqual([]);                        // somebody was called back
  expect(heard(null, [[9, 5]])).toEqual([]);                                 // it came just now
  expect(heard(null, [])).toEqual([]);
});

test('a PR triage that never reads every PR, or sorts none, is heard by WATCH; one that has nothing to do is not', () => {
  const heard = (file: object | null, sorted: number | null, open: number, state = 'readied', since = 200) => {
    const s = scene();
    if (file) writeJsonAtomic(join(s.root, 'land-graph/pr-triage.json'), file);
    if (sorted !== null) appendJsonl(join(s.root, 'land-graph/pr-triage.jsonl'), { at: iso(-sorted), pr: 1, head, state });
    const prs = Array.from({ length: open }, (_, i) => ({ number: i + 1, headRefOid: head, updatedAt: iso(-since) }));
    s.io.snapshot = { at: now, count: open, prs } as never;
    catchTick(s.root, now, s.io);
    return s.episodes().filter(e => e.line === 'PR triage does not finish').map(e => [e.owner, e.evidence]);
  };
  const late = new Date(now - 130 * minute).toISOString(); // source: graphs/policies/director-catch.yaml triage_silent_min 120
  expect(heard({ unanswered: 1057, short_in_a_row: 2 }, 5, 3)).toEqual([['RECOVERY', `2 runs in a row left 1057 open PRs unread · 2 waiting to be sorted · last one sorted ${iso(-5)}`]]);
  expect(heard({ unanswered: 9, short_in_a_row: 1 }, 5, 3)).toEqual([]);
  expect(heard({}, 5, 40)).toEqual([]);
  expect(heard({}, 130, 40)).toEqual([['RECOVERY', `0 runs in a row left 0 open PRs unread · 39 waiting to be sorted · last one sorted ${late}`]]);
  expect(heard({}, 130, 3)).toEqual([['RECOVERY', `0 runs in a row left 0 open PRs unread · 2 waiting to be sorted · last one sorted ${late}`]]);
  expect(heard({}, 130, 3, 'readied', 10)).toEqual([]); // they came a moment ago
  expect(heard({}, 130, 1)).toEqual([]);                 // nothing waits
  for (const state of ['kept', 'failed', 'deferred']) expect(heard({}, 5, 3, state)).toEqual([['RECOVERY', '0 runs in a row left 0 open PRs unread · 3 waiting to be sorted · last one sorted never']]);
});

test('host disagreement requires the same train batch and check phase', () => {
  const s = scene();
  const carsKey = JSON.stringify([[7, head]]);
  s.event('shard-attempt', { shard: 'tsc', carsKey, main: head, host: 'left', verdict: 'green' });
  s.event('shard-attempt', { shard: 'tsc', carsKey, main: head, host: 'right', verdict: 'red', pretsc: true });
  s.event('shard-attempt', { shard: 'tsc', carsKey: JSON.stringify([[7, head], [8, head]]), main: head, host: 'right', verdict: 'red' });
  s.tick();
  expect(s.episodes().filter(e => e.line === 'Host environment suspected')).toEqual([]);
  s.event('shard-attempt', { shard: 'tsc', carsKey, main: head, host: 'right', verdict: 'red' });
  s.tick(1);
  expect(s.episodes().filter(e => e.line === 'Host environment suspected').map(e => e.ref)).toEqual(['7@' + head + '/tsc']);
});
