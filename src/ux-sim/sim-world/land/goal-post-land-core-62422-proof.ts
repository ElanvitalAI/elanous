import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { spotShortOfRoom } from '../../../kit/resource-facts/spot-room.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { finishWorkspace, openWorkspaceStore, workspaceCommand } from '../../../worker/capsule-workspace-store.js';
import { sweepWorkspaceGc, workspaceGcPolicy } from '../../../worker/capsule-workspace-gc.js';
// GOAL-POST-LAND-CORE-62422-PROOF — Failed capsule copies survive disk pressure retention.
// The scene enters the production sweep function with only filesystem/sweep ports faked.
import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type GcPolicy, type WorkspaceGcPort, type WorkspaceRow } from '../../../worker/capsule-workspace-gc.js';
import { sweepHost } from '../../../kit/host-readiness/live.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type SweepCase = {
  removed: boolean;
  exists: boolean;
  salvaged: boolean;
  symlinkSeen: boolean;
  evictions: number;
  entranceCalls: number;
  sshCalls: number;
  hostSwept: boolean;
  diskPressureObserved: boolean;
  failureInputObserved: boolean;
  failureKind: WorkspaceRow['kind'];
  failureState: WorkspaceRow['state'];
  failureOwnerAlive: boolean | null;
  failureCause?: string;
};

