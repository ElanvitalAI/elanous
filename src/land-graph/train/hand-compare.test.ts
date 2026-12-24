import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancelStaleHeadJobs, dispatchOnce, submit } from '../../kit/gate-desk/index.js';
import { headCompareVerdict, headVerdict } from '../../kit/gate-desk/cheap-check.js';
import { liveDeskStore, loadJobKinds } from '../../kit/gate-desk/live.js';
import { compareHandSystem, formatCompare, handSampled, registerHandVerdict, shadowRemeasure, wholeDeskVerdict } from './hand-compare.js';

const H = (c: string) => c.repeat(40);
const NOW = new Date('2026-12-22T04:50:00.000Z');

test('a hand verdict submits the train\'s cheap-check for that head once, and the desk verdict pairs with it', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-compare-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const desk = () => ({ store, kinds, submit });
    const first = registerHandVerdict({ pr: 101, head: H('a'), verdict: 'green', source: 'lane', main: H('1'), now: NOW, samplePct: 100 }, desk);
    expect(first.registered).toBe(true);
    const job = store.list('cheap-check-').find(j => j.key === first.job)!;
    expect(job.params).toMatchObject({ pr: '101', head: H('a'), main: H('1'), protocol: 'preland-importers-v1' });
    // same PR@head@main reuses the job; a different main submits a new job
    const sameMain = registerHandVerdict({ pr: 101, head: H('a'), verdict: 'green', source: 'lane', main: H('1'), now: NOW, samplePct: 100 }, desk);
    expect(sameMain.job).toBe(first.job);
    const otherMain = registerHandVerdict({ pr: 101, head: H('a'), verdict: 'green', source: 'lane', main: H('2'), now: NOW, samplePct: 100 }, desk);
    expect(otherMain.job).not.toBe(first.job);
    expect(store.list('cheap-check-').filter(j => j.params.pr === '101')).toHaveLength(2);
    // still queued: the pair is pending, not a disagreement
    const rows = [first as unknown as Record<string, unknown>];
    expect(compareHandSystem(rows, (pr, head, main) => headVerdict(store, pr, head, main))).toMatchObject({ pairs: 0, pending: 1, agreePct: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HAND-COMPARE-KEPT: the desk keeps the comparison job when the hand line lands or moves the PR, and still ends the train\'s own job', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-compare-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds(), at = NOW.getTime();
    const landed = registerHandVerdict({ pr: 101, head: H('a'), verdict: 'green', source: 'lane', main: H('1'), now: NOW, samplePct: 100 }, () => ({ store, kinds, submit }));
    const moved = registerHandVerdict({ pr: 102, head: H('b'), verdict: 'red', source: 'lane', main: H('1'), now: NOW, samplePct: 100 }, () => ({ store, kinds, submit }));
    const train = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '103', head: H('c'), main: H('1'), protocol: 'preland-importers-v1' } }, at).job;
    const facts = () => ({ fetchedAtMs: at + 60_000, heads: new Map([[102, H('d')]]) });
    const ended = cancelStaleHeadJobs(store, kinds, facts, at + 60_000, 'hq', () => {});
    expect(ended.map(e => e.key)).toEqual([train.key]);
    expect([landed.job!, moved.job!].map(k => store.read(k)!.status)).toEqual(['queued', 'queued']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HAND-COMPARE-KEPT: comparison checks leave the room to waiting PRs, and one at a time still runs', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-compare-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds(), at = NOW.getTime();
    for (const pr of [101, 102, 103]) registerHandVerdict({ pr, head: H('a'), verdict: 'red', source: 'lane', main: H('1'), now: NOW, samplePct: 100 }, () => ({ store, kinds, submit }));
    for (let pr = 201; pr <= 206; pr++) submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head: H('b'), main: H('1'), protocol: 'preland-importers-v1' } }, at + 1);
    const hosts = ['vm1', 'vm2', 'vm3'];
    const pass = (slots: number, n: number, on = ['vm1']) => dispatchOnce(store, kinds, { nowMs: at + n * 1000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
      room: () => on.map(host => ({ host, free: slots, tags: [] })), registryHosts: () => new Set(hosts) }).launched.map(l => store.read(l.key)!.by).sort();
    // One comparison may run; the other two wait although they were asked first.
    expect(pass(1, 2, hosts)).toEqual(['hand-line', 'land-train', 'land-train']);
    expect(pass(3, 3)).toEqual(['land-train', 'land-train']);
    // Room is left after every waiting PR: the rest of the comparisons take it, one on each host.
    expect(pass(12, 4, hosts)).toEqual(['hand-line', 'hand-line', 'land-train', 'land-train']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HAND-COMPARE-KEPT: a comparison that is held or fits no host does not keep the next one waiting', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-compare-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds(), at = NOW.getTime();
    const [held, nowhere, next, last] = [101, 102, 103, 104].map((pr, i) => registerHandVerdict({ pr, head: H('a'), verdict: 'red', source: 'lane', main: H('1'), now: new Date(at + i), samplePct: 100 }, () => ({ store, kinds, submit })).job!);
    store.write({ ...store.read(nowhere!)!, params: { ...store.read(nowhere!)!.params, failed_host: 'vm1' } });
    for (let pr = 201; pr <= 206; pr++) submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head: H('b'), main: H('1'), protocol: 'preland-importers-v1' } }, at + 9);
    const { launched } = dispatchOnce(store, kinds, { nowMs: at + 1000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
      held: j => j.key === held ? 'release phase' : null, room: () => [{ host: 'vm1', free: 2, tags: [] }], registryHosts: () => new Set(['vm1']) });
    expect(launched.map(l => store.read(l.key)!.by).sort()).toEqual(['hand-line', 'land-train']);
    expect([held, nowhere, next, last].map(k => store.read(k!)!.status)).toEqual(['queued', 'queued', 'running', 'queued']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registration never throws and never pretends: no main or a broken desk is a row with the reason', () => {
  const noMain = registerHandVerdict({ pr: 7, head: H('b'), verdict: 'red', source: 'lane', main: null, now: NOW, samplePct: 100 }, () => { throw new Error('unused'); });
  expect(noMain).toMatchObject({ event: 'train.hand-verdict', registered: false, why: 'main unknown on this host' });
  const broken = registerHandVerdict({ pr: 7, head: H('b'), verdict: 'red', source: 'lane', main: H('1'), now: NOW, samplePct: 100 }, () => { throw new Error('desk lock busy'); });
  expect(broken).toMatchObject({ registered: false, why: 'desk lock busy', verdict: 'red' });
});

