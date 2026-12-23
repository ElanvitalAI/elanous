import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetOpsValuesMemo, setOpsValue } from '../../kit/ops-values/live.js';
import { createWorkerSelectorSupervisor } from '../../worker/selector-supervisor.js';
import { bindWorkerRegistryFront } from './api.js';
import { WorkerRegistryStore } from './store.js';
import { readSubagentUxFromStore } from './subagent-ux.js';

const temps: string[] = [];
const stores: WorkerRegistryStore[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'worker-watch-retention-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const s of stores.splice(0)) {
    try { s.close(); } catch { /* ignore */ }
  }
  for (const d of temps.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  resetOpsValuesMemo();
});

test('pruneWatch deletes only finished-worker rows older than retention, preserving active workers, recent rows, and MAX(seq)', async () => {
  const stateRoot = makeTempDir();
  resetOpsValuesMemo();
  const res = await setOpsValue(
    {
      key: 'els-worker-ledger.yaml#watch_keep_hours',
      value: 2,
      by: 'OP',
      why: 'test retention override',
    },
    { stateRoot },
  );
  expect(res.ok).toBe(true);

  let nowMs = Date.parse('2026-12-22T00:00:00.000Z');
  const dbPath = join(makeTempDir(), 'worker-registry.sqlite');
  const store = new WorkerRegistryStore(dbPath, () => new Date(nowMs));
  stores.push(store);

  // T = 00:00 — old finished worker (registered twice, then deleted)
  store.registerWorker({ id: 'finished-old', kind: 'cli', goal: 'old job', owner: 'op' });
  store.appendEvent({ workerId: 'finished-old', type: 'output', detail: 'step 1' });
  store.deleteWorker('finished-old');
  nowMs += 60_000;
  store.registerWorker({ id: 'finished-old', kind: 'cli', goal: 'old job 2', owner: 'op' });
  store.deleteWorker('finished-old');

  // T = 00:02 — old active worker (still running!)
  nowMs += 60_000;
  store.registerWorker({ id: 'active-parent', kind: 'cli', goal: 'parent', owner: 'op', paneId: 'p1', eventId: 'e1' });
  store.registerWorker({ id: 'active-child', kind: 'inline-agent', goal: 'child', owner: 'op', parent: 'active-parent', eventId: 'e2' });
  store.appendEvent({ workerId: 'active-child', type: 'tool', eventId: 'tool:1:Bash:start' });

  // T = 03:30 (within 2h of T = 04:00) — recent finished worker
  nowMs = Date.parse('2026-12-22T03:30:00.000Z');
  store.registerWorker({ id: 'finished-recent', kind: 'cli', goal: 'recent job', owner: 'op' });
  store.deleteWorker('finished-recent');

  // T = 04:00 — pruneWatch with 2h retention (cutoff = 02:00)
  nowMs = Date.parse('2026-12-22T04:00:00.000Z');
  const beforeRev = store.currentRevision();
  const beforeCount = (store.db.query('SELECT COUNT(*) AS c FROM worker_watch').get() as { c: number }).c;

  const deleted = store.pruneWatch({ stateRoot });
  expect(deleted).toBe(5); // finished-old had 5 rows: reg, output, stopped, reg, stopped

  const afterCount = (store.db.query('SELECT COUNT(*) AS c FROM worker_watch').get() as { c: number }).c;
  expect(afterCount).toBe(beforeCount - 5);
  expect(store.currentRevision()).toBe(beforeRev);

  // Active worker rows remain untouched even though they were at 00:02 (< 02:00)
  const activeRows = store.capsuleEvents('active-child', 10);
  expect(activeRows.length).toBe(2);

  // Recent finished worker rows remain untouched
  const recentRows = store.capsuleEvents('finished-recent', 10);
  expect(recentRows.length).toBe(2);

  // Re-registering finished-old still increments generation past the 2 pruned registrations
  const reregistered = store.registerWorker({ id: 'finished-old', kind: 'cli', goal: 'third run', owner: 'op' });
  expect(reregistered.generation).toBe(3);
});

