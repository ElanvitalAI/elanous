// TRIGGER-TICK-LOCK-SPIRAL (대표 12-08 P0). 09:04→16:xx KST every full registry tick ended «database is locked»: a 250 MB
// rollback-journal registry, overlapping */2 crontab ticks with no single-flight, a dispatch binding that threw after the fire
// claim (1,890 `running` rows with no run id), and no retention. These scenes prove the repair with independent literals:
//   · TRIGGER-TICK-LONG-TXN — a reader holding an open read transaction does not block the tick's writes (WAL) · a binding
//     that cannot be written leaves the window retry-wait (attempt not spent), never an orphan `running` row
//   · TRIGGER-TICK-OVERLAP — the lock is an exclusive SQLite lock on its own file: a second full tick while a fresh live holder
//     runs skips (also through the real CLI) · a released holder hands it over · an unidentifiable holder is never stopped ·
//     a stale live holder gets the exact-PID first aid (antigen loops.trigger-tick.stale · Treg · immune memory row) and the
//     lock is taken only after the kernel released it
//   · retention — old terminal history goes in batches; the newest row of every trigger and every open row stay
import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { simCli } from '../ux-sim/in-process-cli.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerGraphTriggerDispatchBinding } from './graph-trigger-dispatch-lease.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';
import { acquireTickLock, parseTickGuardPolicy, pruneTriggerLedger, tickGuardPolicy, tickHolderPath, tickLockPath, triggerLedgerArchivePath, type TickLockHolder, type TickLockProcess } from './trigger-tick-guard.js';
import { staleTickFirstAid, TICK_STALE_ANTIGEN } from './trigger-tick-immune.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };

const NOW = new Date('2026-12-08T07:00:30Z');

function decl(graphId: string): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron: '* * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 5, maxAttempts: 3, backoffSec: [60],
    cutoverAfter: 0, staleAfterMin: 30 };
}

function deps(stateRoot: string, runGraph: TriggerTickDeps['runGraph'], extra: Partial<TriggerTickDeps> = {}): TriggerTickDeps {
  return { now: () => NOW, vars: { seatState: join(stateRoot, 'seat'), stateRoot }, runGraph, postCard: async () => 'card',
    scheduleAction: async () => {}, ...extra };
}

test('shipped pack: tick_guard reads busy 5000 ms · lock stale 600 s · keep 7 d · batch 5000; a zero is refused', () => {
  const p = tickGuardPolicy();
  expect([p.busyTimeoutMs, p.lockStaleSec, p.stopGraceSec, p.retentionKeepDays, p.retentionBatchRows]).toEqual([5000, 600, 3, 7, 5000]);
  expect(() => parseTickGuardPolicy('tick_guard: { busy_timeout_ms: 0, lock_stale_sec: 1, stop_grace_sec: 1, retention_keep_days: 1, retention_batch_rows: 1, retention_max_bytes: 250000000 }'))
    .toThrow('tick_guard.busy_timeout_ms must be a positive number');
  expect(() => parseTickGuardPolicy('version: 1\n')).toThrow('tick_guard block is required');
});

