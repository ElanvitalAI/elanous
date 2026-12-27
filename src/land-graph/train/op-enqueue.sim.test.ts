// OP-EMERGENCY-ENQUEUE-GRAPH scenes (12-17 02:5x: land-enqueue.sh REFUSEd 6/6 — its own old review rules). The graph's steps judge
// with the train's verdict: a delegated-waiver PR the review door admits is queued · a review FAIL · a culprit are refused with a ledger
// row naming the cause · a lock a dead writer left never blocks, a live writer's lock is «busy» (never a false OK).
import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { fileQueueStore } from './queue.js';
import { classifyOpEnqueue, opEnqueueAutopsy, opEnqueueVerify, opEnqueueWrite } from './op-enqueue.js';

const head = 'ab12'.repeat(10);
const car = { pr: 46900, head, receipt: `/x/PREGATE-GREEN/46900-${head.slice(0, 12)}-msb1`, reviewRequired: false };

test('scene: a delegated-waiver PR (the review door admitted it) is queued p0 and reads back', () => {
  const root = mkdtempSync(join(tmpdir(), 'op-enqueue-'));
  try {
    const queue = fileQueueStore(join(root, 'hq-lane.queue'));
    writeFileSync(join(root, 'hq-lane.queue'), `41000|p1 green-intake head=${'c'.repeat(12)}\n46900|p1 head=${'d'.repeat(12)}\n`);
    const facts = classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map() });
    expect(facts).toMatchObject({ blocked: 'none', head, review_required: false });
    const w = opEnqueueWrite(queue, facts, 'OP');
    expect(w).toEqual({ ok: true, line: `46900|p0 op-enqueue head=${head.slice(0, 12)} receipt=46900-${head.slice(0, 12)}-msb1 by=OP` });
    // one line for the PR (the old head's line replaced) · the other car kept
    expect(queue.snapshot().split('\n').filter(Boolean)).toEqual([w.ok ? w.line : '', `41000|p1 green-intake head=${'c'.repeat(12)}`]);
    expect(opEnqueueVerify(queue, facts)).toEqual({ ok: true, why: `#46900 queued @${head.slice(0, 12)}` });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scene: a review FAIL · a security repair · a culprit · a moved head are refused — the autopsy row names cause and next door', () => {
  const fail = classifyOpEnqueue({ pr: 46900, resolved: { cars: [], skipped: [{ pr: 46900, why: 'review FAIL @ab12ab12ab12 — 2 open musts (terra r1)', lane: 'held', reviewFail: true, hold: { head } }] }, blockers: new Map() });
  expect(fail.blocked).toBe('review_fail');
  expect(opEnqueueAutopsy(fail, 'judge')).toMatchObject({ event: 'train.op-enqueue-refused', pr: 46900, cause: 'review_fail', head: head.slice(0, 12), infra: false });
  expect(classifyOpEnqueue({ pr: 46900, resolved: { cars: [], skipped: [{ pr: 46900, why: 'security repair', lane: 'repair', transient: true }] }, blockers: new Map() }).blocked).toBe('security');
  expect(classifyOpEnqueue({ pr: 46900, resolved: { cars: [], skipped: [{ pr: 46900, why: 'pr unreadable', transient: true }] }, blockers: new Map() }).blocked).toBe('transient');
  expect(classifyOpEnqueue({ pr: 46900, resolved: { cars: [], skipped: [{ pr: 46900, why: 'security-4 repair lane', lane: 'repair' }] }, blockers: new Map() }).blocked).toBe('security');
  const culprit = classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] },
    blockers: new Map([[46900, 'culprit @ab12ab12ab12: combined check red with this car alone on main e53b95952beb (train 1)']]) });
  expect(culprit.blocked).toBe('culprit');
  expect(opEnqueueAutopsy(culprit, 'judge').next).toContain('land-repair');
  expect(classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map([[46900, 'repeat-cap: 3 GREEN re-admissions ≥ cap 3']]) }).blocked).toBe('repeat_cap');
  expect(classifyOpEnqueue({ pr: 46900, head: 'ffff', resolved: { cars: [car], skipped: [] }, blockers: new Map() }).blocked).toBe('head_moved');
  expect(classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map(),
    drops: new Map([[46900, { pr: 46900, head, by: 'TRAIN-MANAGER', why: 'poison', at: '2026-12-16T00:00:00Z' }]]) }).blocked).toBe('dropped');
  // a refused verdict never writes a line
  const root = mkdtempSync(join(tmpdir(), 'op-enqueue-refuse-'));
  try {
    const queue = fileQueueStore(join(root, 'q'));
    expect(opEnqueueWrite(queue, fail, 'OP')).toEqual({ ok: false, why: 'not boardable: review_fail' });
    expect(existsSync(join(root, 'q'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scene: a lock a killed writer left never blocks · a live writer holding it = busy (no line, no false OK)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-enqueue-lock-'));
  try {
    const file = join(root, 'hq-lane.queue');
    const queue = fileQueueStore(file);
    const facts = classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map() });
    // a live holder: a child process that takes the same flock and waits
    const holder = spawn(process.execPath, ['-e', `
      const { tryAdvisoryFileLock } = await import(${JSON.stringify(join(import.meta.dir, '../../storage/advisory-file-lock.ts'))});
      if (!tryAdvisoryFileLock(${JSON.stringify(`${file}.lk`)})) process.exit(3);
      console.log('held'); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((ok, bad) => { holder.stdout!.on('data', (b: Buffer) => b.toString().includes('held') && ok()); holder.on('exit', c => bad(new Error(`holder exit ${c}`))); });
    expect(opEnqueueWrite(queue, facts, 'OP')).toEqual({ ok: false, why: 'queue lock busy (another writer holds it now) — run the graph again' });
    expect(opEnqueueVerify(queue, facts).ok).toBe(false);
    // the writer is killed mid-hold: its lock file stays on disk, the kernel dropped the lock — the next run writes the line
    holder.kill('SIGKILL');
    await new Promise(ok => holder.on('exit', ok));
    expect(existsSync(`${file}.lk`)).toBe(true);
    expect(opEnqueueWrite(queue, facts, 'OP').ok).toBe(true);
    expect(opEnqueueVerify(queue, facts).ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('graph shape: code · decision · hitl · verify · autopsy nodes, and the route rules name the facts words', () => {
  const g = readGraphFile(join(import.meta.dir, '../../../graphs/land/op-emergency-enqueue.yaml')) as {
    nodes: { node_id: string; kind: string; input?: { action?: string }; decision?: { rules: { when: string; choice: string }[]; default_choice: string } }[];
    edges: { from: string; map: Record<string, string> }[];
  };
  const byId = new Map(g.nodes.map(n => [n.node_id, n]));
  expect(byId.get('facts')).toMatchObject({ kind: 'kit:land-enqueue', input: { action: 'facts' } });
  expect(byId.get('route')!.kind).toBe('decision');
  expect(byId.get('route')!.decision!.rules.map(r => [r.when, r.choice])).toEqual([['blocked == none', 'enqueue'], ['blocked == repeat_cap', 'approve']]);
  expect(byId.get('route')!.decision!.default_choice).toBe('refuse');
  expect(byId.get('approve')!.kind).toBe('hitl');
  expect(byId.get('verify')!.input!.action).toBe('verify');
  expect(byId.get('autopsy')!.input!.action).toBe('autopsy');
  const edge = (from: string) => g.edges.find(e => e.from === from)!.map;
  expect(edge('route')).toMatchObject({ enqueue: 'enqueue', approve: 'approve', refuse: 'autopsy' });
  expect(edge('enqueue')).toMatchObject({ ok: 'verify', refused: 'autopsy-enqueue', fail: 'autopsy' });
  expect(edge('verify')).toMatchObject({ ok: 'done', mismatch: 'autopsy-verify', fail: 'autopsy' });
});

// ── #47066 r1 musts ──
import { recheckOpEnqueue } from './op-enqueue.js';

test('m1: a dropped head is refused even when the intake would only ask a human (repeat-cap) — drop wins', () => {
  const f = classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map([[46900, 'repeat-cap: 3 GREEN re-admissions ≥ cap 3']]),
    drops: new Map([[46900, { pr: 46900, head, by: 'TRAIN-MANAGER', why: 'poison car', at: '2026-12-16T00:00:00Z' }]]) });
  expect(f.blocked).toBe('dropped');
});

test('m3: an unreadable drop book is a refusal (unmeasured · infra), never «no drops»', () => {
  const f = classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map(), drops: 'unreadable' });
  expect(f.blocked).toBe('unmeasured');
  expect(opEnqueueAutopsy(f, 'judge')).toMatchObject({ cause: 'unmeasured', infra: true });
});

test('m2: judged again right before the write — head moved · hold added · review FAIL while waiting are refused; an approved repeat-cap still boards', () => {
  const judged = classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map() });
  const moved = classifyOpEnqueue({ pr: 46900, resolved: { cars: [{ ...car, head: 'ee'.repeat(20) }], skipped: [] }, blockers: new Map() });
  expect(recheckOpEnqueue(judged, moved)).toMatchObject({ ok: false, facts: { blocked: 'head_moved' } });
  const held = classifyOpEnqueue({ pr: 46900, resolved: { cars: [], skipped: [{ pr: 46900, why: 'held: [hold] in PR body', hold: { head } }] }, blockers: new Map() });
  expect(recheckOpEnqueue(judged, held)).toMatchObject({ ok: false, facts: { blocked: 'held' } });
  const failed = classifyOpEnqueue({ pr: 46900, resolved: { cars: [], skipped: [{ pr: 46900, why: 'review FAIL', lane: 'held', reviewFail: true, hold: { head } }] }, blockers: new Map() });
  expect(recheckOpEnqueue(judged, failed)).toMatchObject({ ok: false, facts: { blocked: 'review_fail' } });
  const cap = classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map([[46900, 'repeat-cap: 3']]) });
  expect(recheckOpEnqueue(cap, cap).ok).toBe(true);           // the hitl approved this very case
  expect(recheckOpEnqueue(judged, cap).ok).toBe(false);       // a cap reached while waiting was never approved
  expect(recheckOpEnqueue(judged, judged).ok).toBe(true);
});

// ── #47066 r1b ──
import { mkdirSync } from 'node:fs';
import { readDropsFailClosed, underLockGuard } from './op-enqueue.js';

test('m3 (real read): the drop book reader throws (the path is a directory · EISDIR) → unreadable → classified unmeasured', () => {
  const root = mkdtempSync(join(tmpdir(), 'op-enqueue-drops-'));
  try {
    const book = join(root, 'hq-lane.queue.drops.jsonl');
    expect(readDropsFailClosed(book)).toEqual(new Map());              // no file = no drops
    mkdirSync(book);                                                   // the reader's statSync passes, readFileSync throws EISDIR
    const drops = readDropsFailClosed(book);
    expect(drops).toBe('unreadable');
    expect(classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map(), drops }).blocked).toBe('unmeasured');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('under the queue flock: a hold · a drop · a head move · an unreadable book that land after the recheck write nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'op-enqueue-guard-'));
  try {
    const queue = fileQueueStore(join(root, 'q'));
    const facts = classifyOpEnqueue({ pr: 46900, resolved: { cars: [car], skipped: [] }, blockers: new Map() });
    type GuardPorts = Parameters<typeof underLockGuard>[1];
    const clear: GuardPorts = { drops: () => new Map(), hold: () => null, head: () => head };
    const cases: [Partial<GuardPorts>, string][] = [
      [{ hold: () => 'OP: wait for #46899' }, 'land hold on #46900'],
      [{ drops: () => new Map([[46900, { pr: 46900, head, by: 'OP', why: 'poison', at: 'x' }]]) }, 'was dropped'],
      [{ head: () => 'ee'.repeat(20) }, 'head moved'],
      [{ drops: () => 'unreadable' as const }, 'unreadable'],
    ];
    for (const [over, why] of cases) {
      const w = opEnqueueWrite(queue, facts, 'OP', () => underLockGuard(facts, { ...clear, ...over }));
      expect(w.ok).toBe(false);
      expect(w.ok ? '' : w.why).toContain(why);
      expect(queue.snapshot()).toBe('');
    }
    expect(opEnqueueWrite(queue, facts, 'OP', () => underLockGuard(facts, clear)).ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the under-lock hold read fails closed: no file = no hold · a torn or unreadable holds.json = refusal', async () => {
  const { readHoldFailClosed } = await import('./op-enqueue.js');
  const root = mkdtempSync(join(tmpdir(), 'op-enqueue-holds-'));
  try {
    const file = join(root, 'holds.json');
    expect(readHoldFailClosed(file, 46900)).toBeNull();
    writeFileSync(file, '{"46900": {"reason": "wait", "by": "OP"}}');
    expect(readHoldFailClosed(file, 46900)).toBe('wait (by OP)');
    expect(readHoldFailClosed(file, 1)).toBeNull();
    writeFileSync(file, '{"46900": {"rea');
    expect(readHoldFailClosed(file, 46900)).toContain('fail closed');
    mkdirSync(join(root, 'dir.json'));
    expect(readHoldFailClosed(join(root, 'dir.json'), 46900)).toContain('fail closed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
