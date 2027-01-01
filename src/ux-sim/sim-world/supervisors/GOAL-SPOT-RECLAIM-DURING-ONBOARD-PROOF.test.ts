// SPOT-RECLAIM-DURING-ONBOARD: a spot the cloud takes back while it is being prepared is a reclaim, not a failed setup. 12-22 20:46 KST:
// AWS ended spot 78113e96 during `bun install`; the ledger said «source_tree_fresh … Updating files: 30%» and AWS was held for 20 min.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeSourceTree, sourceTreeFailure } from '../../../kit/remote-hand/cloud-vm-ready.js';
import { nodeFacts, nodeJoin, nodeLaunch, nodeOnboard, retryMachineOnboarding } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const AWS = 'spot-aws-sim-1', RECLAIM = 'Server.SpotInstanceTermination';
const progress = Array.from({ length: 73 }, (_, i) => `Updating files:  ${i + 28}% (${12637 + i * 440}/44105)`).join('\r');
const cut = { status: 255, stdout: 'bun install v1.3.14\n', stderr: `Cloning into '/home/vmuser/source/elanous-agent'...\n${progress}\nConnection to 203.0.113.9 closed by remote host.\n` };

/** One launch whose source-tree step is cut off while the cloud reports `cloud`; then the same graph again right after. */
async function prepare(cloud: { state: string; reason?: string } | 'unread', check: (w: ReturnType<typeof spotWorld>) => Promise<void> | void) {
  const dir = mkdtempSync(join(tmpdir(), 'spot-reclaim-')); dirs.push(dir);
  const w = spotWorld(dir, {});
  try {
    w.setPressure(true);
    const base = w.deps();
    const policy = { ...base.policy, onboard: { ...base.policy.onboard, againS: 0 } };
    const sourceTree = (host: string) => sanitizeSourceTree(host, 'linux', undefined, () => { if (cloud !== 'unread') w.cloud[host] = cloud; return cut; }, 'a'.repeat(40));
    const spot: typeof base.spot = (step, host, arg) => step === 'cloud' && cloud === 'unread' ? { status: 1, stdout: '', stderr: 'probe failed' } : base.spot(step, host, arg);
    await w.walk('guardian-spot-workers', { ...base, policy, spot, onboardSafety: { ...base.onboardSafety, sourceTree } });
    await check(w);
  } finally { w.restoreEnv(); }
}
const row = (w: ReturnType<typeof spotWorld>, host = AWS) => w.fleet().workers.find(x => x.host === host)!;
const failure = (w: ReturnType<typeof spotWorld>) => w.events().find(e => e.kind === 'onboard-fail')!;

test('a reclaimed spot is counted as reclaimed, and the next launch does not wait', async () => {
  await prepare({ state: 'terminated', reason: RECLAIM }, async w => {
    expect(row(w)).toMatchObject({ state: 'gone', why: `cloud-api:terminated:${RECLAIM}` });
    expect(row(w).failureAt).toBeUndefined();
    expect(w.fleet().preemptions.map(p => p.host)).toEqual([AWS]);
    expect(failure(w)).toMatchObject({ reclaimed: true });
    expect(failure(w).reason).toStartWith(`reclaimed by the cloud during sanitize (cloud-api:terminated:${RECLAIM})`);
    expect([w.burstHosts(), Object.keys(w.registry)]).toEqual([[], []]);
    w.tick(1); w.setPressure(true);
    await w.walk('guardian-spot-workers');
    expect(w.events().filter(e => e.kind === 'launch')).toHaveLength(2);
  });
});

test('a spot the cloud is still stopping leaves without a failure, and the next launch does not wait', async () => {
  for (const state of ['shutting-down', 'stopping', 'stopped', 'suspended']) {
    await prepare({ state, reason: RECLAIM }, async w => {
      expect(row(w)).toMatchObject({ state: 'draining', why: `notice cloud-api:${state}:${RECLAIM}` });
      expect(row(w).failureAt).toBeUndefined();
      expect(w.fleet().preemptions.map(p => p.host)).toEqual([AWS]);
      w.tick(1); w.setPressure(true);
      await w.walk('guardian-spot-workers');
      expect(w.events().filter(e => e.kind === 'launch')).toHaveLength(2);
      if (state === 'shutting-down') { // the end follows: the row closes as gone
        w.cloud[AWS] = { state: 'terminated', reason: RECLAIM };
        await w.walk('guardian-spot-watch');
        expect(row(w)).toMatchObject({ state: 'gone', why: `cloud-api:terminated:${RECLAIM}` });
      } else { // it stays stopped: once the grace and the idle time are over (until then a new spot goes first) our own release closes it, not as a failure
        w.tick(5 + w.deps().policy.fleet.idleMin); w.setPressure(true);
        await w.walk('guardian-spot-workers');
        expect(row(w).state).toBe('retired');
      }
      expect(row(w).failureAt).toBeUndefined();
    });
  }
}, 30_000); // four states × three graph walks; a busy host needs more than 5s

