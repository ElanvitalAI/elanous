import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readHqLease, readHqLeaseWithFile, type HqDeps } from '../../../hq/hq.js';
import { serializeLease } from '../../../hq/lease.js';
import { emptyTrainResult, runLandTrain, type TrainAutopsyCard } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { recordedDrillTakeovers, serveQueue } from '../../../land-graph/train/queue.js';
import { probeDrillTermination, readTrainLease, trainDepartureLease, writeDrillRelease } from '../../../land-graph/train/serve-fence.js';
import type { SimWorldScenario } from '../types.js';

const initialTime = Date.parse('2026-12-14T03:00:00Z');
const designation = {
  drill_run_id: 'drill-fixture',
  train_host: 'host-a',
  expires_at: '2026-12-14T03:30:00Z',
  generation: 13,
};
const policyFile = new URL('../../../../graphs/policies/land-train.yaml', import.meta.url);

function drillFixture(root: string) {
  let now = initialTime;
  let peerReply = 'pending';
  const policyText = readFileSync(policyFile, 'utf8');
  const hqRoot = join(root, '.elanous-hq');
  mkdirSync(hqRoot, { recursive: true });
  const leasePath = join(hqRoot, 'lease.json');
  const designationPath = 'designation-fixture.json';
  const designationFile = join(root, designationPath);
  const graceSec = 1;
  const drainMarginSec = 3;
  const drillPolicy = () => `dr_drill:\n  designation_path: ${designationPath}\n  grace_sec: ${graceSec}\n  drain_margin_sec: ${drainMarginSec}\n`;
  const hq: HqDeps = {
    config: { arbiter: 'host-arbiter', standby: 'host-c' },
    hostPath: join(root, 'missing-host'),
    localPath: join(root, 'local-lease.json'),
    ssh: (_host, script, input) => {
      const seconds = Math.floor(now / 1000);
      const { status, stdout, stderr } = spawnSync('bash', ['-c', `date() { printf '%s\\n' "${seconds}"; }; ${script}`], {
        encoding: 'utf8', input: input ?? '', env: { ...process.env, HOME: root },
      });
      return { status, stdout: stdout ?? '', stderr: stderr ?? '' };
    },
  };
  const update = (generation = 13, row: typeof designation | null = designation, at = initialTime) => {
    now = at;
    const renewedAt = now / 1000;
    writeFileSync(leasePath, serializeLease({ holder: 'host-b', generation, acquiredAt: renewedAt, renewedAt, ttlSeconds: 60 }));
    if (row) writeFileSync(designationFile, JSON.stringify(row));
    else rmSync(designationFile, { force: true });
  };
  update();
  return {
    update,
    setPeerReply: (reply: string) => { peerReply = reply; },
    now: () => now,
    graceEnd: Date.parse(designation.expires_at) + graceSec * 1000,
    takeoverAt: Date.parse(designation.expires_at) + (graceSec + drainMarginSec) * 1000,
    policy: parseLandTrainPolicy(policyText),
    decide: (host: string) => trainDepartureLease(
      () => readTrainLease(path => readHqLeaseWithFile(path, hq), drillPolicy, () => readHqLease(hq),
        (path, row) => writeDrillRelease(path, row, hq.config!.arbiter, hq.ssh),
        (path, row) => writeDrillRelease(path, row, hq.config!.arbiter, hq.ssh),
        (path, row) => probeDrillTermination(path, row, () => ({ status: 0, stdout: peerReply, stderr: '' }))),
      () => host,
    ),
  };
}

