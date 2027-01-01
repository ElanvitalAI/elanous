import { strict as assert } from 'node:assert';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishLaunch, listLaunches, loadRunTimeoutPolicy, readLaunch } from '../../../loops/trigger-launch.js';
import { listFires } from '../../../loops/trigger-ledger-read.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { recordInProcessDurations, rowIsolatePolicy } from '../../../loops/trigger-row-isolate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'LAUNCH-BURST-SPACED';
const beat = 60_000; // one minute
const COUNT = 32; // not-policy: the 22 of 12-22 and ten more, so that one pass cannot start them all
const GAP = loadRunTimeoutPolicy().startRate!.pacing!.gapMs;
const epoch = Date.parse('2026-12-22T17:40:04+09:00');

function registry(root: string, count: number) {
  mkdirSync(join(root, 'graphs'), { recursive: true });
  let db = openTriggerRegistry(root);
  let clock = epoch;
  const starts: { id: string; at: number }[] = [];
  const now = () => new Date(clock);
  const timeouts = loadRunTimeoutPolicy();
  const ids = Array.from({ length: count }, (_, i) => 'burst-' + String(i).padStart(2, '0'));
  for (const [i, graphId] of ids.entries()) {
    const file = 'graphs/' + graphId + '.yaml';
    writeFileSync(join(root, file), 'graph_id: ' + graphId + '\n');
    registerTrigger(db, { graphId, file, owner: 'OP', group: graphId, cron: '40 * * * *', timeZone: 'UTC',
      lane: i === 0 ? undefined : 'reflex', goal: { kind: 'file-mtime', path: '{stateRoot}/' + graphId },
      goalDeadlineMin: 20, maxAttempts: 3, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30 },
    { now: new Date(epoch - beat), packageRoot: root });
  }
  const deps: TriggerTickDeps = {
    now, sleep: async ms => { clock += ms; }, vars: { stateRoot: root, seatState: root },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'sent', scheduleAction: async () => {},
    isolate: { policy: rowIsolatePolicy(), alive: () => false, stop: () => 'gone',
      launch: async () => { throw new Error('unexpected isolation'); } },
    launcher: { root, timeouts, alive: () => false, stop: () => 'gone',
      async start(row) {
        const intent = readLaunch(db, row.runId);
        assert.ok(intent);
        assert.equal(intent.status, 'running');
        assert.equal(intent.pid, null);
        assert.equal(intent.startedAt, now().toISOString());
        starts.push({ id: row.graphId, at: clock });
        // Short-lived children report completion before the next slot opens.
        const goal = join(root, row.graphId);
        writeFileSync(goal, row.runId);
        utimesSync(goal, now(), now());
        finishLaunch(db, row.runId, 'done', now().toISOString());
        return { pid: starts.length, pidStartedAt: now().toISOString() };
      } },
  };
  return { ids, deps, starts, now, get db() { return db; },
    reopen() { db.close(); db = openTriggerRegistry(root); },
    advance(ms: number) { clock += ms; },
  };
}

export async function backlog(root: string) {
  const s = registry(root, COUNT);
  try {
    const first = await tickTriggers(s.db, s.deps);
    const elapsed = +s.now() - epoch;
    const pending = listFires(s.db).filter(f => f.status === 'retry-wait');
    const initial = s.starts.length;
    const peak = (ms = 10_000) => Math.max(...s.starts.map(a => s.starts.filter(b => b.at >= a.at && b.at < a.at + ms).length));
    assert.ok(peak() <= 5, 'starts in sliding 10s = ' + peak());
    assert.ok(peak(13_000) <= 7, 'the burst of 12-22 was 22 in 13 s, now ' + peak(13_000));
    assert.ok(elapsed < beat && initial >= 16, JSON.stringify({ elapsed, initial, first }));
    assert.ok(pending.length > 0, 'more than one pass can start');
    assert.equal(initial + pending.length, COUNT);
    assert.ok(pending.every(f => f.attempt === 0));
    assert.equal(first.filter(e => e.event === 'deferred').length, pending.length);
    s.reopen();
    s.advance(beat - elapsed);
    await tickTriggers(s.db, s.deps);
    assert.ok(+s.now() < epoch + 2 * beat);
    assert.equal(s.starts.length, COUNT);
    assert.equal(new Set(s.starts.map(x => x.id)).size, COUNT);
    assert.ok(peak() <= 5 && peak(13_000) <= 7);
    assert.ok(s.starts.slice(1).every((x, i) => x.at - s.starts[i].at >= GAP));
    assert.ok(listLaunches(s.db).every(l => l.pid !== null && l.status === 'done'));
    return { initial, elapsed, peak: peak(), total: s.starts.length };
  } finally { s.db.close(); }
}