test('a retried preparation that is then reclaimed drops the wait of its earlier failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-reclaim-')); dirs.push(dir);
  const w = spotWorld(dir, {});
  try {
    w.setPressure(true);
    const base = w.deps();
    const policy = { ...base.policy, onboard: { ...base.policy.onboard, againS: 0 } };
    const cutWhile = (cloud: { state: string; reason?: string }) => ({ ...base, policy, onboardSafety: { ...base.onboardSafety,
      sourceTree: (host: string) => sanitizeSourceTree(host, 'linux', undefined, () => { w.cloud[host] = cloud; return cut; }, 'a'.repeat(40)) } });
    const d = cutWhile({ state: 'running' });
    await nodeFacts(d); await nodeLaunch(d); await nodeJoin(d); await nodeOnboard(d);
    expect([row(w).state, typeof row(w).failureAt]).toEqual(['failed', 'string']);
    retryMachineOnboarding(d, row(w)); // the repair door keeps the time of the first failure
    expect(row(w).failureAt).toBeString();
    await nodeOnboard(cutWhile({ state: 'terminated', reason: RECLAIM }), AWS);
    expect(row(w).state).toBe('gone');
    expect(row(w).failureAt).toBeUndefined();
    w.tick(1); w.setPressure(true);
    await w.walk('guardian-spot-workers');
    expect(w.events().filter(e => e.kind === 'launch')).toHaveLength(2);
  } finally { w.restoreEnv(); }
});

test('a spot that still runs, one our account stopped, and an unread state stay failures and hold the next launch', async () => {
  for (const cloud of [{ state: 'running' }, { state: 'terminated', reason: 'Client.UserInitiatedShutdown' }, 'unread'] as const) {
    await prepare(cloud, async w => {
      expect(row(w).state).toBe('failed');
      expect(row(w).failureAt).toBeString();
      expect(w.fleet().preemptions).toEqual([]);
      w.tick(1); w.setPressure(true);
      await w.walk('guardian-spot-workers');
      expect(w.events().filter(e => e.kind === 'launch')).toHaveLength(1);
    });
  }
});

test('the failure names the last real error, not the progress of the clone', async () => {
  await prepare({ state: 'running' }, w => {
    expect(failure(w).reason).toBe("source_tree_fresh: Cloning into '/home/vmuser/source/elanous-agent'... · Connection to 203.0.113.9 closed by remote host.");
    expect(row(w).why).toEndWith('closed by remote host.');
  });
  // A reason the script printed wins over the noise; a very long error keeps its end; nothing at all still says how it ended.
  expect(sourceTreeFailure({ status: 1, stdout: 'x\nlock-mismatch\n', stderr: progress })).toBe('lock-mismatch');
  const built = 'node-pty-build-failed: gyp ERR! not ok (node v22.4.0)';
  expect(sourceTreeFailure({ status: 1, stdout: `${built}\n`, stderr: `${progress}\nnoise 2\n` })).toBe(built);
  const long = sourceTreeFailure({ status: 1, stdout: '', stderr: `${'a'.repeat(900)} fatal: the end` });
  expect([long.length, long.endsWith('fatal: the end')]).toEqual([240, true]);
  expect(sourceTreeFailure({ status: null, stdout: '', stderr: '' })).toBe('exit none');
});

test('a failed catch-up keeps its last line, where the cause stands', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-reclaim-')); dirs.push(dir);
  const w = spotWorld(dir, {});
  try {
    w.setPressure(true);
    const base = w.deps();
    const said = `bun install v1\n${'Checked 801 installs (no changes)\n'.repeat(30)}catch-up failed: no space left on device\n`;
    const spot: typeof base.spot = (step, host, arg) => step === 'version' ? { status: 1, stdout: '', stderr: said } : base.spot(step, host, arg);
    await w.walk('guardian-spot-workers', { ...base, policy: { ...base.policy, onboard: { ...base.policy.onboard, againS: 0 } }, spot });
    for (const text of [String(row(w).why), String(failure(w).reason)]) {
      expect(text).toContain('bun install v1');
      expect(text).toEndWith('no space left on device');
      expect(text.length).toBeLessThanOrEqual(300);
    }
  } finally { w.restoreEnv(); }
});
