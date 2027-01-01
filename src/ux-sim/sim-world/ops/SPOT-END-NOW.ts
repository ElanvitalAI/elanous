import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';
import { FINAL_HARVEST_WAIT_MS } from '../../../worker/spot-park.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { emptyFleet, listSpotEndOrders, loadFleet, loadSpotPolicy, nodeWatch, processSpotEndOrders, requestSpotEnd, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';

const NOW = new Date('2026-12-27T03:00:00.000Z');
const HOSTS = ['spot-busy', 'spot-young', 'spot-idle', 'spot-expensive-idle', 'spot-slow', 'spot-quick-1', 'spot-quick-2', 'spot-quick-3', 'spot-notice'] as const;

function worker(host: string, policy: ReturnType<typeof loadSpotPolicy>, state: SpotWorker['state'] = 'ready', launchedAt = NOW.toISOString(), hourlyUsd = host === 'spot-expensive-idle' ? 0.90 : 0.12): SpotWorker {
  const offer = policy.offers.find(o => o.market === 'spot')!;
  return { host, offerId: offer.id, provider: offer.provider, market: 'spot', region: offer.region, zone: offer.zone,
    type: offer.type, instanceId: `i-${host}`, publicIp: null, tailnetIp: null, hourlyUsd, state,
    launchedAt, stateAt: launchedAt, stage: 'test', readyAt: launchedAt };
}