export async function restartRace(root: string) {
  const s = registry(root, 2);
  try {
    await tickTriggers(s.db, s.deps, { only: s.ids[0] });
    s.reopen();
    const peer = openTriggerRegistry(root);
    try {
      await Promise.all([s.db, peer].map(db => tickTriggers(db, s.deps, { only: s.ids[1] })));
    } finally { peer.close(); }
    assert.deepEqual(s.starts.map(x => x.id), [s.ids[0], s.ids[1]]);
    assert.ok(s.starts[1].at - s.starts[0].at >= GAP);
  } finally { s.db.close(); }
}

export async function interruptedWait(root: string) {
  const s = registry(root, 2);
  try {
    const sleep = s.deps.sleep;
    s.deps.sleep = async () => { throw new Error('interrupted before claim'); };
    await assert.rejects(tickTriggers(s.db, s.deps), /interrupted before claim/);
    assert.equal(listLaunches(s.db).length, 1);
    s.reopen();
    s.deps.sleep = sleep;
    // Cross the existing running-fire recovery deadline, then the first retry backoff.
    s.advance(31 * beat);
    const recovery = await tickTriggers(s.db, s.deps);
    assert.ok(recovery.some(e => e.event === 'retry-scheduled' && e.graphId === s.ids[1]));
    s.advance(beat);
    await tickTriggers(s.db, s.deps);
    assert.deepEqual(s.starts.map(x => x.id), [s.ids[0], s.ids[1]]);
  } finally { s.db.close(); }
}

export async function failureVisible(root: string) {
  const s = registry(root, 3);
  try {
    const start = s.deps.launcher!.start;
    s.deps.launcher!.start = async row => {
      if (row.graphId === s.ids[1]) throw new Error('spawn refused');
      return start(row);
    };
    const events = await tickTriggers(s.db, s.deps);
    assert.ok(events.some(e => e.event === 'retry-scheduled' && e.detail?.includes('spawn refused')));
    assert.equal(listLaunches(s.db).filter(l => l.status === 'failed').length, 1);
    assert.deepEqual(s.starts.map(x => x.id), [s.ids[0], s.ids[2]]);
  } finally { s.db.close(); }
}

export async function wrapperSpacing(root: string) {
  const s = registry(root, 2);
  try {
    const iso = s.deps.isolate!;
    const times = new Map([[s.ids[0], iso.policy.budgetMs + 1]]);
    for (let i = 0; i < iso.policy.quarantineAfter; i++)
      recordInProcessDurations(s.db, times, iso.policy, s.now().toISOString());
    iso.launch = async graphId => {
      s.starts.push({ id: graphId, at: +s.now() });
      return { pid: process.pid, pidStartedAt: s.now().toISOString() };
    };
    const events = await tickTriggers(s.db, s.deps);
    assert.ok(events.some(e => e.event === 'row-isolate-launched'));
    assert.deepEqual(s.starts.map(x => x.id), [s.ids[0], s.ids[1]]);
    assert.ok(s.starts[1].at - s.starts[0].at >= GAP);
  } finally { s.db.close(); }
}

export async function delayedSpawnRace(root: string) {
  const s = registry(root, 2);
  const peer = openTriggerRegistry(root);
  const realStarts: { id: string; at: number }[] = [];
  const baseStart = s.deps.launcher!.start;
  s.deps.launcher!.start = async row => {
    if (row.graphId === s.ids[0]) {
      const intent = readLaunch(s.db, row.runId);
      assert.ok(intent);
      assert.equal(intent.status, 'running');
      assert.equal(intent.pid, null);
      await Promise.resolve();
      s.advance(4000);
      realStarts.push({ id: row.graphId, at: +s.now() });
      const goal = join(root, row.graphId);
      writeFileSync(goal, row.runId);
      utimesSync(goal, s.now(), s.now());
      finishLaunch(s.db, row.runId, 'done', s.now().toISOString());
      return { pid: realStarts.length, pidStartedAt: s.now().toISOString() };
    }
    const proc = await baseStart(row);
    realStarts.push({ id: row.graphId, at: +s.now() });
    return proc;
  };
  try {
    await Promise.all([
      tickTriggers(s.db, s.deps, { only: s.ids[0] }),
      tickTriggers(peer, s.deps, { only: s.ids[1] }),
    ]);
    assert.deepEqual(realStarts.map(x => x.id), [s.ids[0], s.ids[1]]);
    assert.ok(realStarts[1].at - realStarts[0].at >= GAP, `real start gap = ${realStarts[1].at - realStarts[0].at}`);
    assert.ok(listLaunches(s.db).every(l => l.pid !== null && l.status === 'done'));
  } finally {
    peer.close();
    s.db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Spread overdue launches across rolling ten-second windows and finish before the next beat',
  async run(ctx) {
    try {
      ctx.recorder.event('burst', await backlog(join(ctx.universeRoot, 'backlog')));
      await restartRace(join(ctx.universeRoot, 'race'));
      await delayedSpawnRace(join(ctx.universeRoot, 'delayed-race'));
      await interruptedWait(join(ctx.universeRoot, 'interrupted'));
      await failureVisible(join(ctx.universeRoot, 'failure'));
      await wrapperSpacing(join(ctx.universeRoot, 'wrapper'));
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