test('compare pairs same-head verdicts on the same main and names both kinds of disagreement', () => {
  const hand = (pr: number, c: string, verdict: string, main = H('1')) => ({ event: 'train.hand-verdict', pr, head: H(c), main, verdict, registered: true });
  const rows = [
    hand(1, 'a', 'green'), { event: 'individual.check', pr: 1, head: H('a'), main: H('1'), verdict: 'green' },
    hand(2, 'b', 'red'), { event: 'train.shadow-verdict', pr: 2, head: H('b'), main: H('1'), verdict: 'green' },
    hand(3, 'c', 'green'), { event: 'individual.check', pr: 3, head: H('c'), main: H('1'), verdict: 'unmeasured' },
    hand(4, 'd', 'green'), { event: 'individual.check', pr: 4, head: H('e'), main: H('1'), verdict: 'green' },   // another head: no pair
    hand(6, 'g', 'green', H('1')), { event: 'individual.check', pr: 6, head: H('g'), main: H('2'), verdict: 'green' }, // another main: no pair
    { ...hand(5, 'f', 'green'), registered: false },
  ];
  const desk = (pr: number, _head: string, main?: string | null) => (pr === 3 && main === H('1') ? 'red' : 'none') as 'red' | 'none';
  const r = compareHandSystem(rows, desk);
  expect(r).toMatchObject({ handRows: 6, unregistered: 1, pairs: 1, agree: 0, pending: 5, agreePct: 0 });
  expect(r.systemGreenHandRed.map(p => p.pr)).toEqual([]);
  expect(r.handGreenSystemRed.map(p => p.pr)).toEqual([3]);
  expect(formatCompare(r)).toContain('system green · hand red: 0');
});

test('a verdict is compared only inside the PR-number sample (one in six at 17 %), and a RED of the line asks with 0 %', () => {
  expect(handSampled(50316, 17)).toBe(true);
  expect(handSampled(50317, 17)).toBe(false);
  expect(handSampled(50300, 0)).toBe(false);
  expect(registerHandVerdict({ pr: 50300, head: H('b'), verdict: 'red', source: 'lane', main: H('1'), now: NOW, samplePct: 0 }, () => { throw new Error('asked the desk'); }))
    .toMatchObject({ verdict: 'red', sampled: false, registered: false, why: 'a hand RED is not compared' });
  expect(Array.from({ length: 600 }, (_, i) => 50000 + i).filter(pr => handSampled(pr, 17)).length).toBe(102);
  const out = registerHandVerdict({ pr: 50317, head: H('c'), verdict: 'green', source: 'lane', main: H('1'), now: NOW, samplePct: 17 }, () => { throw new Error('must not reach the desk'); });
  expect(out).toMatchObject({ sampled: false, registered: false, why: 'outside the green sample (17%)' });
  // an unsampled row is neither pending nor a pair
  expect(compareHandSystem([out as unknown as Record<string, unknown>], () => 'green')).toMatchObject({ handRows: 0, unsampled: 1, pending: 0, unmeasured: 0, pairs: 0 });
});