async function command(root: string, args: string[]) {
  const result = await simCli(['res', 'spot', ...args, '--root', root, '--json'], { allowPaths: [['res', 'spot', 'end'], ['res', 'spot', 'orders']] });
  assert.equal(result.exitCode, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

function deps(root: string, policy: ReturnType<typeof loadSpotPolicy>, events: Record<string, unknown>[], terminated: string[], saved: string[]): SpotDeps {
  const dir = join(root, 'spot-workers'); mkdirSync(dir, { recursive: true });
  return { root, stateRoot: root, seatState: root, now: NOW, policy, watchStartedMs: 0,
    spot: (step: string, host: string) => { if (step === 'terminate') terminated.push(host); return { status: 0, stdout: '{}', stderr: '' }; },
    spotAsync: async (step: string, host: string) => {
      if (step === 'terminate') terminated.push(host);
      if (step === 'notice' && host === 'spot-notice') return { status: 0, stdout: JSON.stringify({ schema: 1, host, noticeAt: NOW.toISOString(), goneBy: new Date(+NOW + 60_000).toISOString(), reason: 'spot-preempt', source: 'scene-cloud' }), stderr: '' };
      return { status: 0, stdout: '{}', stderr: '' };
    },
    res: (_step: string, _host: string, _tag: string) => ({ status: 0, stdout: '{}', stderr: '' }), resAsync: async (_step: string, _host: string, _tag: string) => ({ status: 0, stdout: '{}', stderr: '' }),
    leases: () => [], ratesTsv: () => '', rosterSampleMin: () => 1, meter: (row: Record<string, unknown>) => events.push({ kind: 'meter', ...row }),
    incident: { raise: (input: any) => { events.push({ kind: 'incident', ...input }); return 'incident'; } },
    facts: { register: (host: string) => events.push({ kind: 'register', host }), retire: (host: string) => events.push({ kind: 'registry-retire', host }) },
    placedBatches: () => ({ 'spot-busy': 1 }), deskJobs: () => [], worldHosts: () => [...HOSTS],
    drainJobs: async (_stateRoot: string, host: string) => { events.push({ kind: 'park', host }); return true; },
    keepWork: undefined,
    readiness: { ssh: async (host: string, _script: string) => {
      if (host.startsWith('spot-quick')) { await Bun.sleep(5); }
      if (host === 'spot-slow') { events.push({ kind: 'slow-save-start' }); await Bun.sleep(120); events.push({ kind: 'slow-save-end' }); return { status: 255, stdout: '', stderr: 'save still running', startMs: 0, endMs: 0 }; }
      return { status: 0, stdout: 'asked\nsaved 0 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\ndownloads \n', stderr: '', startMs: 0, endMs: 0 };
    } },
    askOp: (key: string, detail: string) => events.push({ kind: key, detail }),
    removeTailnet: async (_host: string) => undefined,
    newHost: () => 'new-spot',
    ...(saved.length ? { hqSha: () => saved[0] ?? null } : {}),
  } as unknown as SpotDeps;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-END-NOW', title: 'A seat order ends a spot through the ledger and one-minute guardian watch',
  async run(ctx: SimWorldScenarioContext) {
    const root = mkdtempSync(join(tmpdir(), 'spot-end-now-scene-'));
    const events: Record<string, unknown>[] = [], terminated: string[] = [], saved: string[] = [];
    try {
      const policy = loadSpotPolicy();
      saveFleet({ root, now: NOW }, { ...emptyFleet(), workers: HOSTS.map((host, i) => worker(host, policy, 'ready', i === 2 ? new Date(+NOW - 2 * 3_600_000).toISOString() : NOW.toISOString())) });
      writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify({ at: NOW.toISOString(), placed: { 'spot-busy': 1 }, desk: {}, load: {} }));
      mkdirSync(join(root, 'spot-park'), { recursive: true });
      for (const host of HOSTS) writeFileSync(join(root, 'spot-park', host + '.json'), JSON.stringify({ signal: 'interrupt', at: NOW.toISOString(), reason: 'scene order' }));
      const earlier = loadFleet(root); // another round read the machines before the order
      const ordered = await command(root, ['end', '--down-to', '7', '--by', 'OP', '--reason', 'free surplus spots']);
      earlier.workers.find(w => w.host === 'spot-idle')!.why = 'a look that began before the order';
      saveFleet({ root, now: NOW }, earlier);
      assert.equal(loadFleet(root).workers.find(w => w.host === 'spot-idle')!.why, 'a look that began before the order');
      assert.deepEqual(listSpotEndOrders(root).map(o => o.host).sort(), ['spot-expensive-idle', 'spot-idle'], 'an order outlives a round that never saw it');
      const lanes = (parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/tick-spawn.yaml'), 'utf8')) as { stage_shares: Record<string, { graphs?: string[]; dedicated?: boolean }> }).stage_shares;
      assert.ok(Object.values(lanes).some(lane => lane?.dedicated === true && lane.graphs?.length === 1 && lane.graphs[0] === 'guardian-spot-end-orders'), 'the round that ends machines waits in no line');
      assert.deepEqual((ordered.hosts as string[]).sort(), ['spot-expensive-idle', 'spot-idle']);
      const repeated = await command(root, ['end', '--down-to', '7', '--by', 'OP', '--reason', 'free surplus spots']);
      assert.equal(repeated.changed, false);
      assert.deepEqual((repeated.hosts as string[]), []);
      const added = loadFleet(root); added.workers.push(worker('spot-new', policy, 'ready', NOW.toISOString(), 0.80)); saveFleet({ root, now: NOW }, added);
      const difference = await command(root, ['end', '--down-to', '7', '--by', 'OP', '--reason', 'free surplus spots']);
      assert.deepEqual(difference.hosts, ['spot-new']);

      const d = deps(root, policy, events, terminated, saved);
      const orderRound = await processSpotEndOrders(d);
      assert.equal(orderRound.outcome, 'ok');
      assert.deepEqual(terminated.sort(), ['spot-expensive-idle', 'spot-idle', 'spot-new']);
      const watch = await nodeWatch({ ...d, watchStartedMs: performance.now() });
      assert.notEqual(watch.outcome, 'error');
      assert.ok(events.some(e => e.kind === 'park' && e.host === 'spot-expensive-idle'));

      const plan = await command(root, ['end', '--down-to', '4', '--by', 'DIRECTOR', '--reason', 'trim surplus', '--plan']);
      assert.equal(plan.changed, false);
      assert.equal((plan.hosts as string[]).length, 3);

      const fixed = worker('fixed-machine', policy); fixed.fixed = true;
      const withFixed = loadFleet(root); withFixed.workers.push(fixed); saveFleet({ root, now: NOW }, withFixed);
      const refused = requestSpotEnd(root, policy, { hosts: ['fixed-machine'], by: 'CROWN', reason: 'must stay' }, NOW);
      assert.equal(refused.outcome, 'refused');

      for (const host of ['spot-slow', 'spot-quick-1', 'spot-quick-2', 'spot-quick-3', 'spot-notice']) {
        await command(root, ['end', host, '--by', 'CROWN', '--reason', 'deadline']);
      }
      d.policy.force.saveMin = 0.001;
      const beforeWatch = performance.now();
      const saving = processSpotEndOrders({ ...d, watchStartedMs: performance.now() });
      const noticeWatch = await nodeWatch({ ...d, watchStartedMs: performance.now() });
      assert.ok(performance.now() - beforeWatch < 1_000);
      assert.notEqual(noticeWatch.outcome, 'error');
      assert.ok(loadFleet(root).workers.find(w => w.host === 'spot-notice')?.notice);
      const savingRound = await saving;
      assert.equal(savingRound.outcome, 'ok');
      assert.ok(terminated.includes('spot-quick-1') && terminated.includes('spot-quick-2') && terminated.includes('spot-quick-3'));
      assert.ok(events.some(e => e.kind === 'slow-save-start'));
      const slow = loadFleet(root).workers.find(w => w.host === 'spot-slow')!;
      assert.equal(slow.endOrder?.state, 'held');
      // A process that died after marking saving is resumed on the next round.
      const resumed = loadFleet(root); const slowRow = resumed.workers.find(w => w.host === 'spot-slow')!;
      slowRow.endOrder = { ...slowRow.endOrder!, state: 'saving' }; saveFleet({ root, now: NOW }, resumed);
      // Ten hours on: a failed look at a disk is not repeated in every round.
      const resumedDeps = { ...d, now: new Date(Date.parse(slowRow.endOrder.at) + 600 * 60_000), readiness: { ...d.readiness!, ssh: async () => ({ status: 0, stdout: 'asked\nsaved 0 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\ndownloads \n', stderr: '', startMs: 0, endMs: 0 }) } };
      const resumedRound = await processSpotEndOrders(resumedDeps);
      assert.equal(resumedRound.outcome, 'ok', JSON.stringify(resumedRound));
      assert.equal(loadFleet(root).workers.find(w => w.host === 'spot-slow')?.endOrder?.state, 'ended');

      const forcedWorker = worker('spot-forced', policy); const forcedFleet = loadFleet(root); forcedFleet.workers.push(forcedWorker); saveFleet({ root, now: NOW }, forcedFleet);
      await command(root, ['end', 'spot-forced', '--by', 'CROWN', '--reason', 'deadline']);
      (d.readiness as any).ssh = async () => ({ status: 255, stdout: '', stderr: 'unsaved folder too large', startMs: 0, endMs: 0 });
      const waits: (number | undefined)[] = [];
      const stuck: SpotDeps = { ...d, drainJobs: async (_root, _host, _now, _conductor, waitMs) => { waits.push(waitMs); return false; }, policy: { ...d.policy, force: { ...d.policy.force, saveMin: 10 } } } as SpotDeps;
      const orderOf = (host: string) => loadFleet(root).workers.find(w => w.host === host)?.endOrder;
      const later = (min: number) => new Date(Date.parse(orderOf('spot-forced')!.at) + min * 60_000);
      // Without --now an unfinished handover holds the machine however long it takes.
      const waiting = await processSpotEndOrders({ ...stuck, now: later(600) });
      assert.equal(waiting.outcome, 'fail');
      assert.equal(orderOf('spot-forced')?.state, 'held');
      assert.ok(!terminated.includes('spot-forced'));
      const lateCancel = requestSpotEnd(root, policy, { cancel: 'spot-forced', by: 'CROWN', reason: 'cancel' });
      assert.equal(lateCancel.outcome, 'refused');
      // The held order is sharpened: the grace first, then the end with what stayed behind written down.
      await command(root, ['end', 'spot-forced', '--by', 'CROWN', '--reason', 'deadline', '--now']);
      const inGrace = await processSpotEndOrders({ ...stuck, now: later(1) });
      assert.equal(inGrace.outcome, 'fail');
      assert.ok(!terminated.includes('spot-forced'));
      const forcedRound = await processSpotEndOrders({ ...stuck, now: later(11) });
      assert.equal(forcedRound.outcome, 'ok', JSON.stringify(forcedRound));
      assert.equal(orderOf('spot-forced')?.state, 'ended');
      assert.ok(terminated.includes('spot-forced'));
      assert.ok((orderOf('spot-forced')?.leftBehind?.length ?? 0) >= 1);
      assert.deepEqual(waits, [undefined, undefined, FINAL_HARVEST_WAIT_MS]);   // the ask after which the machine goes waits longest for the ledger

      const kept = loadFleet(root); kept.workers.push(worker('spot-kept', policy)); saveFleet({ root, now: NOW }, kept);
      requestSpotEnd(root, policy, { hosts: ['spot-kept'], by: 'OP', reason: 'by mistake' }, NOW);
      assert.equal(requestSpotEnd(root, policy, { cancel: 'spot-kept', by: 'OP', reason: 'cancel' }, NOW).outcome, 'ok');
      await processSpotEndOrders({ ...stuck, now: later(12) });
      assert.ok(!terminated.includes('spot-kept'));
      assert.equal(loadFleet(root).workers.find(w => w.host === 'spot-kept')?.state, 'ready');

      const listed = await command(root, ['orders']);
      assert.ok(Array.isArray(listed.orders));
      assert.ok((listed.orders as Array<{ host: string }>).some(row => row.host === 'spot-forced'));
      ctx.recorder.event('spot-end-now', { ordered, repeated, difference, watch: watch.outcome, plan, resumed: resumedRound.outcome, forced: forcedRound.outcome, listed });
      return { ok: true };
    } catch (error) {
      const diff = error instanceof Error ? error.stack ?? error.message : String(error);
      ctx.recorder.event('spot-end-now-failed', { diff });
      return { ok: false, diff, reason: 'spot end order, ledger and watch behavior are not implemented' };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
