import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';

const repo = resolve(import.meta.dir, '../../../..');
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

/** The shipped limits (tick_spawn, start rate, open-run cap) on a host past the load brake. */
function busyHost() {
  const root = mkdtempSync(join(tmpdir(), 'rail-slot-'));
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2026-12-22T04:31:00Z');
  let pid = 1000;
  const deps = tickDeps({ now: () => now, hqGate: null, postCard: async () => 'sent', launcher: { root: repo, timeouts: loadRunTimeoutPolicy(),
    load: () => ({ load1: 90, ncpu: 18 }), alive: () => true, stop: () => 'stopped',
    async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; } } }, repo, root);
  deps.vars.seatState = root;
  const fire = async (graphId: string, file: string) => {
    registerTrigger(db, { ...readTriggerDecl(file, repo), graphId }, { now, packageRoot: repo });
    setTriggerStage(db, graphId, 'live', now);
    requestFire(db, graphId, now);
    return tickTriggers(db, deps, { only: graphId });
  };
  return { fire, launched: async (graphId: string, file: string) => (await fire(graphId, file)).some(e => e.event === 'launched') };
}

test('an install and its landing decision start while every shared slot is taken and the load brake is on', async () => {
  const h = busyHost();
  let held = 0;
  while (await h.launched(`ordinary-${held}`, 'graphs/triggers/pr-triage.yaml')) held++;
  expect(await h.launched('one-more', 'graphs/triggers/pr-triage.yaml')).toBe(false);
  expect(await h.launched('rail-on-condition', 'graphs/triggers/rail-on-condition.yaml')).toBe(true);
  expect(await h.launched('rail', 'graphs/ops/rail.yaml')).toBe(true);
  expect(await h.launched('rail', 'graphs/ops/rail.yaml')).toBe(false); // never two rails
  expect(await h.launched('op-ceo-tick', 'graphs/triggers/op-ceo-tick.yaml')).toBe(true); // CEO-TICK-OWN-SLOT
  expect(await h.launched('op-ceo-tick', 'graphs/triggers/op-ceo-tick.yaml')).toBe(false);
}, 60000);

test('SCHEDULE-SLOT-STARVATION: an urgent short tick starts while the ordinary queue is full, one at a time, and the total stays the same', async () => {
  const h = busyHost();
  let held = 0;
  while (await h.launched(`ordinary-${held}`, 'graphs/triggers/pr-triage.yaml')) held++;
  expect(await h.launched('spot-checkpoint', 'graphs/triggers/spot-checkpoint.yaml')).toBe(true);
  expect(await h.launched('guardian-spot-watch', 'graphs/triggers/guardian-spot-watch.yaml')).toBe(false); // the slot is taken
  const shipped = tickLoadPolicy(undefined, { stateRoot: '/nonexistent' });
  const own = new Set([shipped.stages.get('op-ceo-tick')!, shipped.stages.get('spot-checkpoint')!]);
  expect(shipped.max + [...own].reduce((n, s) => n + s.max, 0)).toBe(6); // not-policy: the shipped max_children, unchanged by the shares
  for (const id of ['guardian-spot-watch', 'res-burst-lease', 'guardian-vm-autoscale', 'hq-standby', 'cron-hq-survival-backup-ready-b71b', 'pregate-receipt-collect'])
    expect(shipped.stages.get(id)).toBe(shipped.stages.get('spot-checkpoint'));
}, 60000);

test('MIRROR-COPY-OWN-SLOT: the standby copy starts while the ordinary and urgent slots are full, never two copies', async () => {
  const h = busyHost();
  for (let i = 0; await h.launched(`ordinary-${i}`, 'graphs/triggers/pr-triage.yaml'); i++);
  expect(await h.launched('spot-checkpoint', 'graphs/triggers/spot-checkpoint.yaml')).toBe(true);
  expect(await h.launched('cron-hq-survival-backup-t1-d017', 'graphs/triggers/hq-standby.yaml')).toBe(true);
  expect(await h.launched('cron-hq-survival-backup-t1-d017', 'graphs/triggers/hq-standby.yaml')).toBe(false);
}, 60000);

test('the check after an install starts in the landing decision slot, one of the two at a time', async () => {
  const h = busyHost();
  for (let i = 0; await h.launched(`ordinary-${i}`, 'graphs/triggers/pr-triage.yaml'); i++);
  expect(await h.launched('rail-watch', 'graphs/triggers/rail-watch.yaml')).toBe(true);
  expect(await h.launched('rail-on-condition', 'graphs/triggers/rail-on-condition.yaml')).toBe(false);
}, 60000);

test('the CEO slot comes out of the ordinary limit, so the total stays at max_children for every value of it', () => {
  const root = mkdtempSync(join(tmpdir(), 'ceo-slot-')); // no ledger rows
  try {
    const yaml = (max: number, slots: number) => `max_children: ${max}\nmax_children_ceiling: ${max * 4}\nstage_shares:\n  op: { graphs: [op-ceo-tick], max_children: ${slots}, dedicated: true, from_ordinary: true }\n`;
    for (const max of [6, 9]) {
      const on = tickLoadPolicy(() => yaml(max, 1), { stateRoot: root });
      expect([on.max + on.stages.get('op-ceo-tick')!.max, on.ceiling + 1]).toEqual([max, max * 4]);
      expect(tickLoadPolicy(() => yaml(max, 0), { stateRoot: root }).max).toBe(max); // slot off: the ordinary ticks get it back
    }
    expect(tickLoadPolicy(() => yaml(1, 1), { stateRoot: root }).max).toBe(1); // the last ordinary slot is never taken
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLEAR-SWEEP-PIECES-STARVED: the check of main starts while the ordinary slots are full, one of its slot mates at a time', async () => {
  const h = busyHost();
  for (let i = 0; await h.launched(`ordinary-${i}`, 'graphs/triggers/pr-triage.yaml'); i++);
  expect(await h.launched('four-hour-clear-sweep', 'graphs/triggers/four-hour-clear-sweep.yaml')).toBe(true);
  expect(await h.launched('fed-observe', 'graphs/ops/fed-observe.yaml')).toBe(false); // they share the slot, not the ordinary queue
  expect(await h.launched('heal-agent', 'graphs/triggers/heal-agent.yaml')).toBe(false);
  expect(await h.launched('four-hour-clear-sweep', 'graphs/triggers/four-hour-clear-sweep.yaml')).toBe(false);
}, 60000);
