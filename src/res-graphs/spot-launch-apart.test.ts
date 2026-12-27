// SPOT-LAUNCH-APART — 12-23: one round launched four spots, waited for the slowest, joined all, then prepared them; the door was shut from 11:37
// to 12:09. The launch graph now ends at the launch, and every machine is prepared on its own while others are still being launched.
import { readGraphFile } from '../graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultConditionProbes } from '../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from '../loops/trigger-registry.js';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';
import { nodeGuard, nodeFacts, nodeLaunch, nodePrepare, nodeRetire, withFleetLock, type SpotDeps } from './spot-workers.js';

const graph = (id: string) => readGraphFile(resolve(import.meta.dir, '../../graphs/triggers', `${id}.yaml`)) as {
  nodes: { node_id: string }[] };
const until = async (what: () => boolean) => { for (let i = 0; i < 400 && !what(); i++) await Bun.sleep(10); expect(what()).toBe(true); };

test('a spot is ready while another is still being launched and a third hangs; the failed one is ended; none waits for another', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'spot-apart-'));
  const w = spotWorld(universe, { gateMinutes: 9, firstTries: 9, stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 42 } } } }) });
  let openLaunch!: () => void, openHung!: () => void;
  const lateLaunch = new Promise<void>(done => { openLaunch = done; }), hung = new Promise<void>(done => { openHung = done; });
  try {
    w.setPressure(true);
    const base = w.deps(), plain = base.spotAsync!.bind(base);
    const [fine, slow, failing, late] = [1, 2, 3, 4].map(n => `spot-aws-sim-${n}`) as [string, string, string, string];
    let called = 0;
    const d: SpotDeps = { ...base, startPrepare: () => { called++; }, spotAsync: async (step, host, offer) => {
      if (step === 'launch' && host === late) await lateLaunch;
      if (step === 'join' && host === slow) await hung;
      if (step === 'join' && host === failing) return { status: 1, stdout: '', stderr: 'it never joined' };
      return plain(step, host, offer);
    } };
    const state = (host: string) => w.fleet().workers.find(x => x.host === host)?.state;
    await nodeFacts(d); nodeGuard(d);
    const launching = nodeLaunch(d);
    await until(() => state(slow) === 'joining');
    expect(JSON.parse(readFileSync(join(w.root, 'spot-workers/prepare-wanted.json'), 'utf8'))).toMatchObject({ host: expect.stringContaining('spot-aws-sim-') });
    expect(called).toBe(3); // each machine handed over calls the other graph itself; the fourth is still being launched
    const preparing = nodePrepare(d, 10);
    await until(() => state(fine) === 'ready' && w.calls.includes(`terminate:${failing}`));
    expect([state(slow), state(late), state(failing)]).toEqual(['joining', 'launching', 'failed']);
    // The launch round ends although a preparation still hangs, and the same preparation run takes the late one.
    openLaunch();
    expect((await launching).outcome).toBe('ok');
    await until(() => state(late) === 'ready');
    expect(state(slow)).toBe('joining');
    openHung();
    const done = await preparing;
    expect(state(slow)).toBe('ready');
    expect([done.outcome, (done.results as { host: string; ready: boolean }[]).filter(r => !r.ready).map(r => r.host)]).toEqual(['fail', [failing]]);
    expect((await nodePrepare(d, 10)).outcome).toBe('none');
  } finally { openLaunch(); openHung(); w.restoreEnv(); rmSync(universe, { recursive: true, force: true }); }
});

