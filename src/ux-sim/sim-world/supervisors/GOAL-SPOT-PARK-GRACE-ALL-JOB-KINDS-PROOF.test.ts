import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptSpotSignal, drainSpotJobs, spotDrain } from '../../../worker/spot-park.js';
import { snapshotCheckpoint, STOPPED, loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { nodePlace, readCheckpointState, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { endTurn, tryTurn, turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { missionParkScript } from '../../../kit/fleet-conductor/mission-copy-script.js';
import { liveFetchCheckpoints } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { finish } from '../../../kit/gate-desk/index.js';
import { GREEN_EVIDENCE_PERMISSION } from '../../../kit/failure-inbox/green-permission.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { runShard, livePaths, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { git, rig } from '../fleet/spot-edge-conductor.js';
import { makeWorld } from '../fleet/spot-work-checkpoint.js';

test('two minute notice hands off mission, pregate, shard and judge and harvests a completed batch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'park-'));
  try {
    const w = makeWorld(root);
    const host = 'sim-' + process.pid;
    const now = Date.now(), end = new Date(now + 120_000).toISOString();
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd()));
    const io = { policy, storeAbs: join(root, 'store'), objectsFromAbs: w.hq, remoteRepo: '', url: () => w.spot };
    let available = false, cancelled = false;
    const c = rig(join(root, 'fleet'), 'WIP', () => true, {
      drain: h => spotDrain(root, h), goingAway: h => spotDrain(root, h)?.signal === 'interrupt',
      parkMission: (_h, _b, _id, stopped) => {
        execFileSync('sh', ['-c', missionParkScript('WIP', policy, stopped ? 'stopped' : true)], { cwd: w.spot });
        return true;
      },
      cancelMission: () => { cancelled = true; return true; },
      fetchCheckpoints: h => available ? liveFetchCheckpoints(h, io) : { ok: false, detail: 'offline' },
      readBatch: () => JSON.stringify({ envelopes: [{ id: 'DONE', state: 'done', testedGreen: true,
        summary: 'CHILD_RESULT DONE pr=none test-green ' + 'a'.repeat(40) + ' 1 pass 0 fail' }] }),
    }, policy);
    c.hosts = [host];
    nodePlace(c.d(new Date(now)));
    const d = c.d(new Date(now + 1000));
    const l = readLedger(d);
    const mission = Object.values(l.batches)[0]!;
    l.batches.batch = { ...mission, id: 'batch', goals: ['DONE', 'PART'], ship: true, executionPath: undefined };
    l.goals.DONE = { ...l.goals.WIP!, id: 'DONE', batch: 'batch', kind: 'main-red', external: true, why: 'failure-inbox test', done: GREEN_EVIDENCE_PERMISSION }; // what the inbox writes into such a goal
    l.goals.PART = { ...l.goals.WIP!, id: 'PART', batch: 'batch' };
    mission.executionPath = 'mission';
    mission.missionId = 'sim';
    writeFileSync(join(c.dir, 'ledger.json'), JSON.stringify(l));
    writeFileSync(join(w.spot, 'dirty'), 'in flight');
    const desk = liveDeskStore(root);
    const jobs = ['pregate-light', 'sim-scene'];
    const at = new Date(now).toISOString();
    for (const kind of jobs) desk.write({ schema: 1, key: kind, kind, by: 'sim', params: {}, attempt: 1,
      host, status: 'running', queuedAt: at, updatedAt: at, submittedAt: at });
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
    const facts = resolveFacts({ actors: null, ledger: null, tagSchema: loadHostTagSchema(),
      policy: { hosts: { [host]: { roles: ['gate'], health: 'healthy' } } } as never });
    let running = false;
    const pending = runShard(paths, parseLandTrainPolicy(loadLandTrainPolicyFile()), 'ratchet',
      { host, spot: true }, 'candidate', 'main', [], undefined, undefined, {
        gates: [host], resources: { ranked: [host], slots: null,
          facts: facts.hosts.map(f => ({ ...f, ncpu: 32, load1: 0, loadAt: at, memAvailGb: 64 })) },
        execute: async (_, __, opts) => new Promise(resolve => {
          running = true;
          opts.signal!.addEventListener('abort', () => resolve({ rc: 1, out: '' }), { once: true });
        }),
      });
    expect(running).toBe(true);
    acceptSpotSignal(root, host, 'interrupt', end, +d.now, () => {}, () => {});
    const drain = () => drainSpotJobs(root, host, +d.now, d);
    // A refill has the turn: the last harvest waits for it, and gives up only when its own time is over.
    const refill = { dir: d.dir, runId: 'refill' }, done = () => readLedger(d).goals.DONE?.status;
    expect(tryTurn(refill)).toBe(true);
    expect(await drainSpotJobs(root, host, +d.now, d, 300)).toBe(false);
    expect(done()).toBe('placed');
    const last = drain();
    await Bun.sleep(500);
    expect(done()).toBe('placed');
    endTurn(refill);
    expect(await last).toBe(false);   // PART is not copied yet
    expect(turnHolder(refill)).toBeNull();
    expect(cancelled).toBe(true);   // stopped before its last copy
    expect(readLedger(d).goals.DONE?.status).toBe('done');
    const shard = await pending;
    expect(shard.verdict).toBe('preempted');
    expect(readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(row => row.partial)).toMatchObject({ partial: true, outcome: 'infra-retry' });
    expect(readLedger(d).goals.PART?.status).toBe('placed');
    const part = snapshotCheckpoint({ goalId: 'PART', baseSha: git(w.spot, ['rev-parse', 'HEAD']).trim(),
      force: true, refPrefix: policy.capsule.refPrefix, tmpIndex: join(root, 'index'), reason: STOPPED,
      git: (args, env) => execFileSync('git', [...args], { cwd: w.spot, encoding: 'utf8', env: { ...process.env, ...env } }) });
    if (!part.head) throw Error("Fleet checkpoint was not created");
    available = true;
    expect(await drain()).toBe(true);
    expect(await drain()).toBe(true);
    const state = readCheckpointState(d);
    expect(state.goals.PART?.head).toBe(part.head);
    expect(readLedger(d).goals.PART).toMatchObject({ status: 'verified', cls: 'infra' });
    expect(readLedger(d).goals.DONE?.status).toBe('done');
    expect(Date.now()).toBeLessThan(Date.parse(end));
    expect(state.safety?.lost_work).toBe(0);
    expect(git(io.storeAbs, ['show', state.goals.WIP!.head + ':dirty'])).toBe('in flight');
    expect(readLedger(d).goals.WIP).toMatchObject({ status: 'verified', cls: 'infra', why: 'infra_interrupted' });
    for (const key of jobs) {
      finish(desk, key, 1, { rc: 1 }, +d.now);
      expect(desk.read(key)).toMatchObject({ status: 'queued', attempt: 2, params: { avoid_hosts: host } });
      expect(JSON.parse(readFileSync(join(desk.root, 'receipts', key, '1.partial.json'), 'utf8')))
        .toMatchObject({ key, partial: true, outcome: 'infra-retry' });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

for (const provider of ['aws', 'gcp']) test(provider + ' watcher parks and relays on first metadata poll', () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-'));
  try {
    const script = readFileSync('scripts/res/spot-notice-watch.sh', 'utf8');
    mkdirSync(join(root, 'src/worker'), { recursive: true });
    writeFileSync(join(root, 'src/worker/spot-notify.ts'), '');
    const env = { ...process.env, HOME: root };
    const mock = `curl() { case "$*" in
      *preempted*) echo TRUE ;;
      *instance-action*) echo '{"action":"stop","time":"2030-01-01T00:02:00Z"}' ;;
      *) echo sim ;;
    esac; }
    bun() { test -f "$HOME/.elanous/spot/draining" && echo "$3 $5"; }
    sleep() { exit 0; }\n`;
    const { timeoutMs: timeout, pollS } = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd())).capsule.interruption;
    const out = execFileSync('bash', ['-c', mock + script, 'watch', 'sim', provider, 'live', String(pollS), root], { env, timeout });
    expect(out.toString()).toContain('interrupt ' + provider);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