test('TRIGGER-TICK-LONG-TXN: a reader holding an open read transaction does not block the tick — both triggers fire (WAL)', async () => {
  const state = tmp('ttls-wal-');
  const db = openTriggerRegistry(state);
  const reader = new Database(join(state, 'graph-trigger-registry.db'));
  try {
    expect((db.query('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    registerTrigger(db, decl('sim-a'), { now: NOW });
    registerTrigger(db, decl('sim-b'), { now: NOW });
    reader.exec('BEGIN');
    reader.query('SELECT count(*) FROM graph_trigger_fires').get(); // the read lock stays until COMMIT
    db.exec('PRAGMA busy_timeout = 200'); // a rollback journal would wait this long and throw «database is locked»
    const events = await tickTriggers(db, deps(state, async (_d, _i, runId) => ({ status: 'done', runId })));
    expect(events.filter(e => e.event === 'fired').map(e => e.graphId).sort()).toEqual(['sim-a', 'sim-b']);
    reader.exec('COMMIT');
  } finally { reader.close(); db.close(); }
});

test('TRIGGER-TICK-LONG-TXN: a dispatch binding that cannot be written → retry-wait with the attempt not spent (no orphan running row)', async () => {
  const state = tmp('ttls-bind-');
  const db = openTriggerRegistry(state);
  // The binding SSOT lives under vars.stateRoot: a directory where the db file should be makes every binding write throw.
  const bindRoot = join(state, 'bind');
  mkdirSync(join(bindRoot, 'graph-trigger-registry.db'), { recursive: true });
  try {
    registerTrigger(db, decl('sim-bind'), { now: NOW });
    const events = await tickTriggers(db, { ...deps(state, async (_d, _i, runId) => ({ status: 'done', runId })), vars: { seatState: state, stateRoot: bindRoot } });
    expect(events.map(e => e.event)).toEqual(['deferred']);
    const fire = listFires(db, 'sim-bind', 5)[0]!;
    expect([fire.status, fire.attempt, fire.runId ?? null]).toEqual(['retry-wait', 0, null]);
    expect(fire.error).toContain('deferred: binding:');
    expect(listFires(db, undefined, 50).filter(f => f.status === 'running')).toEqual([]);
  } finally { db.close(); }
});

test('TRIGGER-TICK-LONG-TXN: binding write AND the retry-wait write both fail → the claim stays running, and a later tick recovers it through the crash path (never stuck)', async () => {
  const state = tmp('ttls-bind2-');
  const db = openTriggerRegistry(state);
  const bindRoot = join(state, 'bind');
  mkdirSync(join(bindRoot, 'graph-trigger-registry.db'), { recursive: true });
  try {
    registerTrigger(db, decl('sim-bind2'), { now: NOW });
    const locked = () => { throw new Error('database is locked'); };
    await expect(tickTriggers(db, { ...deps(state, async (_d, _i, runId) => ({ status: 'done', runId })), vars: { seatState: state, stateRoot: bindRoot }, writeFire: locked }))
      .rejects.toThrow('the retry-wait write failed (database is locked) — claim left for crash recovery'); // never a «successful» tick over it
    expect(listFires(db, 'sim-bind2', 5)[0]!.status).toBe('running');
    const later = new Date(NOW.getTime() + (5 + 11) * 60_000); // goal deadline 5 min + the 10 min running grace, plus one
    const recovered = await tickTriggers(db, { ...deps(state, async (_d, _i, runId) => ({ status: 'done', runId })), now: () => later });
    const claimed = listFires(db, 'sim-bind2', 50).find(f => f.window === '2026-12-08T07:00:00.000Z')!;
    expect(recovered.find(e => e.window === claimed.window)?.event).toBe('retry-scheduled');
    expect([claimed.status, claimed.error]).toEqual(['retry-wait', 'run claimed but never reported (tick died mid-run)']);
  } finally { db.close(); }
});

function fakeProc(alive: Map<number, { start: number; cmd: string }>, killed: number[], onKill?: (pid: number) => void): TickLockProcess {
  return { startMs: pid => alive.get(pid)?.start ?? null, command: pid => alive.get(pid)?.cmd ?? null,
    kill: (pid, expectedStartMs) => {
      if (alive.get(pid)?.start !== expectedStartMs) throw new Error(`pid ${pid} is no longer the recorded tick`);
      killed.push(pid); alive.delete(pid); onKill?.(pid);
    }, toleranceMs: 5_000 };
}
const TICK_CMD = 'bun …/bin/elanous.mjs loop trigger tick --state-root /x --json';
const START = Date.parse('2026-12-08T06:59:00Z');
const holderAt = (pid: number, at: string): TickLockHolder => ({ pid, pidStartedAt: new Date(START).toISOString(), at });

test('TRIGGER-TICK-OVERLAP: a fresh live holder → the second tick skips · released → the next tick takes it (no file takeover race)', () => {
  const state = tmp('ttls-lock-');
  const proc = fakeProc(new Map([[4101, { start: START, cmd: TICK_CMD }]]), []);
  const policy = { lockStaleSec: 600 };
  const a = acquireTickLock(state, { now: new Date(START), self: holderAt(4101, '2026-12-08T06:59:00.000Z'), policy, proc });
  expect(a.acquired).toBe(true);
  const b = acquireTickLock(state, { now: NOW, self: { pid: 4202, pidStartedAt: null, at: NOW.toISOString() }, policy, proc });
  expect(b.acquired ? 'acquired' : b.why).toBe('overlap');
  const c = acquireTickLock(state, { now: NOW, self: { pid: 4303, pidStartedAt: null, at: NOW.toISOString() }, policy, proc });
  expect(c.acquired ? 'acquired' : c.why).toBe('overlap'); // two contenders: neither wins while the holder lives
  if (a.acquired) a.release(); // the holder ends (or dies: the kernel drops its lock the same way)
  const d = acquireTickLock(state, { now: NOW, self: { pid: 4404, pidStartedAt: null, at: NOW.toISOString() }, policy, proc });
  expect(d.acquired && !d.took).toBe(true); // a clean release removed its card
  if (d.acquired) d.release();
});

test('TRIGGER-TICK-OVERLAP: handover race — the old holder let go and is still alive, the new holder has the lock but no card yet → never signalled', () => {
  const state = tmp('ttls-handover-');
  const killed: number[] = [];
  const alive = new Map([[4101, { start: START, cmd: TICK_CMD }], [4202, { start: START, cmd: TICK_CMD }]]);
  const proc = fakeProc(alive, killed);
  const old = acquireTickLock(state, { now: new Date(START), self: holderAt(4101, '2026-12-08T06:00:00.000Z'), policy: { lockStaleSec: 600 }, proc });
  if (old.acquired) old.release(); // 4101 keeps living (exit pending) — its card is gone with the release
  expect(existsSync(tickHolderPath(state))).toBe(false);
  // The new holder takes the kernel lock directly (between lock and card), as the real acquire does.
  const raw = new Database(tickLockPath(state)); raw.exec('BEGIN EXCLUSIVE');
  try {
    const r = acquireTickLock(state, { now: NOW, self: { pid: 4303, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc,
      firstAid: () => { throw new Error('must not be asked'); } });
    expect(r.acquired ? 'acquired' : r.why).toBe('held-unidentified');
    expect(killed).toEqual([]);
  } finally { raw.exec('ROLLBACK'); raw.close(); }
});

test('TRIGGER-TICK-OVERLAP: a holder that died while holding leaves its card → the next tick takes the lock and names it', () => {
  const state = tmp('ttls-died-');
  const proc = fakeProc(new Map(), []);
  mkdirSync(join(state, 'loops'), { recursive: true });
  writeFileSync(tickHolderPath(state), `${JSON.stringify(holderAt(4101, '2026-12-08T06:00:00.000Z'))}\n`);
  const r = acquireTickLock(state, { now: NOW, self: { pid: 4303, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc });
  expect(r.acquired && r.took?.why).toBe('previous-holder-died');
  if (r.acquired) r.release();
});

test('TRIGGER-TICK-OVERLAP: a holder card naming a pid reused by another program → never stopped, the tick skips', () => {
  const state = tmp('ttls-reuse-');
  const alive = new Map([[4101, { start: START, cmd: TICK_CMD }]]);
  const killed: number[] = [];
  const proc = fakeProc(alive, killed);
  const a = acquireTickLock(state, { now: new Date(START), self: holderAt(4101, '2026-12-08T06:00:00.000Z'), policy: { lockStaleSec: 600 }, proc });
  alive.set(4101, { start: Date.parse('2026-12-08T06:30:00Z'), cmd: 'vim notes.txt' });
  const r = acquireTickLock(state, { now: NOW, self: { pid: 4505, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc,
    firstAid: () => { throw new Error('must not be asked'); } });
  expect(r.acquired ? 'acquired' : r.why).toBe('held-unidentified');
  expect(killed).toEqual([]);
  if (a.acquired) a.release();
});

test('antigen loops.trigger-tick.stale: a live holder past lock_stale_sec → Treg-checked exact-PID stop · memory row · lock after release', () => {
  const state = tmp('ttls-stale-');
  const killed: number[] = [];
  let held: { release: () => void } | null = null;
  const proc = fakeProc(new Map([[50848, { start: START, cmd: TICK_CMD }]]), killed, () => held?.release()); // the stop ends the holder
  const a = acquireTickLock(state, { now: new Date(START), self: holderAt(50848, '2026-12-08T06:40:00.000Z'), policy: { lockStaleSec: 600 }, proc });
  if (a.acquired) held = a;
  const rows: Array<{ kind: string; key: string; body: Record<string, unknown> }> = [];
  const firstAid = staleTickFirstAid({ stateRoot: state, now: NOW, proc, record: r => rows.push(r), memory: () => [] });
  const r = acquireTickLock(state, { now: NOW, self: { pid: 79721, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc, firstAid });
  expect(killed).toEqual([50848]);
  expect(r.acquired && r.took?.why).toBe('stale-holder-stopped');
  expect(rows.map(x => [x.kind, x.key])).toEqual([['t-memory', `loop:${TICK_STALE_ANTIGEN}:tick-over-lock-stale-sec`]]);
  expect((rows[0]!.body.treatment as { action: string; target: string })).toMatchObject({ action: 'kill-exact-pid', target: '50848' });
  if (r.acquired) r.release();
});

test('antigen loops.trigger-tick.stale: no recorded start time · the same command on a reused pid · unreadable immune memory → never stopped', () => {
  const state = tmp('ttls-ident-');
  const killed: number[] = [];
  const alive = new Map([[50848, { start: START, cmd: TICK_CMD }]]);
  const proc = fakeProc(alive, killed);
  const a = acquireTickLock(state, { now: new Date(START), self: { pid: 50848, pidStartedAt: null, at: '2026-12-08T06:40:00.000Z' }, policy: { lockStaleSec: 600 }, proc });
  const aid = staleTickFirstAid({ stateRoot: state, now: NOW, proc, record: () => {}, memory: () => [] });
  const noStart = acquireTickLock(state, { now: NOW, self: { pid: 79721, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc, firstAid: aid });
  expect(noStart.acquired ? 'acquired' : noStart.why).toBe('held-unidentified');
  if (a.acquired) a.release();
  const b = acquireTickLock(state, { now: new Date(START), self: holderAt(50848, '2026-12-08T06:40:00.000Z'), policy: { lockStaleSec: 600 }, proc });
  alive.set(50848, { start: START + 600_000, cmd: TICK_CMD }); // a NEW tick got the same pid
  const reused = acquireTickLock(state, { now: NOW, self: { pid: 79721, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc, firstAid: aid });
  expect(reused.acquired ? 'acquired' : reused.why).toBe('held-unidentified');
  alive.set(50848, { start: START, cmd: TICK_CMD });
  const blind = staleTickFirstAid({ stateRoot: state, now: NOW, proc, record: () => {}, memory: () => { throw new Error('EACCES memory.jsonl'); } });
  const unread = acquireTickLock(state, { now: NOW, self: { pid: 79721, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc, firstAid: blind });
  expect(unread.acquired ? 'acquired' : unread.why).toBe('stale-holder-kept: immune memory unreadable — not stopping: EACCES memory.jsonl');
  expect(killed).toEqual([]);
  if (b.acquired) b.release();
});

test('antigen loops.trigger-tick.stale: the stale holder lets go between identification and the signal → it is never signalled', () => {
  const state = tmp('ttls-letgo-');
  const killed: number[] = [];
  const proc = fakeProc(new Map([[50848, { start: START, cmd: TICK_CMD }]]), killed);
  const old = acquireTickLock(state, { now: new Date(START), self: holderAt(50848, '2026-12-08T06:40:00.000Z'), policy: { lockStaleSec: 600 }, proc });
  const aid = staleTickFirstAid({ stateRoot: state, now: NOW, proc, record: () => {}, memory: () => [] });
  const r = acquireTickLock(state, { now: NOW, self: { pid: 79721, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc,
    // the handover lands inside the first aid: the old holder releases (card first, then lock) and keeps living
    firstAid: (holder, age, stillHolding) => { if (old.acquired) old.release(); return aid(holder, age, stillHolding); }, stopWaitMs: 200 });
  expect(killed).toEqual([]);
  expect(r.acquired ? 'acquired' : r.why).toBe('stale-holder-kept: holder pid 50848 let go before the stop — not stopping');
});

test('antigen loops.trigger-tick.stale: a holder that survives its stop (SIGTERM ignored in a busy loop) keeps the lock — no second tick beside it', () => {
  const state = tmp('ttls-survive-');
  const proc = fakeProc(new Map([[50848, { start: START, cmd: TICK_CMD }]]), []); // kill recorded, the lock is NOT released
  const a = acquireTickLock(state, { now: new Date(START), self: holderAt(50848, '2026-12-08T06:40:00.000Z'), policy: { lockStaleSec: 600 }, proc });
  const r = acquireTickLock(state, { now: NOW, self: { pid: 79721, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc,
    firstAid: () => ({ stopped: true, detail: 'SIGTERM sent' }), stopWaitMs: 200 });
  expect(r.acquired ? 'acquired' : r.why).toBe('stale-holder-still-holds: SIGTERM sent');
  if (a.acquired) a.release();
});

test('antigen loops.trigger-tick.stale: Treg storm stop (same pid treated 3× in the hour) → holder kept, tick skips, refusal recorded', () => {
  const state = tmp('ttls-storm-');
  const killed: number[] = [];
  const proc = fakeProc(new Map([[50848, { start: START, cmd: TICK_CMD }]]), killed);
  const a = acquireTickLock(state, { now: new Date(START), self: holderAt(50848, '2026-12-08T06:40:00.000Z'), policy: { lockStaleSec: 600 }, proc });
  const key = `loop:${TICK_STALE_ANTIGEN}:tick-over-lock-stale-sec`;
  const prior = [1, 2, 3].map(i => ({ kind: 't-memory' as const, key, at: `2026-12-08T06:5${i}:00.000Z`, body: { treatment: { action: 'kill-exact-pid', target: '50848' } } }));
  const rows: Array<{ body: Record<string, unknown> }> = [];
  const firstAid = staleTickFirstAid({ stateRoot: state, now: NOW, proc, record: r => rows.push(r), memory: () => prior });
  const r = acquireTickLock(state, { now: NOW, self: { pid: 79721, pidStartedAt: null, at: NOW.toISOString() }, policy: { lockStaleSec: 600 }, proc, firstAid });
  expect(killed).toEqual([]);
  expect(r.acquired ? 'acquired' : r.why).toBe('stale-holder-kept: treg refused: repeat-limit');
  expect(rows.map(x => x.body.result)).toEqual(['failure']);
  if (a.acquired) a.release();
});

test('supervisors/GOAL-LAND-REPAIR-45772-PROOF: the real full tick archives only after it acquires the lock', async () => {
  const state = tmp('ttls-cli-');
  const db = openTriggerRegistry(state);
  const archivePath = triggerLedgerArchivePath(db.filename);
  try {
    db.exec(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at) VALUES
      ('retention-proof', '2020-01-01', 'live', 'done', 1, '2020-01-01'),
      ('retention-proof', '2020-01-02', 'live', 'done', 1, '2020-01-02')`);
  } finally {
    db.close();
  }
  const proc = fakeProc(new Map([[process.pid, { start: START, cmd: TICK_CMD }]]), []);
  const held = acquireTickLock(state, { now: new Date(START), self: holderAt(process.pid, NOW.toISOString()), policy: { lockStaleSec: 600 }, proc });
  expect(held.acquired).toBe(true);
  const tick = () => simCli(['--config-dir', state, 'loop', 'trigger', 'tick', '--state-root', state, '--json'], {
    mode: 'spawn', stateRoot: state, injectTestFlag: false, allowPaths: [['loop', 'trigger', 'tick']] });
  const skipped = await tick();
  expect({ code: skipped.exitCode, out: JSON.parse(skipped.stdout).skipped }).toEqual({ code: 0, out: 'overlap' });
  const log = readFileSync(join(state, 'loop-logs', 'elanous-loop-graph-trigger-tick.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  expect(log.map(l => l.skipped)).toEqual(['overlap']);
  expect(existsSync(archivePath)).toBe(false);
  if (held.acquired) held.release();
  const ran = await tick();
  expect(ran.exitCode).toBe(0);
  const archive = new Database(archivePath, { readonly: true });
  try {
    expect(archive.query("SELECT json_extract(row_json, '$.window') AS window FROM trigger_ledger_archive").all())
      .toEqual([{ window: '2020-01-01' }]);
  } finally {
    archive.close();
  }
  const fullLog = readFileSync(join(state, 'loop-logs', 'elanous-loop-graph-trigger-tick.log'), 'utf8').trim().split('\n');
  // #48594 emits tick-think-cap before completion; retention belongs to exactly one completed full pass.
  const completed = fullLog.map(line => JSON.parse(line) as { pruned?: unknown })
    .filter(row => row.pruned !== undefined);
  expect(completed).toHaveLength(1);
  expect(completed[0]!.pruned).toMatchObject({ fires: 1, maxBytes: 250_000_000, sizePressure: false });
}, 60_000);

test('retention: old terminal history goes in batches · the newest row per trigger and every open row stay', () => {
  const state = tmp('ttls-prune-');
  const db = openTriggerRegistry(state);
  try {
    const ins = db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at) VALUES (?, ?, 'live', ?, 1, ?)`);
    for (let d = 1; d <= 20; d++) ins.run('old-a', `2026-11-${String(d).padStart(2, '0')}T00:00:00.000Z`, 'done', 'x');
    ins.run('old-a', '2026-11-21T00:00:00.000Z', 'running', 'x'); // open: never pruned
    ins.run('only-old', '2026-11-02T00:00:00.000Z', 'exception', 'x'); // newest of its trigger: kept
    ins.run('fresh', '2026-12-08T06:00:00.000Z', 'done', 'x');
    const bind = (triggerId: string, dedupeKey: string, graphId: string) => registerGraphTriggerDispatchBinding({ triggerId, dedupeKey, graphId }, { registryRoot: state, stateRoot: state });
    bind('cron:old-a', '2026-11-01T00:00:00.000Z#1', 'old-a');
    bind('cron:fresh', '2026-12-08T06:00:00.000Z#1', 'fresh');
    bind('job:other', 'k-1', 'other'); // not a trigger binding: never touched
    bind('cron:old-a', '2026-11-21T00:00:00.000Z#1', 'old-a'); // its window is still open (running): kept
    bind('cron:fresh', '2026-11-03T00:00:00.000Z#1', 'fresh'); // window pruned earlier but a launch carries its run id: kept
    db.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, input_json)
      VALUES (?, 'fresh', '2026-12-08T06:00:00.000Z', 1, 'k', 'g', '2026-12-08T06:00:01.000Z', 60, 'done', '{}')`)
      .run((db.query("SELECT run_id FROM graph_trigger_dispatch_leases WHERE dedupe_key = '2026-11-03T00:00:00.000Z#1'").get() as { run_id: string }).run_id);
    const first = pruneTriggerLedger(db, NOW, { retentionKeepDays: 7, retentionBatchRows: 15, retentionMaxBytes: 250_000_000 });
    expect([first.fires, first.bindings]).toEqual([15, 1]);
    const second = pruneTriggerLedger(db, NOW, { retentionKeepDays: 7, retentionBatchRows: 15, retentionMaxBytes: 250_000_000 });
    expect(second.fires).toBe(5);
    const left = (db.query('SELECT graph_id, status FROM graph_trigger_fires ORDER BY graph_id, window').all() as Array<{ graph_id: string; status: string }>)
      .map(r => `${r.graph_id}:${r.status}`);
    expect(left).toEqual(['fresh:done', 'old-a:running', 'only-old:exception']);
    expect((db.query('SELECT trigger_id, dedupe_key FROM graph_trigger_dispatch_leases ORDER BY trigger_id, dedupe_key').all() as Array<{ trigger_id: string; dedupe_key: string }>)
      .map(r => `${r.trigger_id} ${r.dedupe_key}`))
      .toEqual(['cron:fresh 2026-11-03T00:00:00.000Z#1', 'cron:fresh 2026-12-08T06:00:00.000Z#1', 'cron:old-a 2026-11-21T00:00:00.000Z#1', 'job:other k-1']);
  } finally { db.close(); }
});