test('a machine that passed every step is kept while the fleet ledger is busy: it waits, and the next run goes on with it', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'spot-register-waits-'));
  const w = spotWorld(universe), lock = join(w.root, 'spot-workers/fleet.lock');
  try {
    w.setPressure(true);
    const base = w.deps(), plain = base.spotAsync!.bind(base);
    let freeAfterMs: number | null = null, smoked = 0;
    // Another process takes the ledger just when the machine is about to be registered.
    const d: SpotDeps = { ...base, policy: { ...base.policy, onboard: { ...base.policy.onboard, ledgerWaitMin: 0.03 } }, spotAsync: async (step, host, offer) => {
      const r = await plain(step, host, offer);
      if (step === 'smoke' && ++smoked) { writeFileSync(lock, ''); if (freeAfterMs !== null) setTimeout(() => rmSync(lock, { force: true }), freeAfterMs); }
      return r;
    } };
    const machine = () => w.fleet().workers[0]!;
    await nodeFacts(d); nodeGuard(d); await nodeLaunch(d);
    rmSync(join(w.root, 'spot-workers/prepare-wanted.json'), { force: true });
    expect((await nodePrepare(d, 10)).outcome).toBe('fail');
    expect([machine().state, machine().failureAt, w.calls.filter(c => c.startsWith('terminate:'))]).toEqual(['onboarding', undefined, []]);
    // The next run is asked for at once, and it registers the same machine as soon as the ledger is free.
    expect(JSON.parse(readFileSync(join(w.root, 'spot-workers/prepare-wanted.json'), 'utf8'))).toMatchObject({ host: machine().host });
    rmSync(lock); freeAfterMs = 300;
    expect((await nodePrepare(d, 10)).outcome).toBe('ok');
    expect([machine().state, smoked, w.fleet().workers.length]).toEqual(['ready', 2, 1]);
  } finally { rmSync(lock, { force: true }); w.restoreEnv(); rmSync(universe, { recursive: true, force: true }); }
});

test('ledger work that holds the lock for over five seconds still succeeds, and one row names who held it', () => {
  const universe = mkdtempSync(join(tmpdir(), 'spot-lock-held-'));
  const w = spotWorld(universe), rows = () => readFileSync(join(w.root, 'spot-workers/events.jsonl'), 'utf8').split('\n').filter(x => x.includes('fleet-lock-held'));
  try {
    const { root } = w.deps();
    withFleetLock({ root }, () => undefined);
    expect(withFleetLock({ root }, () => { Bun.sleepSync(5_100); return 'saved'; })).toBe('saved');
    expect(rows().map(x => JSON.parse(x) as { pid: number; ms: number })).toEqual([expect.objectContaining({ pid: process.pid, ms: expect.any(Number) })]);
  } finally { w.restoreEnv(); rmSync(universe, { recursive: true, force: true }); }
}, 20_000);

test('a machine another door joins itself is not touched', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'spot-apart-own-'));
  const w = spotWorld(universe);
  try {
    w.setPressure(true);
    const d = w.deps();
    await nodeFacts(d);
    expect((await nodeLaunch(d, d.policy.offers[0]!)).outcome).toBe('ok');
    expect((await nodePrepare(d, 10)).outcome).toBe('none');
    expect(w.fleet().workers.map(x => x.state)).toEqual(['joining']);
  } finally { w.restoreEnv(); rmSync(universe, { recursive: true, force: true }); }
});

test('the handover starts the other graph through the trigger registry, once for each machine handed over', async () => {
  expect(graph('guardian-spot-workers').nodes.map(n => n.node_id).filter(id => ['join', 'onboard'].includes(id))).toEqual([]);
  const universe = mkdtempSync(join(tmpdir(), 'spot-apart-trigger-')), stateRoot = join(universe, 'triggers');
  const w = spotWorld(universe), seatState = resolve(w.root, '../..'), db = openTriggerRegistry(stateRoot);
  const id = 'guardian-spot-prepare', runs: string[] = [];
  let now = new Date();
  const deps: TriggerTickDeps = { now: () => now, vars: { seatState, stateRoot }, probes: { ...defaultConditionProbes(), now: () => now }, postCard: async () => 'card', scheduleAction: async () => {},
    runGraph: async (_, input, runId) => { runs.push(input.graphId); await nodePrepare(w.deps(), 10); return { status: 'done', runId }; } };
  try {
    expect(w.root).toBe(join(seatState, 'RES/graph-state'));
    registerTrigger(db, readTriggerDecl(`graphs/triggers/${id}.yaml`, resolve(import.meta.dir, '../..')), { now });
    const tick = async (minutes: number) => { now = new Date(+now + minutes * 60_000); await tickTriggers(db, deps, { only: id }); };
    await tick(1); runs.length = 0;
    await tick(2); expect(runs).toEqual([]);   // nothing was handed over
    w.setPressure(true);
    const d = w.deps(); await nodeFacts(d); nodeGuard(d);
    expect((await nodeLaunch(d)).outcome).toBe('ok');
    expect(w.fleet().workers.every(x => x.state === 'joining')).toBe(true);
    await tick(2);
    expect([runs, w.fleet().workers.map(x => x.state)]).toEqual([[id], w.fleet().workers.map(() => 'ready')]);
    await tick(2); expect(runs).toEqual([id]);
  } finally { db.close(); w.restoreEnv(); rmSync(universe, { recursive: true, force: true }); }
});