test('shadowRemeasure picks last 6h newest-first including hand RED, reuses cheap-check on hand main, and compare separates unmeasured', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-shadow-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const desk = () => ({ store, kinds, submit });
    const t = (minAgo: number) => new Date(NOW.getTime() - minAgo * 60_000).toISOString();
    const rows: Record<string, unknown>[] = [
      // too old (> 6h)
      { at: t(370), event: 'train.hand-verdict', pr: 1, head: H('1'), verdict: 'red', source: 'hand', main: H('a'), sampled: false, registered: false },
      // RED inside 6h (older than newest 2 GREENs)
      { at: t(120), event: 'train.hand-verdict', pr: 2, head: H('2'), verdict: 'red', source: 'hand', main: H('b'), sampled: true, registered: false },
      // GREENs inside 6h (newest first)
      { at: t(30), event: 'train.hand-verdict', pr: 3, head: H('3'), verdict: 'green', source: 'hand', main: H('c'), sampled: false, registered: false },
      { at: t(10), event: 'train.hand-verdict', pr: 4, head: H('4'), verdict: 'green', source: 'hand', main: H('d'), sampled: false, registered: false },
    ];
    // Bounded batch count=2: must include RED (#2) + newest GREEN (#4), even though #3 is newer than #2
    const report = shadowRemeasure(rows, { count: 2, hours: 6, now: NOW }, desk);
    expect(report).toMatchObject({ picked: 2, submitted: 2, green: 1, red: 1 });
    expect(report.rows.map(r => r.pr)).toEqual([4, 2]);
    const job2 = store.list('cheap-check-').find(j => j.params.pr === '2')!;
    expect(job2.by).toBe('hand-line');
    expect(job2.params).toMatchObject({ pr: '2', head: H('2'), main: H('b') });
    // Finish #2 as system GREEN (system GREEN · hand RED) and #4 as failed (unmeasured)
    const receiptPath = join(root, 'r2.json');
    require('node:fs').writeFileSync(receiptPath, JSON.stringify({ key: job2.key, attempt: 1, head: H('2'), main: H('b'), rc: 0, verdict: 'GREEN', failures: [] }));
    store.write({ ...job2, status: 'done', endedAt: NOW.toISOString(), result: { rc: 0, receiptPath } });
    const job4 = store.list('cheap-check-').find(j => j.params.pr === '4')!;
    store.write({ ...job4, status: 'failed', endedAt: NOW.toISOString(), result: { rc: null, why: 'infra' } });
    const allRows = [...rows, ...report.rows.map(r => r as unknown as Record<string, unknown>)];
    const cmp = compareHandSystem(allRows, (pr, head, main) => headCompareVerdict(store, pr, head, main));
    expect(cmp).toMatchObject({ handRows: 2, pairs: 1, unmeasured: 1, unmeasuredPct: 50, pending: 0, agree: 0 });
    expect(cmp.systemGreenHandRed.map(p => p.pr)).toEqual([2]);
    expect(formatCompare(cmp)).toContain('unmeasured 1 (50%)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shadowRemeasure keys by PR@head@main, guarantees one RED without displacing extra GREENs, resubmits invalid done, and keeps original at', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-shadow-r2-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const desk = () => ({ store, kinds, submit });
    const t = (minAgo: number) => new Date(NOW.getTime() - minAgo * 60_000).toISOString();

    // Finding 1 & 2: measured PR@head on main H('a') must not skip or pair with PR@head on main H('b')
    const prior = registerHandVerdict({ pr: 10, head: H('1'), verdict: 'green', source: 'hand', main: H('a'), now: NOW, samplePct: 100 }, desk);
    const priorJob = store.read(prior.job!)!;
    const priorReceipt = join(root, 'r10a.json');
    writeFileSync(priorReceipt, JSON.stringify({ key: priorJob.key, attempt: priorJob.attempt, head: H('1'), main: H('a'), rc: 0, verdict: 'GREEN', failures: [] }));
    store.write({ ...priorJob, status: 'done', endedAt: NOW.toISOString(), result: { rc: 0, receiptPath: priorReceipt } });
    expect(headCompareVerdict(store, 10, H('1'), H('b'))).toBe('none');
    const diffMain = shadowRemeasure([{ at: t(5), event: 'train.hand-verdict', pr: 10, head: H('1'), verdict: 'green', source: 'hand', main: H('b'), sampled: true, registered: false }],
      { count: 1, hours: 6, now: NOW }, desk);
    expect(diffMain).toMatchObject({ picked: 1, submitted: 1, skippedAlreadyMeasured: 0 });
    expect(diffMain.rows[0]!.job).not.toBe(prior.job);

    // Finding 4: 3 recent GREENs + 2 older REDs with count=3 -> 2 newest GREENs + 1 newest RED (only 1 RED guaranteed)
    const batchRows: Record<string, unknown>[] = [
      { at: t(120), event: 'train.hand-verdict', pr: 21, head: H('2'), verdict: 'red', source: 'hand', main: H('c'), sampled: true, registered: false },
      { at: t(110), event: 'train.hand-verdict', pr: 22, head: H('3'), verdict: 'red', source: 'hand', main: H('c'), sampled: true, registered: false },
      { at: t(30), event: 'train.hand-verdict', pr: 23, head: H('4'), verdict: 'green', source: 'hand', main: H('c'), sampled: false, registered: false },
      { at: t(20), event: 'train.hand-verdict', pr: 24, head: H('5'), verdict: 'green', source: 'hand', main: H('c'), sampled: false, registered: false },
      { at: t(10), event: 'train.hand-verdict', pr: 25, head: H('6'), verdict: 'green', source: 'hand', main: H('c'), sampled: false, registered: false },
    ];
    const picked = shadowRemeasure(batchRows, { count: 3, hours: 6, now: NOW }, desk);
    expect(picked).toMatchObject({ picked: 3, green: 2, red: 1 });
    expect(picked.rows.map(r => r.pr)).toEqual([25, 24, 22]);

    // Finding 6: shadow row keeps original verdict `at` and records separate `submittedAt`; after 6h from `at` it is not picked again
    expect(picked.rows[0]!.at).toBe(t(10));
    expect(picked.rows[0]!.submittedAt).toBe(NOW.toISOString());
    const after6h = new Date(Date.parse(t(10)) + 6 * 3_600_000 + 60_000);
    const expired = shadowRemeasure([picked.rows[0]! as unknown as Record<string, unknown>], { count: 5, hours: 6, now: after6h }, desk);
    expect(expired.picked).toBe(0);

    // Finding 5: a done job without a valid receipt is re-submitted instead of reused
    const bad = registerHandVerdict({ pr: 30, head: H('7'), verdict: 'red', source: 'hand', main: H('d'), now: NOW, samplePct: 100 }, desk);
    const badJob = store.read(bad.job!)!;
    store.write({ ...badJob, status: 'done', endedAt: NOW.toISOString(), result: { rc: 0, receiptPath: join(root, 'missing.json') } });
    const resub = registerHandVerdict({ pr: 30, head: H('7'), verdict: 'red', source: 'hand', main: H('d'), now: NOW, samplePct: 100 }, desk);
    expect(resub.registered).toBe(true);
    const reloaded = store.read(resub.job!)!;
    expect(reloaded.status).toBe('queued');
    expect(reloaded.attempt).toBe(badJob.attempt + 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('whole verdict does not turn missing or broken pregate receipts into green', () => {
  const root = mkdtempSync(join(tmpdir(), 'whole-verdict-'));
  try {
    const store = liveDeskStore(root), kinds = loadJobKinds(), head = H('a'), main = H('b');
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '42', head } }, NOW.getTime()).job;
    expect(wholeDeskVerdict(store, 42, head, main)).toBe('none');
    const path = join(root, 'receipt.json');
    store.write({ ...job, status: 'done', result: { rc: 0, receiptPath: path } });
    for (const contents of ['', '{', JSON.stringify({ pr: 42, head, status: 'unknown', steps: [] })]) {
      writeFileSync(path, contents);
      expect(wholeDeskVerdict(store, 42, head, main)).toBe('unmeasured');
    }
    writeFileSync(path, JSON.stringify({ pr: 42, head, status: 'RED', steps: [{ name: 'changed-tsc', exit: 1 }] }));
    store.write({ ...job, status: 'done', result: { rc: 1, receiptPath: path } });
    expect(wholeDeskVerdict(store, 42, head, main)).toBe('red');
    expect(wholeDeskVerdict(store, 42, H('c'), main)).toBe('none');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