async function runSweep(root: string, name: string, now: number, ttl: number, shortAutopsy?: number, symlinkOnly = false,
  kind: WorkspaceRow['kind'] = 'autopsy', state: WorkspaceRow['state'] = 'dead'): Promise<SweepCase> {
  const path = join(root, name);
  let removed = false;
  let salvaged = false;
  let symlinkSeen = false;
  let entranceCalls = 0;
  let sshCalls = 0;
  let observedEvictions = 0;
  let diskPressureObserved = false;
  mkdirSync(path, { recursive: true });
  if (symlinkOnly) {
    const target = join(root, `${name}-node-modules-target`);
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(path, 'node_modules'));
    symlinkSeen = lstatSync(join(path, 'node_modules')).isSymbolicLink();
  }
  const row: WorkspaceRow = {
    path, kind, state, changedAt: 0, ownerAlive: false,
    keepReason: kind === 'autopsy' ? 'capsule-build-failed' : undefined,
    bytes: 1, upperBytes: 0, mounts: [],
    ...(kind === 'snapshot' ? { refcount: 0, pinned: false } : {}),
  };
  const refusals: string[] = [];
  const port: WorkspaceGcPort = {
    exclusive: fn => fn(),
    tryExclusive: fn => ({ ran: true, value: fn() }),
    rows: () => [row],
    folders: () => [],
    freeBytes: () => {
      diskPressureObserved = true;
      return 0;
    },
    put: next => Object.assign(row, next),
    salvage: current => {
      salvaged = true;
      symlinkSeen = symlinkSeen && lstatSync(join(current.path, 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink() === true;
    },
    unmount: () => {},
    remove: current => {
      removed = true;
      rmSync(current.path, { recursive: true, force: true });
    },
    refusal: (_path, reason) => refusals.push(reason),
    prescription: () => {},
    observe: summary => { observedEvictions = summary.evictions; },
  };
  const policy: GcPolicy = {
    yellow: 1, red: 1, grace: 1, ttl, quota: 1,
    evictionOrder: ['snapshot', 'harvested', 'autopsy'],
    ...(shortAutopsy === undefined ? {} : { shortAutopsy, short: () => true }),
  };
  const host: HostFact = {
    host: name, roles: ['gate'], tags: ['billing:spot'], hq: false, paid: false, paidApproved: false,
    health: 'healthy', priority: 1, ncpu: 1, note: null, source: 'policy', preemptible: true,
  };
  const sweep = await sweepHost({
    policy: loadReadinessPolicy(), hosts: [host], done: null, now: () => new Date(now), writeRows: rows => rows.length,
    workspaceGc: { port: requestedHost => { if (requestedHost !== host.host) throw Error('wrong host entrance'); entranceCalls++; return port; }, policy },
    ssh: async requestedHost => {
      if (requestedHost !== host.host) throw Error('wrong host probe');
      sshCalls++;
      return { status: 0, startMs: now, endMs: now, stderr: '', stdout: 'os=Linux\\n' };
    },
  }, host);
  if (refusals.length) throw Error(`unexpected refusal: ${refusals.join(',')}`);
  const failureInputObserved = row.kind === 'autopsy' && row.state === 'dead' && row.ownerAlive === false && row.keepReason === 'capsule-build-failed';
  return {
    removed, exists: existsSync(path), salvaged, symlinkSeen, evictions: observedEvictions,
    entranceCalls, sshCalls, hostSwept: sweep.host === host.host, diskPressureObserved, failureInputObserved,
    failureKind: row.kind, failureState: row.state, failureOwnerAlive: row.ownerAlive, failureCause: row.keepReason,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-62422-PROOF',
    title: 'Failed capsule copies survive disk pressure retention',
    async run(ctx) {
      const retainedSpot = await runSweep(ctx.universeRoot, 'spot-failed-copy', 2 * HOUR, 72 * HOUR, DAY);
      const retainedElsewhere = await runSweep(ctx.universeRoot, 'regular-failed-copy', 2 * HOUR, 72 * HOUR);
      const retainedSymlink = await runSweep(ctx.universeRoot, 'spot-node-modules-link-only', 2 * HOUR, 72 * HOUR, DAY, true);
      const expired = await runSweep(ctx.universeRoot, 'expired-copy', 73 * HOUR, 72 * HOUR);
      const snapshot = await runSweep(ctx.universeRoot, 'ordinary-snapshot', 2 * HOUR, 72 * HOUR, undefined, false, 'snapshot');
      const harvested = await runSweep(ctx.universeRoot, 'ordinary-harvested-copy', 2 * HOUR, 72 * HOUR, undefined, false, 'capsule-ws', 'harvested');

      const c1RealEntranceRetention = retainedSpot.removed === false && retainedElsewhere.removed === false && retainedSymlink.removed === false && retainedSymlink.symlinkSeen === true && retainedSpot.entranceCalls === 1 && retainedSpot.sshCalls === 1 && retainedSpot.hostSwept && retainedSpot.diskPressureObserved && retainedSpot.failureInputObserved;
      const e1OutsideInputsPreserveResults = expired.removed === true && expired.exists === false && expired.evictions === 1
        && snapshot.removed === true && snapshot.exists === false && snapshot.evictions === 1
        && harvested.removed === true && harvested.exists === false && harvested.evictions === 1;
      const u1SyntheticFailurePath = retainedSpot.exists === true && retainedElsewhere.exists === true && retainedSymlink.exists === true
        && retainedSpot.failureKind === 'autopsy' && retainedSpot.failureState === 'dead'
        && retainedSpot.failureOwnerAlive === false && retainedSpot.failureCause === 'capsule-build-failed'
        && retainedSpot.failureInputObserved && retainedSpot.diskPressureObserved
        && retainedSpot.entranceCalls === 1 && retainedSpot.hostSwept;
      ctx.recorder.event('workspace-retention', {
        C1: c1RealEntranceRetention, E1: e1OutsideInputsPreserveResults, U1: u1SyntheticFailurePath,
        realEntrance: retainedSpot.hostSwept && retainedSpot.entranceCalls === 1,
        sshProbeAfterSweep: retainedSpot.sshCalls === 1,
        pressureObserved: retainedSpot.diskPressureObserved,
        syntheticFailureInput: retainedSpot.failureInputObserved,
        failureKind: retainedSpot.failureKind,
        failureState: retainedSpot.failureState,
        failureOwnerDead: retainedSpot.failureOwnerAlive === false,
        failureCause: retainedSpot.failureCause,
        spot24h: retainedSpot.exists,
        elsewhere72h: retainedElsewhere.exists,
        nodeModulesSymlinkOnly: retainedSymlink.exists && retainedSymlink.symlinkSeen,
        expiredCopyRemoved: expired.removed,
        snapshotStillEvicts: snapshot.removed,
        harvestedStillEvicts: harvested.removed,
      });
      if (!c1RealEntranceRetention) return simWorldFailure('C1 failed: pressure removed a failed copy before its retention end', 'C1 failed');
      if (!e1OutsideInputsPreserveResults) return simWorldFailure('E1 failed: an expired copy changed its prior result', 'E1 failed');
      if (!u1SyntheticFailurePath) return simWorldFailure('U1 failed: synthetic reported failures were not retained', 'U1 failed');
      return mainProof[0]!.run(ctx);
    },
  },
];

const mainProof: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-62422-PROOF', title: 'Failed workspace copies survive disk pressure until their retention expires',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'retention'), repo = join(root, 'repo'), pads = join(root, 'pads'), deps = join(root, 'deps'), state = join(root, 'state');
    for (const dir of [repo, pads, deps]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(deps, 'shared'), 'shared');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(repo, 'init', '-q'); writeFileSync(join(repo, '.gitignore'), 'node_modules\n.env\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD'), now = Date.now();
    const copy = (name: string, age: number, opts: { failed?: boolean; finish?: boolean; extra?: (path: string) => void } = {}) => {
      const path = join(pads, name); git(repo, 'worktree', 'add', '--detach', '-q', path);
      symlinkSync(deps, join(path, 'node_modules'), 'dir');
      opts.extra?.(path);
      const store = openWorkspaceStore(state); try { store.register(path, repo, 'fleet-batch', base); } finally { store.close(); }
      if (opts.finish !== false) finishWorkspace(path, opts.failed ?? true, 72 * HOUR, state, now - age * HOUR, join(root, name + '.json'));
      return path;
    };
    // Exercise the actual workspace command, its real ledger and disk/spot probes. The isolated
    // ops ledger raises the pressure threshold; the clock and HQ spot declaration are controlled.
    const set = await setOpsValue({ key: 'capsule-workspace-gc.yaml#yellow_bytes', value: '1099511627776', by: 'GUARDIAN', why: 'isolated retention scene' }, { stateRoot: state });
    assert.equal(set.ok, true, 'isolated pressure threshold was set');
    const probe = openWorkspaceStore(state);
    try { assert.equal(probe.port.freeBytes() < workspaceGcPolicy(state).yellow, true, 'real workspace entrance is under pressure'); } finally { probe.close(); }
    const ordinaryFresh = copy('command-ordinary-fresh', 2), ordinaryBoundary = copy('command-ordinary-boundary', 72), ordinaryExpired = copy('command-ordinary-expired', 73);
    const commandSpotFresh = copy('command-spot-fresh', 2), commandSpotBoundary = copy('command-spot-boundary', 24), commandSpotExpired = copy('command-spot-expired', 25);
    const fixtureStore = openWorkspaceStore(state);
    try {
      const facts = [ordinaryFresh, commandSpotFresh].map(path => { const row = fixtureStore.port.row!(path)!; return [row.kind, row.state, now - row.changedAt, lstatSync(join(path, 'node_modules')).isSymbolicLink(), git(path, 'status', '--porcelain')]; });
      assert.deepEqual(facts, [['autopsy', 'dead', 7200000, true, ''], ['autopsy', 'dead', 7200000, true, '']], 'ordinary and spot reproducer copies failed two hours ago and contain ignored symlinks');
    } finally { fixtureStore.close(); }
    const savedNow = Date.now, savedRoom = process.env.ELANOUS_SPOT_ROOM_GB, savedTtl = process.env.ELANOUS_SPOT_AUTOPSY_MS;
    try {
      Date.now = () => now;
      delete process.env.ELANOUS_SPOT_ROOM_GB;
      delete process.env.ELANOUS_SPOT_AUTOPSY_MS;
      workspaceCommand('sweep', state);
      const commandOrdinary = [ordinaryFresh, ordinaryBoundary, ordinaryExpired].map(existsSync);
      process.env.ELANOUS_SPOT_ROOM_GB = '1000000000';
      process.env.ELANOUS_SPOT_AUTOPSY_MS = String(24 * HOUR);
      workspaceCommand('sweep', state);
      const commandSpot = [commandSpotFresh, commandSpotBoundary, commandSpotExpired].map(existsSync);
      assert.deepEqual([commandOrdinary, commandSpot], [[true, true, false], [true, true, false]], 'workspace command honors ordinary and spot retention under real disk pressure');
      assert.equal(existsSync(join(deps, 'shared')), true, 'workspace command leaves shared dependencies intact');
    } finally {
      Date.now = savedNow;
      if (savedRoom === undefined) delete process.env.ELANOUS_SPOT_ROOM_GB; else process.env.ELANOUS_SPOT_ROOM_GB = savedRoom;
      if (savedTtl === undefined) delete process.env.ELANOUS_SPOT_AUTOPSY_MS; else process.env.ELANOUS_SPOT_AUTOPSY_MS = savedTtl;
    }

    const fresh = copy('fresh', 2);
    const day = copy('day', 24);
    const boundary = copy('boundary', 72);
    const old = copy('old', 73);
    const secret = copy('secret', 73, { extra: path => writeFileSync(join(path, '.env'), 'token=1') });
    const harvested = copy('harvested', 2, { failed: false });
    const live = copy('live', 73, { finish: false });
    const orphan = join(pads, 'orphan');
    git(repo, 'worktree', 'add', '--detach', '-q', orphan);
    utimesSync(orphan, new Date(now - 10 * HOUR), new Date(now - 10 * HOUR));

    // Unchanged snapshot rows + concurrency lock check.
    const lockHolder = openWorkspaceStore(state), contender = openWorkspaceStore(state);
    try {
      lockHolder.port.put({ path: join(pads, 'snap-evict'), kind: 'snapshot', state: 'dead', ownerAlive: false, changedAt: now - HOUR, bytes: 1024, upperBytes: 0, mounts: [], refcount: 0, pinned: false });
      lockHolder.port.put({ path: join(pads, 'snap-pinned'), kind: 'snapshot', state: 'dead', ownerAlive: false, changedAt: now - HOUR, bytes: 1024, upperBytes: 0, mounts: [], refcount: 0, pinned: true });
      const busy = lockHolder.port.exclusive(() => sweepWorkspaceGc(contender.port, workspaceGcPolicy(state), now));
      assert.equal(busy.skippedBusy, true, 'concurrent sweep skips cleanly when pool lock is held');
    } finally { lockHolder.close(); contender.close(); }

    // Unread ledger failure must throw, never look like an empty ledger.
    assert.throws(() => sweepWorkspaceGc({
      exclusive: fn => fn(), rows: () => { throw Error('ledger unreadable'); }, folders: () => [], freeBytes: () => 0,
      put: () => {}, salvage: () => {}, unmount: () => {}, remove: () => {}, refusal: () => {}, prescription: () => {}, observe: () => {},
    }, workspaceGcPolicy(state), now), /ledger unreadable/, 'failed ledger read throws');

    // Unreadable disk in spotShortOfRoom falls back to false (ordinary 72h retention), while low disk on spot returns true.
    assert.equal(spotShortOfRoom(fresh, { ELANOUS_SPOT_ROOM_GB: '50' }, () => { throw Error('statfs failed'); }), false, 'unreadable disk does not trigger short spot retention');
    assert.equal(spotShortOfRoom(fresh, { ELANOUS_SPOT_ROOM_GB: '50' }, () => 10), true, 'spot under disk line triggers short retention');

    const sweep = (short: boolean, at = now) => {
      const store = openWorkspaceStore(state);
      try {
        store.port.freeBytes = () => 0; // fake disk pressure; the ledger, git inspection, salvage and removal are real
        return sweepWorkspaceGc(store.port, { ...workspaceGcPolicy(state), shortAutopsy: 24 * HOUR, short: () => short }, at);
      } finally { store.close(); }
    };
    const first = sweep(false);
    const ordinary = [fresh, day, boundary, old, secret, harvested, live, orphan].map(existsSync);
    assert.deepEqual(ordinary, [true, true, true, false, true, false, true, false], 'ordinary pressure keeps young failures and evicts expired and harvested');
    assert.equal(first.refusals, 1, 'non-rebuildable .env failure is refused without blocking expired removal');
    assert.equal(first.orphans, 1, 'expired unregistered orphan is adopted and swept');
    const rowsAfterFirst = (workspaceCommand('ls', state) as { path: string }[]).map(r => r.path);
    assert.equal(rowsAfterFirst.includes(join(pads, 'snap-evict')), false, 'unpinned zero-ref snapshot is evicted under pressure');
    assert.equal(rowsAfterFirst.includes(join(pads, 'snap-pinned')), true, 'pinned snapshot stays under pressure');
    assert.deepEqual([existsSync(secret), existsSync(harvested), existsSync(live), existsSync(orphan), rowsAfterFirst.includes(join(pads, 'snap-evict')), rowsAfterFirst.includes(join(pads, 'snap-pinned')), first.refusals, first.orphans], [true, false, true, false, false, true, 1, 1], 'unrelated workspace outcomes remain unchanged');

    // Repeated sweep in a row is idempotent and does not delete protected copies.
    const second = sweep(false);
    assert.equal(second.removed ?? undefined, undefined, 'repeated sweep removes nothing further');
    assert.deepEqual([fresh, day, boundary, secret, live].map(existsSync), [true, true, true, true, true], 'repeated sweep preserves protected copies');

    sweep(true);
    const spot = [fresh, day].map(existsSync);
    assert.deepEqual(spot, [true, true], 'spot pressure keeps failures for at least 24 hours');
    assert.deepEqual([ordinary[0], ordinary[1], ordinary[2], spot[0], spot[1]], [true, true, true, true, true], 'failed copies survive ordinary and spot pressure through their retention boundaries');
    sweep(true, now + 1);
    assert.deepEqual([fresh, day].map(existsSync), [true, false], 'spot copy is reclaimed after 24 hours');
    assert.equal(existsSync(join(deps, 'shared')), true, 'shared symlink target survives');

    ctx.recorder.event('workspace.retention', { ordinary: '72h', spot: '24h', fresh: '2h' });
    {
    const root = join(ctx.universeRoot, 'retention-secondary'), repo = join(root, 'repo'), pads = join(root, 'pads'), deps = join(root, 'deps'), state = join(root, 'state');
    for (const dir of [repo, pads, deps]) mkdirSync(dir, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
    git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD'), at = 1_000_000_000, hour = 3_600_000;
    const copy = (name: string, kept = true) => {
      const path = join(pads, name); git(repo, 'worktree', 'add', '--detach', '-q', path);
      symlinkSync(deps, join(path, 'node_modules'), 'dir');
      const s = openWorkspaceStore(state); try { s.register(path, repo, 'fleet-batch', base); } finally { s.close(); }
      finishWorkspace(path, kept, 72 * hour, state, at, join(root, name + '.json'));
      return path;
    };
    const spot = copy('spot'), ordinary = copy('ordinary'), harvested = copy('harvested', false);
    const sweep = (now: number) => {
      const s = openWorkspaceStore(state);
      try { return sweepWorkspaceGc({ ...s.port, freeBytes: () => 1 }, { ...workspaceGcPolicy(state), yellow: 2, red: 0, shortAutopsy: 24 * hour, short: path => path === spot }, now); }
      finally { s.close(); }
    };
    sweep(at + 2 * hour);
    assert.deepEqual([spot, ordinary, harvested].map(existsSync), [true, true, false]);
    sweep(at + 24 * hour);
    assert.deepEqual([spot, ordinary].map(existsSync), [true, true]);
    sweep(at + 24 * hour + 1);
    assert.deepEqual([spot, ordinary].map(existsSync), [false, true]);
    sweep(at + 72 * hour);
    assert.equal(existsSync(ordinary), true);
    sweep(at + 72 * hour + 1);
    assert.equal(existsSync(ordinary), false);
    sweep(at + 73 * hour);
    assert.equal(existsSync(deps), true);
    ctx.recorder.event('retention.checked', { spot: '24h', ordinary: '72h', pressure: true });
    }
    return { ok: true };
  },
}];