test('waiting for a preparation slot never makes a machine «stuck»; rows from before the split are taken; one that throws is ended with its reason', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'spot-apart-wait-')), w = spotWorld(universe, { gateMinutes: 9, firstTries: 9, stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 42 } } } }) });
  let open!: () => void; const busy = new Promise<void>(done => { open = done; });
  try {
    w.setPressure(true);
    const base = w.deps(), plain = base.spotAsync!.bind(base);
    await nodeFacts(base); nodeGuard(base);
    expect((await nodeLaunch(base)).outcome).toBe('ok');
    const fleet = w.fleet(), hosts = fleet.workers.map(x => x.host), [first, second] = hosts as [string, string];
    expect(hosts.length).toBeGreaterThan(2);
    // The rows of a release without the handover mark.
    for (const row of fleet.workers) delete row.handed;
    writeFileSync(join(w.root, 'spot-workers/fleet.json'), JSON.stringify(fleet));
    const policy = { ...base.policy, onboard: { ...base.policy.onboard, concurrency: 1 }, fleet: { ...base.policy.fleet, joinTimeoutMin: 0.005 } };
    const thrown = hosts[2]!;
    const d: SpotDeps = { ...base, policy, readyClock: () => new Date(), spotAsync: async (step, host, offer) => {
      if (host === thrown && step === 'join') throw new Error('made-up crash');
      if (step === 'source' || step === 'version') await busy;
      return plain(step, host, offer);
    } };
    const at = (host: string) => Date.parse(w.fleet().workers.find(x => x.host === host)!.stateAt);
    const running = nodePrepare(d, 10);
    await until(() => w.fleet().workers.filter(x => x.state === 'onboarding').length >= 2);
    const before = Math.min(at(first), at(second));
    await until(() => Math.max(at(first), at(second)) > before + policy.fleet.joinTimeoutMin * 60_000);
    // The guard and the retire step of the launch graph, at a moment past the limit from when they began to wait: neither is ended.
    const guarded = { ...d, now: new Date(before + policy.fleet.joinTimeoutMin * 60_000) };
    await nodeFacts(guarded); nodeGuard(guarded); await nodeRetire(guarded);
    expect([first, second].map(h => [w.calls.includes(`terminate:${h}`), w.fleet().workers.find(x => x.host === h)!.state])).toEqual([[false, 'onboarding'], [false, 'onboarding']]);
    open(); await running;
    expect([first, second].map(h => w.fleet().workers.find(x => x.host === h)!.state)).toEqual(['ready', 'ready']);
    for (const host of [thrown]) {
      const ended = w.fleet().workers.find(x => x.host === host)!;
      expect([host, !!ended.endedAt, w.calls.includes(`terminate:${host}`), ended.why]).toEqual([host, true, true, expect.stringContaining('made-up crash')]);
    }
  } finally { open(); w.restoreEnv(); rmSync(universe, { recursive: true, force: true }); }
});

test('a preparation that throws ends its own machine with the reason, and the next one is prepared', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'spot-apart-throw-')), w = spotWorld(universe, { gateMinutes: 9, firstTries: 9, stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 42 } } } }) });
  try {
    w.setPressure(true);
    const base = w.deps();
    await nodeFacts(base); nodeGuard(base);
    expect((await nodeLaunch(base)).outcome).toBe('ok');
    const [broken] = w.fleet().workers.map(x => x.host) as [string];
    const detection = { os: 'linux', cpus: 8, ramGiB: 61 };
    const onboard = (host: string) => { if (host === broken) throw new Error('made-up crash while preparing'); return { outcome: 'registered', host, detection, steps: [] }; };
    await nodePrepare({ ...base, onboard } as unknown as SpotDeps, 10);
    const row = (host: string) => w.fleet().workers.find(x => x.host === host)!;
    expect([!!row(broken).endedAt, w.calls.includes(`terminate:${broken}`), row(broken).why]).toEqual([true, true, expect.stringContaining('made-up crash while preparing')]);
    expect(w.fleet().workers.filter(x => x.host !== broken).map(x => x.state)).toEqual(w.fleet().workers.slice(1).map(() => 'ready'));
  } finally { w.restoreEnv(); rmSync(universe, { recursive: true, force: true }); }
});
