// DESK-RETIRED-HOST-JOB-REAP proof scenes (C1 · C2 · E1–E12 · U1).
// E12 proc-lifecycle/windows: not applicable — remote gate bodies are POSIX.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnDeskRunner } from '../../../kit/gate-desk/runner.js';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { launchScript, pollRemote } from '../../../kit/gate-desk/detached.js';
import { dispatchOnce, finish, interruptAttempt, submit, type DeskStore } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { DESK_HQ_NETWORK_CUT } from '../../../kit/gate-desk/remote-reap.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { hqNetworkStatePath } from '../../../kit/resource-facts/availability.js';
import { writeHost, type HostWrite } from '../../../resource-ledger/host-registry.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { resetRoomViewMemory } from '../../../resource-ledger/room-view.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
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
const pidGone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const none = { room: () => [], launch: () => null };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-50205-PROOF',
    title: 'Supervised detached poll persists confirmation and prevents false reap',
    async run({ universeRoot: root, recorder }) {
      assert.equal(process.platform, 'linux', 'This proof requires the Linux detached supervisor');
      const store = liveDeskStore(root);
      reg(root, 'add', 'worker-proof', T0);
      const job = seed(store, 'pregate-light', '50205', 'worker-proof', T0);
      const collect = async (outcome: string, at: number) => {
        const child = spawnDeskRunner([root, job.key, String(at), outcome], {
          bin: join(import.meta.dir, 'land-repair-50205-child.ts'), stateDir: root,
        }, 2);
        const status = await new Promise<number | null>((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', resolve);
        });
        assert.equal(status, 0, 'detached collector must exit successfully');
        const report = JSON.parse(readFileSync(join(root, `collector-${outcome}.json`), 'utf8'));
        assert.equal(Number(report.pgid), child.pid);
        assert.notEqual(report.pid, child.pid, 'collector must be a child of the supervisor');
        return report.result;
      };
      const confirmed = await collect('running', T0 + 15 * MIN);
      assert.equal(confirmed.remoteRun?.lastConfirmedAt, new Date(T0 + 15 * MIN).toISOString());
      assert.equal(confirmed.runner, undefined);
      const failed = await collect('failed', T0 + 16 * MIN);
      assert.equal(failed.remoteRun?.lastConfirmedAt, new Date(T0 + 15 * MIN).toISOString());
      assert.match(failed.remoteRun?.lastPollError ?? '', /infra poll/u);
      assert.equal(liveDispatch(root, T0 + 30 * MIN, none).reaped.length, 0);
      assert.equal(store.read(job.key)?.status, 'running');
      recorder.event('desk.supervised-confirmation', { confirmedAt: confirmed.remoteRun.lastConfirmedAt, failedPollPreserved: true });
      return { ok: true };
    },
  },
  {
    id: 'GOAL-DESK-RETIRED-HOST-JOB-REAP-PROOF',
    title: 'Retired spot jobs requeue freeing slots; unreachable registered hosts honor overrun+confirmed poll; POSIX lifecycle holds',
    async run({ universeRoot: root, recorder }) {
      const store = liveDeskStore(root), kinds = loadJobKinds();
      // U1 + C1: retired spot host (2 jobs: pregate-light + cheap-check) + machine-lifecycle terminated host.
      for (const h of ['spot-gone-a', 'spot-ok-b', 'spot-ml-c', 'worker-c2']) reg(root, 'add', h, T0);
      const jPre = seed(store, 'pregate-light', '48062', 'spot-gone-a', T0, { lastPollError: 'infra poll: 255' });
      const jCheap = seed(store, 'cheap-check', '49809', 'spot-gone-a', T0, { lastPollError: 'infra poll: 255' });
      const jMl = seed(store, 'pregate-light', '49577', 'spot-ml-c', T0, { lastPollError: 'infra poll: 255' });
      reg(root, 'retire', 'spot-gone-a', T0 + MIN, 'retired');
      mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
      writeFileSync(join(root, 'machine-lifecycle', 'ledger.jsonl'), JSON.stringify({ at: new Date(T0 + MIN).toISOString(), actor: 'GUARDIAN', old: 'spot-ml-c', step: 'terminate', outcome: 'ok' }) + '\n');
      // E10 + E11: exact collector pid killed (sibling untouched); old collector holds no job lock.
      const collector = spawn('sleep', ['30'], { stdio: 'ignore' }), sibling = spawn('sleep', ['30'], { stdio: 'ignore' });
      try {
        store.write({ ...jPre, runner: { host: hostname(), pid: collector.pid! } });
        const r1 = liveDispatch(root, T0 + 2 * MIN, { ...none, laneCap: l => l === 'cheap-check' ? 8 : null });
        assert.equal(r1.reaped.length, 3);
        assert.equal(r1.running, 0);
        for (const [k, h] of [[jPre.key, 'spot-gone-a'], [jCheap.key, 'spot-gone-a'], [jMl.key, 'spot-ml-c']] as const) {
          const cur = store.read(k)!;
          assert.equal(cur.status, 'queued'); assert.equal(cur.attempt, 2); assert.equal(cur.params.avoid_hosts, h);
          assert.equal(existsSync(join(store.root, 'receipts', k, '1.partial.json')), true);
        }
        for (const end = Date.now() + 2000; !pidGone(collector.pid!) && Date.now() < end;) await Bun.sleep(15);
        assert.equal(pidGone(collector.pid!), true);
        assert.equal(pidGone(sibling.pid!), false);
        assert.equal(store.withLock(jPre.key, () => 'ok'), 'ok');
      } finally { try { collector.kill('SIGKILL'); } catch {} try { sibling.kill('SIGKILL'); } catch {} }
      // C2 + E7 (setsid survives ssh drop, collected inside window) + E8 (double-forked worker holds lease flock -> running).
      const runsDir = join(root, '.elanous/gate-runs'), env = { ...process.env, HOME: root, ELANOUS_GATE_RUNS_DIR: runsDir };
      const ssh: GateRemoteRunner['ssh'] = (_, script, timeout) => {
        const out = spawnSync('sh', ['-s'], { input: script, env, timeout, encoding: 'utf8' });
        return { rc: out.status, stdout: out.stdout, stderr: out.stderr };
      };
      const dfId = 'd'.repeat(32); mkdirSync(join(runsDir, dfId), { recursive: true });
      const df = spawnSync('perl', ['-MFcntl=:flock', '-e', 'open my $f, ">>", $ARGV[0] or die; flock($f, LOCK_EX) or die; my $p = fork(); exit 0 if $p; while (!-e $ARGV[1]) { select(undef,undef,undef,0.02) }', join(runsDir, dfId, 'lease'), join(root, 'go-df')], { stdio: 'ignore' });
      assert.equal(df.status, 0);
      try {
        assert.deepEqual(pollRemote({ host: 'worker-c2', id: dfId, ssh, timeoutMs: 10_000, retireMissing: true }, HEAD), { kind: 'pending', why: 'running', confirmed: true });
      } finally { writeFileSync(join(root, 'go-df'), ''); }
      const jLive = seed(store, 'pregate-light', '49462', 'worker-c2', T0), id = jLive.remoteRun!.id;
      const body = `while [ ! -e "$HOME/go" ]; do sleep 0.02; done\necho '__GATE_DESK_PREGATE_BEGIN__'\necho '{"head":"${HEAD}","steps":[{"name":"diff-check","exit":0}]}'\necho '__GATE_DESK_PREGATE_END__'\nprintf '\\n__GATE_REMOTE_RC=0\\n' >&2\n`;
      const launched = spawnSync('sh', ['-s'], { input: launchScript(id, body, { keepDays: 2, deadlineMs: Date.now() + 30_000 }), env, encoding: 'utf8' });
      assert.equal(launched.status, 0);
      assert.equal(launched.stdout.trim(), id);
      const runner: GateRemoteRunner = { local: () => ({ rc: 0, stdout: HEAD, stderr: '' }), ssh };
      const polled = runJobOnce(root, jLive.key, () => T0 + 15 * MIN, { expectedAttempt: 1, pregateBoundary: { runner, seatState: root } })!;
      assert.equal(polled.remoteRun?.lastConfirmedAt, new Date(T0 + 15 * MIN).toISOString());
      assert.equal(liveDispatch(root, T0 + 30 * MIN, none).reaped.length, 0); // confirmed poll reset window
      writeFileSync(join(root, 'go'), '');
      for (const end = Date.now() + 5000; !existsSync(join(runsDir, id, 'receipt')) && Date.now() < end;) await Bun.sleep(20);
      const done = runJobOnce(root, jLive.key, () => T0 + 31 * MIN, { expectedAttempt: 1, pregateBoundary: { runner, seatState: root } })!;
      assert.equal(done.status, 'done'); assert.equal(done.attempt, 1);
      // C2 unreachable active host past overrun without confirmed poll -> requeued.
      const jUnreach = seed(store, 'cheap-check', '49901', 'worker-c2', T0, { lastPollError: 'infra poll: 255' });
      assert.equal(liveDispatch(root, T0 + 20 * MIN, none).reaped.length, 0);
      const rOver = liveDispatch(root, T0 + 23 * MIN, none);
      assert.deepEqual(rOver.reaped.map(x => x.key), [jUnreach.key]);
      assert.equal(store.read(jUnreach.key)?.status, 'queued'); assert.equal(store.read(jUnreach.key)?.attempt, 2);
      // E9: desk killed between requeue write and event -> next pass does not requeue twice.
      const jCrash = seed(store, 'pregate-light', '49902', 'spot-gone-a', T0);
      const crashStore: DeskStore = { ...store, event: () => { throw new Error('crash-after-write'); } };
      assert.throws(() => interruptAttempt(crashStore, jCrash, { nowMs: T0 + MIN, runnerHost: hostname(), alive: () => false, kill: () => {} }, { maxAttempts: 2, why: 'host-retired: spot-gone-a' }), /crash-after-write/);
      assert.equal(dispatchOnce(store, kinds, { nowMs: T0 + 2 * MIN, runnerHost: hostname(), alive: () => false, kill: () => {}, ...none }).reaped.length, 0);
      assert.equal(store.read(jCrash.key)?.attempt, 2);
      recorder.event('desk.retired-reap', { c1: 3, c2: rOver.reaped.length, posixOnly: true });
      return { ok: true };
    },
  },
  {
    id: 'DESK-RETIRED-HOST-HQ-NETWORK-CUT',
    title: 'E2: HQ network cut suppresses mass requeue and raises one merged incident',
    async run({ universeRoot: root, recorder }) {
      const store = liveDeskStore(root);
      reg(root, 'add', 'net-host-a', T0); reg(root, 'add', 'net-host-b', T0);
      const a = seed(store, 'pregate-light', '50101', 'net-host-a', T0, { lastPollError: 'infra poll: 255' });
      const b = seed(store, 'cheap-check', '50102', 'net-host-b', T0, { lastPollError: 'infra poll: 255' });
      const r1 = liveDispatch(root, T0 + 25 * MIN, none), r2 = liveDispatch(root, T0 + 26 * MIN, none);
      assert.equal(r1.reaped.length, 0); assert.equal(r2.reaped.length, 0);
      assert.deepEqual(r1.hqNetworkHold?.hosts, ['net-host-a', 'net-host-b']);
      assert.equal(store.read(a.key)?.status, 'running'); assert.equal(store.read(b.key)?.status, 'running');
      mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
      writeFileSync(hqNetworkStatePath(root), JSON.stringify({ since: new Date(T0).toISOString() }));
      assert.equal(liveDispatch(root, T0 + 27 * MIN, none).reaped.length, 0);
      const { policy } = loadIncidentPolicy(); assert.ok(policy);
      const open = readIncidents({ stateRoot: root, policy }).filter(i => i.key === DESK_HQ_NETWORK_CUT);
      assert.equal(open.length, 1);
      recorder.event('desk.hq-net-cut', { held: r1.hqNetworkHold?.jobs.length, incidents: open.length });
      return { ok: true };
    },
  },
  {
    id: 'DESK-RETIRED-HOST-UNREADABLE-REGISTRY',
    title: 'E3: missing or corrupt world registry interrupts zero jobs',
    async run({ universeRoot: root, recorder }) {
      const store = liveDeskStore(root);
      const j = seed(store, 'pregate-light', '50201', 'spot-unknown-x', T0);
      assert.equal(liveDispatch(root, T0 + 30 * 60 * MIN, none).reaped.length, 0);
      assert.equal(store.read(j.key)?.status, 'running');
      const path = resourceLedgerPath(root);
      mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, '{{{not-json\n'); resetRoomViewMemory();
      assert.equal(liveDispatch(root, T0 + 31 * 60 * MIN, none).reaped.length, 0);
      assert.equal(store.read(j.key)?.status, 'running');
      recorder.event('desk.unreadable-registry', { status: store.read(j.key)?.status });
      return { ok: true };
    },
  },
  {
    id: 'DESK-RETIRED-HOST-LEASE-REUSE-AND-EXHAUST',
    title: 'E4 lease-matched host reuse · E5 attempt fence · E6 max attempts terminal failed',
    async run({ universeRoot: root, recorder }) {
      const store = liveDeskStore(root), ledgerPath = resourceLedgerPath(root);
      recordWorldEvents([{ event: 'world-actor', at: new Date(T0 + MIN).toISOString(), by: 'GUARDIAN',
        actor: { id: 'vm:spot-reuse-1', kind: 'vm', host: 'spot-reuse-1', mode: 'owner', registered: true, declaredState: 'live',
          meta: { registryState: 'active', registryHealth: 'ready', leaseId: 'lease-2' } } }], ledgerPath);
      resetRoomViewMemory();
      mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
      writeFileSync(join(root, 'machine-lifecycle', 'ledger.jsonl'), JSON.stringify({ at: new Date(T0).toISOString(), actor: 'GUARDIAN', old: 'spot-reuse-1', leaseId: 'lease-1', step: 'terminate', outcome: 'ok' }) + '\n');
      const stale = seed(store, 'pregate-light', '50301', 'spot-reuse-1', T0, { hostLeaseId: 'lease-1' });
      const fresh = seed(store, 'pregate-light', '50302', 'spot-reuse-1', T0 + 2 * MIN, { hostLeaseId: 'lease-2' });
      assert.deepEqual(liveDispatch(root, T0 + 3 * MIN, none).reaped.map(x => x.key), [stale.key]);
      assert.equal(store.read(stale.key)?.status, 'queued'); assert.equal(store.read(stale.key)?.attempt, 2);
      assert.equal(store.read(fresh.key)?.status, 'running');
      finish(store, stale.key, 1, { rc: 0, why: 'late-attempt-1' }, T0 + 4 * MIN); // E5
      assert.equal(store.read(stale.key)?.status, 'queued'); assert.equal(store.read(stale.key)?.attempt, 2);
      reg(root, 'add', 'spot-dead-e6', T0);
      const ex = seed(store, 'pregate-light', '50303', 'spot-dead-e6', T0);
      store.write({ ...ex, attempt: 2 });
      reg(root, 'retire', 'spot-dead-e6', T0 + MIN, 'retired');
      assert.deepEqual(liveDispatch(root, T0 + 4 * MIN, none).reaped.map(x => x.key), [ex.key]);
      const ended = store.read(ex.key)!;
      assert.equal(ended.status, 'failed');
      assert.match(ended.result?.why ?? '', /host-retired:.*max attempts 2 reached/u);
      assert.equal(liveDispatch(root, T0 + 5 * MIN, none).infraRequeued, undefined);
      assert.equal(store.read(ex.key)?.status, 'failed');
      recorder.event('desk.lease-and-exhaust', { staleAttempt: 2, freshStatus: 'running', exhaustedWhy: ended.result?.why });
      return { ok: true };
    },
  },
];