async function serveOne(host: string, fixture: ReturnType<typeof drillFixture>, crossExpiry: false | 'finish' | 'abort' = false, root?: string, priorTakeovers?: string) {
  let lines = (crossExpiry ? [1, 2] : [1]).map(pr => ({ pr, note: 'waiting' }));
  let holderDuring: boolean | undefined;
  let finish: (() => void) | undefined;
  const expiry = Date.parse(designation.expires_at);
  const started: number[] = [];
  const cases: TrainAutopsyCard[] = [];
  let landAttempts = 0;
  const events: Record<string, unknown>[] = [];
  await serveQueue({
    queue: {
      read: () => lines,
      take: prs => { lines = lines.filter(line => !prs.includes(line.pr)); },
      requeue: rows => { lines = [...rows, ...lines]; },
    },
    departureLease: () => fixture.decide(host),
    async resolve(prs) {
      return {
        cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: [`car-${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' })),
        skipped: [],
      };
    },
    now: fixture.now,
    async runTrain(cars, hooks) {
      started.push(...cars.map(car => car.pr));
      if (crossExpiry === 'abort') {
        return runLandTrain(cars, {
          main: async () => 'a'.repeat(40),
          build: async (_base, cars) => ({ commit: 'b'.repeat(40), merged: [...cars], conflicts: [] }),
          check: async (_commit, _main, _cars, { signal }) => {
            if (!signal) throw new Error('DR check missing cancellation signal');
            fixture.update(13, designation, expiry);
            const contender = await serveOne('host-b', fixture);
            fixture.update(13, designation, fixture.graceEnd);
            const atGrace = await serveOne('host-b', fixture);
            holderDuring = contender.started.length > 0 || atGrace.started.length > 0;
            if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            return { verdict: 'unmeasured', detail: 'fixture check stopped' };
          },
          land: async () => { landAttempts++; throw new Error('cancelled car reached landing'); },
          now: fixture.now,
          ledger: event => { events.push(event); },
        }, fixture.policy, { root, ...hooks });
      }
      if (crossExpiry && cars.some(car => car.pr === 1)) {
        fixture.update(13, designation, expiry);
        await new Promise<void>(resolve => { finish = resolve; });
      }
      return { ...emptyTrainResult(), status: 'done' };
    },
    ledger: event => { events.push(event); },
    previousDrillTakeovers: () => recordedDrillTakeovers(priorTakeovers ?? ''),
    rememberDrillCase: card => { cases.push(card); },
    async wait() {
      if (crossExpiry === 'abort') await new Promise<void>(resolve => setImmediate(resolve));
      if (finish) {
        const contender = await serveOne('host-b', fixture);
        fixture.update(13, designation, expiry + 2000);
        const overdue = await serveOne('host-b', fixture);
        holderDuring = contender.started.length > 0 || overdue.started.length > 0;
        finish();
        finish = undefined;
      }
    },
    stop: () => !crossExpiry || events.some(event => event.event === 'train.dr-drill-released' || event.event === 'train.dr-drill-release-error'),
  }, fixture.policy);
  return { started, queued: lines.map(line => line.pr), events, holderDuring, cases, landAttempts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SERVE-FENCE-DR-DRILL',
  title: 'Only the designated train host departs during a DR drill',
  async run(ctx) {
    const fixture = drillFixture(ctx.universeRoot);
    const cloud = await serveOne('host-b', fixture);
    const old = await serveOne('host-a', fixture, 'finish');
    const expiredOld = fixture.decide('host-a');
    const expiredCloud = await serveOne('host-b', fixture);
    rmSync(join(ctx.universeRoot, 'designation-fixture.json.release'));
    fixture.update();
    const stopped = await serveOne('host-a', fixture, 'abort', join(ctx.universeRoot, 'stopped-train'));
    const afterStop = await serveOne('host-b', fixture);
    const abortAt = stopped.events.findIndex(row => row.event === 'train.dr-drill-drain-abort');
    const requeueAt = stopped.events.findIndex(row => row.event === 'train.serve-done');
    const releaseAt = stopped.events.findIndex(row => row.event === 'train.dr-drill-released');
    const evidence = { old, cloud, expiredOld, expiredCloud, stopped, afterStop };
    ctx.recorder.event('train.dr-drill.serve', evidence);
    return old.started.join() === '1' && old.queued.join() === '1,2' && old.holderDuring === false
      && old.events.some(row => row.event === 'train.serve-authorized' && row.run === true
        && row.reason === 'dr-drill-designated' && row.drill_run_id === 'drill-fixture')
      && cloud.started.length === 0 && cloud.queued.join() === '1'
      && cloud.events.some(row => row.event === 'train.serve-fenced' && row.run === false
        && row.reason === 'dr-drill-train-elsewhere' && row.drill_run_id === 'drill-fixture')
      && !expiredOld.run && expiredOld.reason === 'not-holder' && expiredCloud.started.join() === '1'
      && stopped.started.join() === '1' && stopped.queued.includes(1) && stopped.queued.includes(2)
      && stopped.holderDuring === false && stopped.landAttempts === 0
      && abortAt >= 0 && abortAt < requeueAt && requeueAt < releaseAt
      && afterStop.started.join() === '1' && afterStop.cases.length === 0
      ? { ok: true }
      : { ok: false, reason: 'dr-drill-exclusive-serve', diff: JSON.stringify(evidence) };
  },
}, {
  id: 'TRAIN-SERVE-FENCE-DR-DRILL-EDGES',
  title: 'Only a current designation can override the lease holder',
  async run(ctx) {
    const fixture = drillFixture(ctx.universeRoot);
    const during = fixture.decide('host-b');
    const cases = [
      [14, designation, initialTime],
      [13, null, initialTime],
    ] as const;
    rmSync(join(ctx.universeRoot, 'designation-fixture.json'));
    mkdirSync(join(ctx.universeRoot, 'designation-fixture.json'));
    const unreadable = fixture.decide('host-b');
    rmSync(join(ctx.universeRoot, 'designation-fixture.json'), { recursive: true });
    const fallback = cases.map(([generation, row, at]) => {
      fixture.update(generation, row, at);
      return { old: fixture.decide('host-a'), cloud: fixture.decide('host-b') };
    });
    fixture.update(13, designation, fixture.graceEnd);
    const draining = await serveOne('host-b', fixture);
    fixture.update(13, designation, fixture.takeoverAt);
    const heartbeatPath = join(ctx.universeRoot, 'designation-fixture.json.heartbeat');
    writeFileSync(heartbeatPath, JSON.stringify({
      drill_run_id: designation.drill_run_id, generation: designation.generation, pid: process.pid, at: fixture.now(),
    }));
    const heartbeatAlive = fixture.decide('host-b');
    fixture.update(13, designation, fixture.takeoverAt + 4000);
    const paused = await serveOne('host-b', fixture);
    fixture.setPeerReply('killed');
    const takeover = await serveOne('host-b', fixture);
    const restarted = await serveOne('host-b', fixture, false, undefined,
      takeover.events.map(row => JSON.stringify(row)).join('\n'));
    const evidence = { during, fallback, draining, heartbeatAlive, paused, takeover, restarted };
    ctx.recorder.event('train.dr-drill.edges', evidence);
    return !during.run && during.reason === 'dr-drill-train-elsewhere'
      && !unreadable.run && unreadable.reason === 'lease-unavailable'
      && fallback.every(({ old, cloud }) => !old.run && old.reason === 'not-holder' && cloud.run && cloud.reason === 'holder')
      && draining.started.length === 0 && draining.cases.length === 0
      && !heartbeatAlive.run && heartbeatAlive.reason === 'dr-drill-termination-pending'
      && paused.started.length === 0 && paused.cases.length === 0
      && restarted.started.join() === '1' && restarted.cases.length === 0
      && takeover.started.join() === '1' && takeover.cases.length === 1
      && takeover.events.filter(row => row.event === 'train.dr-drill-release-missing-takeover'
        && row.reason === 'dr-drill-takeover-confirmed-killed' && row.owner === 'TRAIN-MANAGER').length === 1
      ? { ok: true }
      : { ok: false, reason: 'dr-drill-fallback', diff: JSON.stringify(evidence) };
  },
}, {
  id: 'TRAIN-SERVE-FENCE-DR-DRILL-EVENT',
  title: 'The serve fence joins the synthetic lease and designation rows',
  async run(ctx) {
    const decision = drillFixture(ctx.universeRoot).decide('host-a');
    ctx.recorder.event('train.dr-drill.decision', { ...decision });
    return decision.run && decision.reason === 'dr-drill-designated' && decision.holder === 'host-b'
      && decision.generation === 13 && decision.drill_run_id === 'drill-fixture'
      ? { ok: true }
      : { ok: false, reason: 'dr-drill-decision', diff: JSON.stringify(decision) };
  },
}];
