import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanityTick, notToRetire } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { createRun, loadRun, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';

const bad = 'spot-gcp-12281430-10547047';
const good = 'spot-gcp-unrelated';

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12281430-10547047-2612282206',
  title: 'A ready GCP spot refusal leaves other work moving',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'host-check'), ledger = resourceLedgerPath(root), start = new Date();
      recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: start.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true,
        declaredState: 'live' as const, meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } })), ledger);
      const matches = [bad, good].map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      mkdirSync(join(root, 'host-registry/reconcile'), { recursive: true });
      writeFileSync(join(root, 'host-registry/reconcile/last.json'), JSON.stringify({ at: start.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      let fleetState = 'ready';
      const calls: string[] = [], retired: string[] = [];
      const tick = (elapsed: number) => sanityTick({ root, ledger, now: new Date(+start + elapsed), apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        retire: async (host, provider, instance) => {
          calls.push(host);
          const reason = notToRetire([{ host, provider, instanceId: instance, market: 'spot', state: host === bad ? fleetState : 'drained' }], ['ready'], host, provider, instance);
          if (reason) throw Error(reason);
          retired.push(host);
        },
      });
      const begun = performance.now(), first = await tick(0);
      assert.ok(performance.now() - begun < 5000, 'affected check ends within its budget');
      assert.deepEqual(first.errors, ['spot-gcp-12281430-10547047: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-gcp-unrelated'], 'unrelated retirement proceeds without retiring the ready host');
      const held = await tick(299999);
      assert.deepEqual(held.errors, ['spot-gcp-12281430-10547047: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(calls, ['spot-gcp-12281430-10547047', 'spot-gcp-unrelated'], 'only the affected host is held');
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.errors, ['spot-gcp-12281430-10547047: Error: unknown: the fleet list still uses it (ready)']);
      fleetState = 'drained';
      const after = await tick(300000);
      assert.deepEqual(after.errors, [], 'retry succeeds automatically at the limit');
      assert.deepEqual(retired, ['spot-gcp-unrelated', 'spot-gcp-12281430-10547047']);
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8')).pending, []);
      // Replay the actual production child, including retireSpot's fleet read and fenced refusal.
      // All paths are inside the sim universe; a ready row prevents any cloud operation.
      const realRoot = join(ctx.universeRoot, 'real-worker'), realLedger = resourceLedgerPath(realRoot);
      recordWorldEvents([{ event: 'world-actor', at: start.toISOString(), by: 'SIM', actor: {
        id: 'host:' + bad, host: bad, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } }], realLedger);
      mkdirSync(join(realRoot, 'host-registry/reconcile'), { recursive: true });
      writeFileSync(join(realRoot, 'host-registry/reconcile/last.json'), JSON.stringify({ at: start.toISOString(), measured: ['gcp'], unavailable: [],
        matches: [{ host: bad, provider: 'gcp', id: bad + '-id', state: 'RUNNING' }],
        drift: [{ kind: 'retired-still-running', host: bad, provider: 'gcp' }] }));
      const fleetDir = join(realRoot, 'RES/graph-state/spot-workers');
      mkdirSync(fleetDir, { recursive: true });
      const fleetFile = join(fleetDir, 'fleet.json');
      writeFileSync(fleetFile, JSON.stringify({ workers: [{ host: bad, provider: 'gcp', market: 'spot', instanceId: bad + '-id', state: 'ready' }] }));
      const oldSeat = process.env.ELANOUS_SEAT_STATE;
      process.env.ELANOUS_SEAT_STATE = realRoot;
      try {
        const realTick = (elapsed: number) => sanityTick({ root: realRoot, ledger: realLedger, now: new Date(+start + elapsed), apply: true, budgetMs: 12000,
          io: { stateRoot: realRoot, policy: loadIncidentPolicy().policy! }, panes: () => [],
          federation: () => ({ hosts: [], seats: {}, path: join(realRoot, 'federation.yaml') }) });
        const began = performance.now(), refused = await realTick(0);
        assert.ok(performance.now() - began < 15000, 'real retirement worker terminates within the budget');
        assert.equal(refused.errors.length, 1);
        assert.match(refused.errors[0]!, /^spot-gcp-12281430-10547047: Error: Retirement worker failed \(1\):/);
        assert.match(refused.errors[0]!, /unknown: the fleet list still uses it \(ready\)/);
        assert.equal(JSON.parse(readFileSync(fleetFile, 'utf8')).workers[0].state, 'ready', 'the real worker must not retire an in-use host');
        const heldWorker = await realTick(299999);
        assert.deepEqual(heldWorker.errors, refused.errors, 'worker failure remains visible without manual intervention');
        const version = '0.4.30', releaseNow = new Date(+start + 299999);
        const clock = { rehearsalAt: new Date(+start - 3600000).toISOString(), cutAt: new Date(+start - 1800000).toISOString(), publishAt: new Date(+start + 3600000).toISOString() };
        const plan = { repo: realRoot, seatState: realRoot, instanceRoot: realRoot, railHqHost: null };
        const release = createRun(realRoot, { version, quick: true, clock, prepDir: join(realRoot, 'prep'), notesFile: join(realRoot, 'notes') }, releaseNow, plan);
        for (const step of Object.values(release.steps)) { step.status = 'done'; step.by = 'fixture-receipt'; }
        release.steps['dev-bump'] = { status: 'pending' };
        release.steps.publish = { status: 'pending' };
        saveRun(realRoot, release);
        const starts: string[] = [];
        const deps: ExecDeps = { stateRoot: realRoot, now: () => releaseNow, mode: () => 'live', planOptions: plan,
          probes: { now: () => releaseNow, readJson: () => null, readLines: () => [], mtimeMs: () => null, watch: async () => null,
            cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
            publishedVersions: async () => [], installedVersion: async () => null },
          detect: async () => null, alive: () => false, post: () => 'fixture-mail',
          start: (step, _cmd, log, rc) => { starts.push(step.id); writeFileSync(log, 'completed\n'); writeFileSync(rc, '0'); return 12345; } };
        await tickRelease(version, deps);
        await tickRelease(version, deps);
        assert.deepEqual(starts, ['dev-bump'], 'unrelated release step starts with the worker refusal held');
        assert.equal(loadRun(realRoot, version)!.steps['dev-bump']!.status, 'done', 'unrelated release step finishes without clearing the hold');
        assert.deepEqual(JSON.parse(readFileSync(join(realRoot, 'host-registry/sanity.json'), 'utf8')).errors, refused.errors);
        const retried = await realTick(300000);
        assert.match(retried.errors[0]!, /Retirement worker failed \(1\):/);
        assert.match(retried.errors[0]!, /unknown: the fleet list still uses it \(ready\)/);
        const retryJournal = JSON.parse(readFileSync(join(realRoot, 'host-registry/sanity-retirements.json'), 'utf8'));
        assert.equal(retryJournal.pending[0].retryAt, +start + 600000, 'real worker retried automatically and renewed only its own hold');
        assert.equal(JSON.parse(readFileSync(fleetFile, 'utf8')).workers[0].state, 'ready');
        ctx.recorder.event('real-worker.release-replay', { errors: refused.errors, releaseStep: 'dev-bump', retryMs: 300000 });
      } finally {
        if (oldSeat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = oldSeat;
      }
      ctx.recorder.event('host-check.replay', { firstErrors: first.errors, calls, retired });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];

const refusal = 'spot-gcp-12281430-10547047: Error: unknown: the fleet list still uses it (ready)';

const prScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12281430-10547047-2612282206',
  title: 'Ready fleet refusal does not hold unrelated host checks',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'host-check'), ledger = resourceLedgerPath(root), start = new Date();
      recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: start.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true,
        declaredState: 'live' as const, meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } })), ledger);
      const matches = [bad, good].map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      mkdirSync(join(root, 'host-registry/reconcile'), { recursive: true });
      writeFileSync(join(root, 'host-registry/reconcile/last.json'), JSON.stringify({
        at: start.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })),
      }));
      let fleetState = 'ready';
      const calls: string[] = [];
      const tick = (elapsed: number) => sanityTick({
        root, ledger, now: new Date(+start + elapsed), apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        retire: async (host, provider, instance) => {
          calls.push(host);
          if (host === bad) {
            const reason = notToRetire([{ host, provider, instanceId: instance, market: 'spot', state: fleetState }], ['ready'], host, provider, instance);
            if (reason) throw Error(reason);
          }
        },
      });
      const started = performance.now();
      const first = await tick(0);
      assert.ok(performance.now() - started < 5000, 'affected host check ends within the bounded time');
      assert.deepEqual(first.errors, [refusal], 'the ready refusal remains visible');
      assert.deepEqual(calls, ['spot-gcp-12281430-10547047', 'spot-gcp-unrelated'], 'unrelated work continues after the refusal');
      const held = await tick(299999);
      assert.deepEqual(held.errors, [refusal], 'the refusal remains visible while its retry is held');
      assert.deepEqual(calls, ['spot-gcp-12281430-10547047', 'spot-gcp-unrelated'], 'the held host is not retried before its limit');
      const persisted = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(persisted.errors, [refusal], 'the report keeps the refusal reason');
      fleetState = 'drained';
      const afterLimit = await tick(300000);
      assert.deepEqual(afterLimit.errors, [], 'the affected check retries automatically after the limit');
      assert.deepEqual(calls, ['spot-gcp-12281430-10547047', 'spot-gcp-unrelated', 'spot-gcp-12281430-10547047'], 'the ready host was not retired');
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8')).pending, [], 'no manual release is required');
      ctx.recorder.event('host-check.replay', { refusal, calls, retryMs: 300000 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];


// Keep the independent replays isolated so neither journal masks the other.
const combined: SimWorldScenario['run'] = async ctx => {
  const first = await prScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'pr') });
  if (!first.ok) return first;
  return mainScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'main') });
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12281430-10547047-2612282206', title: 'Ready host refusal stays isolated', run: combined },
  { id: 'GOAL-LAND-REPAIR-61696-PROOF', title: 'Both host refusal replays work together', run: combined },
];