test('pruneWatch preserves MAX(seq) even when the latest row belongs to an old finished worker', () => {
  let nowMs = Date.parse('2026-12-20T00:00:00.000Z');
  const store = new WorkerRegistryStore(':memory:', () => new Date(nowMs));
  stores.push(store);

  store.registerWorker({ id: 'w-old-1', kind: 'cli', owner: 'op' });
  store.deleteWorker('w-old-1');
  store.registerWorker({ id: 'w-old-2', kind: 'cli', owner: 'op' });
  store.deleteWorker('w-old-2');

  const maxSeqBefore = store.currentRevision();
  expect(maxSeqBefore).toBe(4);

  // Advance 48 hours (past default 24h retention)
  nowMs += 48 * 3_600_000;
  const deleted = store.pruneWatch();
  expect(deleted).toBe(3); // seq 1, 2, 3 deleted; seq 4 (MAX) kept
  expect(store.currentRevision()).toBe(4);
});

test('all historical readers return identical results before and after pruneWatch', async () => {
  let nowMs = Date.parse('2026-12-20T00:00:00.000Z');
  const dbPath = join(makeTempDir(), 'worker-registry.sqlite');
  const store = new WorkerRegistryStore(dbPath, () => new Date(nowMs));
  stores.push(store);

  // Old finished worker (will be pruned)
  store.registerWorker({ id: 'old-done', kind: 'cli', owner: 'op' });
  store.appendEvent({ workerId: 'old-done', type: 'output', detail: 'done' });
  store.deleteWorker('old-done');

  // Old active worker (will remain)
  nowMs += 60_000;
  store.registerWorker({ id: 'parent-1', kind: 'cli', goal: 'main', owner: 'op', paneId: 'pane-1', eventId: 'e-p1' });
  store.registerWorker({ id: 'sub-1', kind: 'inline-agent', goal: 'subtask', owner: 'op', parent: 'parent-1', eventId: 'e-s1' });
  store.appendEvent({ workerId: 'sub-1', type: 'tool', eventId: 'tool:1:Read:start' });
  store.setActualState('sub-1', 'idle');

  // Recent event within retention window (48h later)
  nowMs += 48 * 3_600_000;
  store.appendEvent({ workerId: 'sub-1', type: 'output', detail: 'progress' });
  const recentSeq = store.currentRevision() - 1;
  const latestSeq = store.currentRevision();

  // Capture all 7 reader outputs BEFORE cleanup
  const stateSinceBefore = store.stateSince('sub-1', 'idle');
  const capsuleBefore = store.capsuleEvents('sub-1', 10);
  const oldCapsuleBefore = store.capsuleEvents('old-done', 10);
  const allEventsBefore = store.eventsSince(0);
  const revisionBefore = store.currentRevision();
  const supervisor = createWorkerSelectorSupervisor({ store, now: () => new Date(nowMs) });
  const supervisorBefore = supervisor.watchEvents(recentSeq);

  const freshStoreBefore = new WorkerRegistryStore(dbPath, () => new Date(nowMs));
  stores.push(freshStoreBefore);
  const subagentUxBefore = readSubagentUxFromStore(freshStoreBefore, { nowMs }).allGroups;
  freshStoreBefore.close();

  // Run retention cleanup
  const deleted = store.pruneWatch();
  expect(deleted).toBe(3);

  // Capture all 7 reader outputs AFTER cleanup
  expect(store.stateSince('sub-1', 'idle')).toBe(stateSinceBefore);
  expect(store.capsuleEvents('sub-1', 10)).toEqual(capsuleBefore);
  expect(store.capsuleEvents('old-done', 10)).toEqual(oldCapsuleBefore);
  expect(store.eventsSince(0)).toEqual(allEventsBefore);
  expect(store.watchNext(1)).toEqual(allEventsBefore[1]);
  expect(store.currentRevision()).toBe(revisionBefore);
  expect(supervisor.watchEvents(recentSeq)).toEqual(supervisorBefore);

  const freshStoreAfter = new WorkerRegistryStore(dbPath, () => new Date(nowMs));
  stores.push(freshStoreAfter);
  const subagentUxAfter = readSubagentUxFromStore(freshStoreAfter, { nowMs }).allGroups;
  expect(subagentUxAfter).toEqual(subagentUxBefore);
  freshStoreAfter.close();

  // SSE reconnect from latestSeq continues delivering new events
  const reader = bindWorkerRegistryFront(store).sseFromLastEventId(String(latestSeq)).getReader();
  try {
    store.appendEvent({ workerId: 'sub-1', type: 'output', detail: 'after-prune' });
    const chunk = await reader.read();
    expect(new TextDecoder().decode(chunk.value)).toContain('after-prune');
  } finally {
    await reader.cancel();
  }

  // Registration count preserved when re-registering pruned finished worker
  const next = store.registerWorker({ id: 'old-done', kind: 'cli', owner: 'op' });
  expect(next.generation).toBe(2);
});


