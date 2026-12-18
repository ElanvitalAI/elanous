import { Database } from 'bun:sqlite';
import { openTriggerRegistry, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMemory } from '../../../kit/immune/memory-ledger.js';
import { runSupplyRefill } from '../../../kit/supply-refill/live.js';
import { acquireTickLock, type TickLockProcess } from '../../../loops/trigger-tick-guard.js';
import { staleTickFirstAid } from '../../../loops/trigger-tick-immune.js';
import type { SimWorldScenario } from '../types.js';

const inputs = ['stale', 'long-txn', 'condition-mismatch'] as const;
type Input = typeof inputs[number];
const now = new Date('2026-12-18T12:00:00Z');

function observeHolder(root: string, mismatch: boolean) {
  const at = '2026-12-18T11:20:00Z';
  const alive = new Set([4101, 4102]);
  const stopped: number[] = [];
  const proc: TickLockProcess = {
    startMs: pid => alive.has(pid) ? Date.parse(at) : null,
    command: pid => pid === 4101 && !mismatch ? 'bun bin/elanous.mjs loop trigger tick --json' : 'editor notes',
    toleranceMs: 5000,
    kill(pid) {
      stopped.push(pid);
      alive.delete(pid);
      if (pid === 4101 && lock.acquired) lock.release();
    },
  };
  const policy = { lockStaleSec: 600 };
  const lock = acquireTickLock(root, { now: new Date(at), self: { pid: 4101, pidStartedAt: at, at }, proc, policy });
  assert.ok(lock.acquired);
  try {
    const next = acquireTickLock(root, { now, self: { pid: 4200, pidStartedAt: null, at: now.toISOString() },
      proc, policy, firstAid: staleTickFirstAid({ stateRoot: root, now, proc }) });
    if (next.acquired) next.release();
    return { outcome: next.acquired ? next.took?.why : next.why, stopped, alive: [...alive],
      records: readMemory(root).map(row => row.key) };
  } finally {
    if (alive.has(4101)) lock.release();
  }
}

// Keep a real registry snapshot open across dispatch, as in TRIGGER-TICK-LONG-TXN.
async function duringReadTransaction(stateRoot: string, graphId: string, refill: () => ReturnType<typeof runSupplyRefill>) {
  const db = openTriggerRegistry(stateRoot);
  const reader = new Database(join(stateRoot, 'graph-trigger-registry.db'));
  try {
    registerTrigger(db, {
      graphId, file: join('graphs/triggers', graphId + '.yaml'), owner: 'DSP',
      cron: '* * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: '{stateRoot}/refilled.json' },
      goalDeadlineMin: 5, maxAttempts: 3, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30,
    }, { now });
    reader.exec('BEGIN');
    reader.query('SELECT count(*) FROM graph_trigger_fires').get();
    const calls: Awaited<ReturnType<typeof runSupplyRefill>>[] = [];
    const events = await tickTriggers(db, {
      now: () => now, vars: { stateRoot, seatState: join(stateRoot, 'seat') },
      postCard: async () => 'card', scheduleAction: async () => {},
      runGraph: async (_decl, _input, runId) => {
        calls.push(await refill());
        return { status: 'done', runId };
      },
    });
    assert.deepEqual(events.filter(e => e.event === 'fired').map(e => e.graphId), ['dsp-supply-refill']);
    assert.equal(calls.length, 1);
    return calls[0]!;
  } finally {
    reader.close();
    db.close();
  }
}

export async function reproduce(root: string, input: Input) {
  const dir = join(root, input, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const ledger = join(dir, 'ledger.json');
  const lock = join(dir, 'conductor.lock');
  writeFileSync(ledger, '{"goals":{}}');
  // The conductor expires a writer after 30 minutes. Keep the long transaction just inside that window.
  const at = input === 'long-txn' ? '2026-12-18T11:31:00Z' : '2026-12-18T11:20:00Z';
  writeFileSync(lock, JSON.stringify({ run: 'slow-trigger', at }));
  const mismatch = input === 'condition-mismatch';
  const refill = () => runSupplyRefill(join(root, input), {
    now: () => now, openPrs: () => [], hotFiles: () => [], setCellBody: () => {},
    git: args => args[0] === 'ls-tree' ? 'src/loops/trigger-tick-guard.ts\nsrc/loops/trigger-tick-guard.test.ts' : '',
    boards: () => [{ version: 'test', items: [{
      id: 'SLOW-TRIGGER', title: 'Slow trigger', status: mismatch ? 'green' : 'yellow', priority: 'P0',
      owner: 'DSP', dispatchKind: 'code', body: 'Target paths: src/loops/trigger-tick-guard.ts',
      doneCriterion: 'Verify the slow trigger', updatedAt: '', updatedBy: 'BRD',
    }] }],
  });
  const { result } = input === 'long-txn' ? await duringReadTransaction(join(root, input), 'dsp-supply-refill', refill) : await refill();
  const observed = {
    status: result.status, injected: result.injected, skipped: result.skipped,
    goals: Object.keys(JSON.parse(readFileSync(ledger, 'utf8')).goals),
    owner: existsSync(lock) ? JSON.parse(readFileSync(lock, 'utf8')).run : null,
    holder: input === 'long-txn' ? null : observeHolder(join(root, input), mismatch),
  };
  if (input === 'long-txn') assert.equal(result.reason, 'conductor ledger busy: conductor run slow-trigger holds the ledger');
  assert.deepEqual(observed, expected[input]);
  return { input, preFix: 'GREEN', ...observed };
}

const expected = {
  stale: { status: 'partial', injected: ['SLOW-TRIGGER'], skipped: {}, goals: ['SLOW-TRIGGER'], owner: null,
    holder: { outcome: 'stale-holder-stopped', stopped: [4101], alive: [4102],
      records: ['loop:loops.trigger-tick.stale:tick-over-lock-stale-sec'] } },
  'long-txn': { status: 'deferred', injected: [], skipped: {}, goals: [], owner: 'slow-trigger', holder: null },
  'condition-mismatch': { status: 'exhausted', injected: [], skipped: { 'not-yellow': 1 }, goals: [], owner: 'slow-trigger',
    holder: { outcome: 'held-unidentified', stopped: [], alive: [4101, 4102], records: [] } },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-TRIGGER-TICK-ANTIGEN-1',
  title: 'Record stale, long-transaction and mismatch trigger outcomes',
  async run(ctx) {
    for (const input of inputs) ctx.recorder.event('supply-refill.pre-fix', await reproduce(ctx.universeRoot, input));
    return { ok: true };
  },
}];
