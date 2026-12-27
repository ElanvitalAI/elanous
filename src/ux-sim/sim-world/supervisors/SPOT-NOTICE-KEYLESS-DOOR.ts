// Real desk store and pass, real actuator step, fake cloud CLI: HQ learns of a reclaim by asking, with no key and no route from the spot.
// Contract C1 (board, 12-23): without giving a check-only spot a key or a route to HQ, the desk learns from the cloud that a busy spot is
// being taken back; its job goes back in line as a new attempt, and an answer about a spot nobody asked for changes nothing.
// DIRECTOR decided on 12-23 that this C1 (HQ asks the cloud) is the valid one; the earlier wording (the spot sends a signal) is withdrawn.
// The last part runs the live path with a spot from the drill offer, so an offer outside `offers` is asked about and its job goes back in line.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { dispatchOnce, finish, type DispatchReport } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { askLeavingSpots, type LeavingIo } from '../../../res-graphs/spot-leaving-ask.js';
import { DEFAULT_SPOT_ACTUATOR, loadSpotPolicy, writeGoingAway } from '../../../res-graphs/spot-workers.js';
import { spotDrain } from '../../../worker/spot-park.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-NOTICE-KEYLESS-DOOR',
  title: 'The desk asks the cloud once about its spots, puts the work of a leaving one back in line and places nothing on one that is gone',
  async run(ctx) {
    const policy = loadSpotPolicy();
    assert.ok(policy.watch.leavingAskS > 0);
    const at = '2026-12-22T13:03:34Z', now = Date.parse(at) + 20_000;
    const world = (name: string, cloud: string) => {
      const root = join(ctx.universeRoot, name), bin = join(root, 'bin'), log = join(root, 'aws.log');
      mkdirSync(bin, { recursive: true }); mkdirSync(join(root, 'spot-workers'));
      writeFileSync(join(bin, 'aws'), `#!/bin/bash\necho "$*" >> '${log}'\n${cloud}\n`, { mode: 0o755 });
      const spot = (n: number, offerId: string, provider = 'aws') => ({ host: `spot-sim-${n}`, instanceId: `i-0${n}`, provider, offerId, market: 'spot', state: 'ready' });
      writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers: [spot(1, 'a'), spot(2, 'a'), spot(3, 'a'), spot(4, 'g', 'gcp')] }));
      const store = liveDeskStore(root);
      const run = (n: number) => store.write({ schema: 1, key: `work-${n}`, kind: 'pregate-light', by: 'sim', params: {}, attempt: 1, host: `spot-sim-${n}`,
        status: 'running', remoteRun: { id: `remote-${n}` } as never, queuedAt: at, updatedAt: at, submittedAt: at });
      const io = (askS = policy.watch.leavingAskS): LeavingIo => ({ root, askS, goingAwayDir: join(root, 'going-away'), writeGoingAway,
        offer: id => ({ provider: id === 'g' ? 'gcp' : 'aws', region: 'sim-region' }),
        ask: (arg, timeout) => spawnSync('bash', [DEFAULT_SPOT_ACTUATOR, 'leaving', '-', JSON.stringify(arg)],
          { encoding: 'utf8', timeout, env: { ...process.env, ELANOUS_CLOUD_CLI_DIR: bin } }) });
      const pass = (askS?: number) => {
        const asked = askLeavingSpots(root, now, store.open(), io(askS));
        dispatchOnce(store, loadJobKinds(), { nowMs: now, runnerHost: 'hq', spotSignal: h => spotDrain(root, h)?.signal,
          room: () => [], alive: () => false, kill: () => {}, launch: () => null });
        return asked;
      };
      return { root, store, run, pass, io, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) };
    };
    const rows = (...r: [string, string][]) => `echo '${JSON.stringify(r.map(([instanceId, code]) => ({ instanceId, code, at: at.replace('Z', '+00:00') })))}'`;

    // Two busy spots, one idle: one call names the two, and an answer about a machine nobody asked for changes nothing.
    const w = world('leaving', rows(['i-01', 'marked-for-termination'], ['i-02', 'fulfilled'], ['i-03', 'marked-for-termination']));
    assert.equal(w.pass(), null);
    assert.deepEqual(w.calls(), []); // no spot has work: nothing is asked
    w.run(1); w.run(2);
    assert.deepEqual(w.pass(), { asked: 2, leaving: [{ host: 'spot-sim-1', code: 'marked-for-termination', noticeAt: at }], notAsked: {} });
    assert.equal(w.calls().length, 1);
    assert.match(w.calls()[0]!, /Values=i-01,i-02 /);
    const back = w.store.read('work-1')!;
    assert.deepEqual([back.status, back.attempt, back.host, back.params.avoid_hosts], ['queued', 2, undefined, 'spot-sim-1']);
    assert.equal(JSON.parse(readFileSync(join(w.root, 'going-away', 'spot-sim-1.json'), 'utf8')).goneBy, '2026-12-22T13:05:34Z');
    assert.equal(spotDrain(w.root, 'spot-sim-3'), null);
    assert.equal(w.store.read('work-2')?.status, 'running');
    // Even if that machine was alive after all, its old run answers for attempt 1 and is not counted.
    finish(w.store, 'work-1', 1, { rc: 0 }, now);
    assert.deepEqual([w.store.read('work-1')?.status, w.store.read('work-1')?.attempt], ['queued', 2]);
    w.pass();
    assert.match(w.calls()[1]!, /Values=i-02,i-03 /); // work waits, so the idle one is asked about too; a spot already told to leave is not asked about again
    assert.equal(w.store.read('work-1')?.attempt, 2);

    // ASK-BEFORE-PLACING: an idle spot that has already ended gets no new job, and the job goes to a spot that is alive.
    const idle = world('idle', rows(['i-01', 'instance-terminated-no-capacity'], ['i-02', 'fulfilled'], ['i-03', 'fulfilled']));
    idle.store.write({ schema: 1, key: 'new-work', kind: 'pregate-light', by: 'sim', params: {}, attempt: 1, status: 'queued', queuedAt: at, updatedAt: at, submittedAt: at });
    const placed: string[] = [];
    const seen = askLeavingSpots(idle.root, now, idle.store.open(), idle.io());
    assert.deepEqual([seen?.asked, seen?.leaving.map(l => l.host)], [3, ['spot-sim-1']]);
    dispatchOnce(idle.store, loadJobKinds(), { nowMs: now, runnerHost: 'hq', spotSignal: h => spotDrain(idle.root, h)?.signal,
      room: () => ['spot-sim-1', 'spot-sim-2'].map(host => ({ host, free: host === 'spot-sim-1' ? 9 : 1 })), alive: () => false, kill: () => {},
      launch: job => { placed.push(job.host!); return 1; } });
    assert.deepEqual(placed, ['spot-sim-2']);

    // A slow, failing or unreadable cloud never holds the desk and never moves work.
    for (const [name, cloud] of [['slow', 'exec sleep 30'], ['failed', 'exit 255'], ['garbled', 'echo "[{}]"']] as const) {
      const bad = world(name, cloud); bad.run(1);
      const started = performance.now();
      const answer = bad.pass(1);
      assert.ok(performance.now() - started < 10_000);
      assert.deepEqual([answer?.asked, answer?.leaving, Object.values(answer!.notAsked)], [0, [], ['the call failed or was slow; the next pass asks again']]);
      assert.equal(bad.store.read('work-1')?.status, 'running');
    }

    // A cloud HQ cannot ask yet is named as such, not read as «all is well».
    const other = world('other-cloud', rows()); other.run(4);
    assert.deepEqual(other.pass(), { asked: 0, leaving: [], notAsked: { 'gcp/sim-region': 'this cloud cannot be asked yet' } });
    assert.equal(other.store.read('work-4')?.status, 'running');

    // The desk pass HQ runs, whole: its own ledger, policy, actuator and report file. Only the cloud CLI and ssh are fake.
    const live = world('live', rows(['i-05', 'marked-for-termination'])), seats = join(live.root, 'seats'), fleet = join(resRoot(seats), 'spot-workers', 'fleet.json');
    writeFileSync(join(live.root, 'bin', 'ssh'), '#!/bin/sh\nexit 255\n', { mode: 0o755 });
    mkdirSync(join(fleet, '..'), { recursive: true });
    const env: Record<string, string> = { ELANOUS_STATE_DIR: live.root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: seats, ELANOUS_PHASE_OFF: '1',
      RESOURCE_FACTS_LEDGER: join(live.root, 'facts.db'), ELANOUS_CLOUD_CLI_DIR: join(live.root, 'bin'), PATH: `${join(live.root, 'bin')}${delimiter}${process.env.PATH ?? ''}` };
    const before = Object.keys(env).map(k => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      live.run(5);
      const told = () => { liveDispatch(live.root, now); return (JSON.parse(readFileSync(join(live.root, 'gate-desk', 'last-dispatch.json'), 'utf8')) as DispatchReport).leavingAsk; };
      writeFileSync(fleet, '{');
      assert.match(told()!.notAsked.all!, /JSON/); // work runs and the ledger cannot be read: the report says so
      assert.equal(live.store.read('work-5')?.attempt, 1);
      writeFileSync(fleet, JSON.stringify({ workers: [{ host: 'spot-sim-5', instanceId: 'i-05', provider: 'aws', offerId: policy.drillOffer.id, market: 'spot', state: 'ready' }] }));
      assert.deepEqual(told(), { asked: 1, leaving: [{ host: 'spot-sim-5', code: 'marked-for-termination', noticeAt: at }], notAsked: {} });
      const moved = live.store.read('work-5')!;
      assert.deepEqual([moved.status, moved.attempt, moved.params.avoid_hosts], ['queued', 2, 'spot-sim-5']);
    } finally { for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    ctx.recorder.event('spot.leaving', { job: back });
    return { ok: true };
  },
}];