test('compaction preserves revoked hosts and unregistered events', () => {
  let nowMs = Date.parse('2026-12-20T00:00:00.000Z');
  const store = new WorkerRegistryStore(':memory:', () => new Date(nowMs));
  stores.push(store);
  store.upsertHost({ name: 'example' });
  store.revokeHost('example');
  store.appendEvent({ workerId: 'unregistered', type: 'output' });
  store.registerWorker({ id: 'finished', kind: 'cli' });
  store.deleteWorker('finished');
  const before = store.eventsSince(0).filter(e => e.workerId === 'host:example' || e.workerId === 'unregistered');
  nowMs += 48 * 3_600_000;
  store.appendEvent({ workerId: 'recent', type: 'output' });
  expect(store.pruneWatch()).toBe(2);
  const live = store.db.query("SELECT worker_id FROM worker_watch ORDER BY seq").all() as { worker_id: string }[];
  expect(live.filter(e => e.worker_id === 'host:example' || e.worker_id === 'unregistered')).toHaveLength(before.length);
  expect(store.eventsSince(0).filter(e => e.workerId === 'host:example' || e.workerId === 'unregistered')).toEqual(before);
});

test('a failed compaction rolls back and can be retried without losing history', () => {
  let nowMs = Date.parse('2026-12-20T00:00:00.000Z');
  const store = new WorkerRegistryStore(':memory:', () => new Date(nowMs));
  stores.push(store);
  store.registerWorker({ id: 'old', kind: 'cli' });
  store.deleteWorker('old');
  store.appendEvent({ workerId: 'other', type: 'output' });
  const before = store.eventsSince(0);
  nowMs += 48 * 3_600_000;
  store.db.exec("CREATE TRIGGER reject_prune BEFORE DELETE ON worker_watch BEGIN SELECT RAISE(ABORT, 'injected failure'); END");
  expect(() => store.pruneWatch()).toThrow('injected failure');
  expect(store.eventsSince(0)).toEqual(before);
  expect((store.db.query('SELECT COUNT(*) AS n FROM worker_watch_archive').get() as { n: number }).n).toBe(0);
  store.db.exec('DROP TRIGGER reject_prune');
  expect(store.pruneWatch()).toBe(2);
  expect(store.pruneWatch()).toBe(0);
  expect(store.eventsSince(0)).toEqual(before);
});

test('two processes compact the same ledger once and leave its history readable', async () => {
  const path = join(makeTempDir(), 'concurrent.sqlite');
  const store = new WorkerRegistryStore(path, () => new Date('2026-12-20T00:00:00.000Z'));
  stores.push(store);
  store.registerWorker({ id: 'old', kind: 'cli' });
  store.deleteWorker('old');
  store.appendEvent({ workerId: 'other', type: 'output' });
  const before = store.eventsSince(0);
  const source = `import { WorkerRegistryStore } from ${JSON.stringify(new URL('./store.ts', import.meta.url).href)};
    const db = new WorkerRegistryStore(process.argv[1], () => new Date('2026-12-22T00:00:00.000Z'));
    try { console.log(db.pruneWatch()); } finally { db.close(); }`;
  const start = () => Bun.spawn([process.execPath, '-e', source, path], { stdout: 'pipe', stderr: 'pipe' });
  const first = start();
  const second = start();
  const [a, b, outA, outB] = await Promise.all([first.exited, second.exited, new Response(first.stdout).text(), new Response(second.stdout).text()]);
  expect([a, b]).toEqual([0, 0]);
  expect([Number(outA.trim()), Number(outB.trim())].sort()).toEqual([0, 2]);
  expect(store.eventsSince(0)).toEqual(before);
});

test('retention validates inputs and excludes the exact cutoff', () => {
  let nowMs = Date.parse('2026-12-20T00:00:00.000Z');
  const store = new WorkerRegistryStore(':memory:', () => new Date(nowMs));
  stores.push(store);
  store.registerWorker({ id: 'old', kind: 'cli' });
  store.deleteWorker('old');
  store.appendEvent({ workerId: 'other', type: 'output' });
  expect(() => store.pruneWatch({ retentionMs: -1 })).toThrow();
  expect(() => store.pruneWatch({ retentionMs: Number.NaN })).toThrow();
  expect(store.pruneWatch({ retentionMs: 0 })).toBe(0);
  nowMs += 1;
  expect(store.pruneWatch({ retentionMs: 0 })).toBe(2);
});
