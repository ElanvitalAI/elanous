// REBUILD-PR-50205-PROOF: verifies DESK-RETIRED-HOST-JOB-REAP + lock-time re-verification of remoteRun and overdue condition.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, submit, type DeskStore } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { readRemoteHostFacts } from '../../../kit/gate-desk/remote-reap.js';
import { writeHost, type HostWrite } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { resetRoomViewMemory } from '../../../resource-ledger/room-view.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40), MAIN = 'b'.repeat(40), T0 = Date.parse('2026-12-22T00:00:00Z'), MIN = 60_000;
const reg = (root: string, op: HostWrite['op'], host: string, now: number, health = 'ready') => {
  assert.equal(writeHost({ op, host, health, by: 'GUARDIAN', reason: 'sim' }, { ledgerPath: resourceLedgerPath(root), now: new Date(now) }).result, 'applied');
  resetRoomViewMemory();
};
const seed = (store: DeskStore, kind: 'pregate-light' | 'cheap-check', pr: string, host: string, ms: number, extra: Record<string, unknown> = {}) => {
  const job = submit(store, loadJobKinds(), { kind, by: 'SIM', params: kind === 'cheap-check' ? { pr, head: HEAD, main: MAIN } : { pr, head: HEAD } }, ms).job;
  const iso = new Date(ms).toISOString();
  const row = { ...job, status: 'running' as const, host, startedAt: iso, updatedAt: iso, remoteRun: { id: pr.padStart(32, '0'), delta: null, ...extra } };
  store.write(row);
  return row;
};
const none = { room: () => [], launch: () => null };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REBUILD-PR-50205-PROOF',
    title: 'Reap detached remote jobs on retired/unreachable hosts and re-verify remoteRun + overdue under lock',
    async run({ universeRoot: root, recorder }) {
      const store = liveDeskStore(root), kinds = loadJobKinds();
      reg(root, 'add', 'spot-retired', T0);
      reg(root, 'add', 'worker-race', T0);

      // 1. Retired host remoteRun is reaped in the same pass.
      const jRetired = seed(store, 'pregate-light', '50205', 'spot-retired', T0, { lastPollError: 'infra poll: 255' });
      reg(root, 'retire', 'spot-retired', T0 + MIN, 'retired');
      const r1 = liveDispatch(root, T0 + 2 * MIN, none);
      assert.deepEqual(r1.reaped.map((x) => x.key), [jRetired.key]);
      assert.equal(store.read(jRetired.key)?.status, 'queued');
      assert.equal(store.read(jRetired.key)?.attempt, 2);
      assert.equal(existsSync(join(store.root, 'receipts', jRetired.key, '1.partial.json')), true);

      // 2. Must-fix: collector refreshes lastConfirmedAt after overdue check but before interruptAttempt acquires the lock.
      const jRace = seed(store, 'cheap-check', '50206', 'worker-race', T0, { lastPollError: 'infra poll: 255' });
      const now = T0 + 23 * MIN;
      let injected = false;
      const raceStore: DeskStore = {
        ...store,
        withLock(key, fn) {
          return store.withLock(key, () => {
            if (!injected && key === jRace.key) {
              injected = true;
              const cur = store.read(key)!;
              store.write({
                ...cur,
                remoteRun: { ...cur.remoteRun!, lastConfirmedAt: new Date(T0 + 22 * MIN).toISOString() },
              });
            }
            return fn();
          });
        },
      };
      const rRace = dispatchOnce(raceStore, kinds, {
        nowMs: now,
        runnerHost: hostname(),
        alive: () => false,
        kill: () => {},
        remoteHostFacts: () => readRemoteHostFacts(root, now),
        ...none,
      });
      assert.equal(injected, true);
      assert.equal(rRace.reaped.length, 0, 'must not reap job whose lastConfirmedAt was refreshed before lock');
      assert.equal(store.read(jRace.key)?.status, 'running');
      assert.equal(store.read(jRace.key)?.attempt, 1);

      // 3. Must-fix: remoteRun id replaced before interruptAttempt acquires the lock -> noop.
      const jReplaced = seed(store, 'cheap-check', '50207', 'worker-race', T0);
      let replaced = false;
      const replaceStore: DeskStore = {
        ...store,
        withLock(key, fn) {
          return store.withLock(key, () => {
            if (!replaced && key === jReplaced.key) {
              replaced = true;
              const cur = store.read(key)!;
              store.write({
                ...cur,
                remoteRun: { ...cur.remoteRun!, id: 'f'.repeat(32) },
              });
            }
            return fn();
          });
        },
      };
      const rReplace = dispatchOnce(replaceStore, kinds, {
        nowMs: now,
        runnerHost: hostname(),
        alive: () => false,
        kill: () => {},
        remoteHostFacts: () => readRemoteHostFacts(root, now),
        ...none,
      });
      assert.equal(replaced, true);
      assert.equal(rReplace.reaped.length, 0, 'must not reap job whose remoteRun id changed before lock');
      assert.equal(store.read(jReplaced.key)?.status, 'running');

      // 4. The desk asks all servers at once. «running» is a confirmed poll: the job stays past its window, and a later silence is
      // counted from that answer, not from the start.
      reg(root, 'add', 'worker-batch', T0);
      const jBatch = seed(store, 'cheap-check', '50208', 'worker-batch', T0, { lastPollError: 'infra poll: 255' });
      const batch = (at: number, says: 'running' | null) => dispatchOnce(store, kinds, {
        nowMs: at, runnerHost: hostname(), alive: () => false, kill: () => {}, poll: () => null,
        runStates: (jobs) => new Map(says ? jobs.filter((j) => j.key === jBatch.key).map((j) => [j.key, says] as const) : []),
        remoteHostFacts: () => readRemoteHostFacts(root, at), ...none,
      });
      assert.equal(batch(T0 + 40 * MIN, 'running').reaped.some((x) => x.key === jBatch.key), false, 'a server that answers «running» keeps its job');
      assert.equal(store.read(jBatch.key)?.remoteRun?.lastConfirmedAt, new Date(T0 + 40 * MIN).toISOString());
      assert.equal(store.read(jBatch.key)?.remoteRun?.lastPollError, undefined);
      assert.equal(batch(T0 + 50 * MIN, null).reaped.some((x) => x.key === jBatch.key), false, 'silence counts from the last answer');

      recorder.event('desk.rebuild-50205', { retiredReaped: 1, racePrevented: true, replacePrevented: true, batchAnswerConfirms: true });
      return { ok: true };
    },
  },
];
