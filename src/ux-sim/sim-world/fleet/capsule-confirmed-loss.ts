// Real checkpoint recovery through the conductor; only cloud, network and model answers are synthetic.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capsuleCheckpointScene } from './subagent-capsule-checkpoint.js';
import { rig } from './spot-edge-conductor.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { nodeExecution, nodePull, nodeResumeElsewhere, placeOnly, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';

const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export async function runNext(root: string, next: string, goal: string) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'next-state'));
  const registry = new WorkerRegistryStore(':memory:');
  const observed: { before: string | null; after: string | null; commands: number } = { before: null, after: null, commands: 0 };
  try {
    const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, git, prExists: () => true }, { afterDone: null, rulesGatePolicy: null, salvagePushPolicy: null, shipToHqPolicy: null, spotCheckpointPolicy: null,
      env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined },
      runBody: async body => {
        const head = /`git merge --ff-only ([0-9a-f]{40})`/.exec(body.goal)?.[1];
        if (!head) return { state: 'blocked', turns: 1, sessionId: null, reply: '', reason: 'resume command missing' };
        git(body.cwd, ['merge', '-q', '--ff-only', head]);
        observed.before = readFileSync(join(body.cwd, 'part'), 'utf8');
        writeFileSync(join(body.cwd, 'part'), observed.before + 'finished\n');
        git(body.cwd, ['add', 'part']); git(body.cwd, ['commit', '-qm', 'continue the part']);
        observed.after = git(body.cwd, ['show', 'HEAD:part']); observed.commands++;
        return { state: 'done', turns: 1, sessionId: null, reply: 'https://github.com/sim/repo/pull/1', reason: 'continued' };
      } });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'resume', repo: next }), universe: 'sim', stateRoot: join(root, 'next-state'), configDir: join(root, 'next-config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'member', goal, isolationTags: ['verb:make'], files: ['part'] }], kind: 'child-harness', params: { repo: next, workdir }, owner: 'sim', fleet: createWorkerFleet({ store: registry, drivers: [driver] }), host: { hostname: 'host-c', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    return { ...observed, state: result.envelopes[0]?.state, summary: result.envelopes[0]?.summary };
  } finally { registry.close(); setTestStateRoot(previous ?? null); }
}

/** The checkpoint cannot say stopped while its tool lives. A silent server is not a dead server. */
export async function afterConfirmedLoss(root: string, kind: 'reclaimed' | 'aws-address') {
  const cut = await capsuleCheckpointScene(join(root, 'body'), kind, { liveTool: true });
  if (!cut.ok || !('repo' in cut) || !cut.repo) return { phase: 'cut', cut };
  const repo = cut.repo, next = join(root, 'next'), store = join(root, 'hq-store');
  git(root, ['clone', '-q', repo, next]);
  const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const t0 = Date.parse('2026-12-24T00:00:00Z'), old = 'host-a', fresh = 'host-c', id = 'member';
  let off = false;
  let answer: string | null | { unreachable: string } | { died: string } = null;
  const r = rig(join(root, 'conductor'), id, h => h === old, {
    drain: h => h === old ? { host: old, signal: 'interrupt', at: t0, time: new Date(t0 + 60_000).toISOString() } : null,
    goingAway: h => h === old,
    readBatch: h => h === old ? answer : null,
    machineEnded: () => off,
    fetchCheckpoints: h => liveFetchCheckpoints(h, { policy, storeAbs: store, objectsFromAbs: repo, remoteRepo: '~/repo', url: () => repo }),
    seedResume: (h, row) => liveSeedResume(h, row, { policy, storeAbs: store, remoteRepo: '~/repo', url: () => next }),
  }, policy);
  r.hosts = [fresh];
  const d = (minutes: number) => r.d(new Date(t0 + minutes * 60_000));
  const ledger = readLedger(d(0)), g = ledger.goals[id]!;
  Object.assign(g, { status: 'placed', host: old, batch: 'batch-a' });
  ledger.batches['batch-a'] = { id: 'batch-a', host: old, at: new Date(t0).toISOString(), goals: [id], state: 'placed', account: null, executionPath: 'subagent' };
  writeFileSync(join(r.dir, 'ledger.json'), JSON.stringify(ledger));
  nodePull(d(2), old);
  const attempts: Array<{ moved: unknown; status: string | undefined }> = [];
  for (const response of [null, '', { unreachable: 'network timeout' }, { died: 'process status unknown' }, { unreachable: 'network timeout' }] as const) {
    answer = response;
    const result = nodeResumeElsewhere(d(2), old, true);
    attempts.push({ moved: result.moved, status: readLedger(d(2)).goals[id]?.status });
  }
  off = true;
  const after = nodeResumeElsewhere(d(3), old, true);
  nodeExecution(d(3)); placeOnly(d(3), new Set([id]));
  const nextGoal = r.launches[0]?.goals[0];
  const ref = /`git merge --ff-only ([0-9a-f]{40})`/.exec(nextGoal?.goal ?? '')?.[1];
  const continued = ref && nextGoal ? await runNext(root, next, nextGoal.goal) : null;
  return { phase: 'checked', reason: 'said' in cut ? cut.said : null, attempts, moved: after.moved,
    hosts: r.launches.map(x => x.host), continued };
}

export function confirmedLossPassed(result: Awaited<ReturnType<typeof afterConfirmedLoss>>): boolean {
  return result.phase === 'checked' && result.reason === 'ended unfinished: workspace quiescence unconfirmed; wait for host loss'
    && JSON.stringify(result.attempts) === '[{"moved":[],"status":"placed"},{"moved":[],"status":"placed"},{"moved":[],"status":"placed"},{"moved":[],"status":"placed"},{"moved":[],"status":"placed"}]'
    && JSON.stringify(result.moved) === '["member"]' && JSON.stringify(result.hosts) === '["host-c"]'
    && result.continued?.before === 'base\nhalf done\n' && result.continued?.after === 'base\nhalf done\nfinished\n'
    && result.continued?.commands === 1 && result.continued?.state === 'done';
}
