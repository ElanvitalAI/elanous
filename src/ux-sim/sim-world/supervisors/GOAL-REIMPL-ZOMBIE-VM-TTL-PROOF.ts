import { AssertionError } from 'node:assert';
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { appendOnboardLedger } from '../../../res-graphs/onboard-door.js';
import { emptyFleet, nodeFacts, nodeGuard, nodeDecide, nodeRetire, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export async function proveRetirement(universe: string) {
  for (const mode of ['unused', 'incident', 'recovered', 'placed', 'desk', 'lease', 'unread', 'race', 'refused', 'resampled', 'ended', 'ends-only', 'incident-ended', 'max-placed', 'max-desk']) {
    const root = mkdtempSync(join(universe, 'ttl-'));
    const w = spotWorld(root, { terminateRefused: mode === 'refused' });
    try {
      const d = w.deps();
      const offer = d.policy.offers.find(o => o.market === 'spot')!;
      const host = d.newHost!(offer);
      const at = w.now.toISOString();
      const ttl = d.policy.fleet.unusedTtlMin;
      w.cloud[host] = { state: 'running' };
      w.registry[host] = {};
      w.load[host] = 16; // housekeeping alone looks busy
      saveFleet(d, { ...emptyFleet(), workers: [{ host, offerId: offer.id, provider: offer.provider,
        region: offer.region, market: offer.market, zone: offer.zone, type: offer.type, instanceId: host,
        state: 'ready', launchedAt: at, stateAt: at, firstWorkAt: at, hourlyUsd: offer.maxHourlyUsd, publicIp: null, tailnetIp: null }] });
      const row = { host, at, requester: 'sim', reason: mode };
      const idle = ['unused', 'resampled', 'ended', 'ends-only'].includes(mode);
      const betweenSamples = ['ended', 'ends-only', 'incident-ended'].includes(mode);
      if (!idle) appendOnboardLedger(w.root, { ...row, outcome: 'incident' });
      if (mode === 'recovered') appendOnboardLedger(w.root, { ...row, outcome: 'registered' });
      const unread = mode.startsWith('max-') ? mode.slice(4) : undefined;
      const tick = async (atLimit = false) => {
        const deps = w.deps();
        if (mode === 'unused') deps.stageSlots = () => ({ stages: { impl: { queueDepth: 1, localRoom: 0 } } });
        deps.policy.phases.hq_on_cloud.minWorkers = 1;
        deps.worldHosts = () => idle ? [host] : [];
        let reads = 0;
        deps.placedBatches = () => mode === 'unread' ? null :
          mode === 'placed' || (mode === 'race' && ++reads > 1) ? { [host]: 1 } : {};
        deps.deskRunning = () => mode === 'desk' ? { [host]: 1 } : {};
        if (mode === 'lease') deps.leases = () => [{ host, id: host, state: 'requested', requestedAt: at,
          ttlMin: ttl, requester: 'sim', reason: mode, budgetUsd: null }];
        if (unread === 'placed') deps.placedBatches = () => { throw new Error(mode); };
        if (unread === 'desk') deps.deskRunning = () => { throw new Error(mode); };
        if ((mode === 'resampled' || betweenSamples) && atLimit) {
          await nodeFacts(deps);
          nodeGuard(deps);
          equal((await nodeDecide(deps)).outcome, 'retire');
          w.tick(1);
          const startedAt = w.now.toISOString();
          w.tick(1);
          const endsAt = w.now.toISOString();
          w.tick(1);
          deps.now = w.now;
          if (mode === 'resampled') {
            const fleet = w.fleet();
            fleet.workers[0]!.lastDeskObservationAt = w.now.toISOString();
            saveFleet(deps, fleet);
          } else deps.leases = () => [{ host, id: host, state: 'stopped', requestedAt: startedAt,
            ...(mode === 'ends-only' ? {} : { startedAt }), endsAt, ttlMin: 1, requester: 'sim', reason: mode, budgetUsd: null }];
          await nodeRetire(deps);
          if (betweenSamples) equal(w.fleet().workers[0]!.zeroWorkSince, endsAt, mode);
          else equal(w.fleet().workers[0]!.lastDeskObservationAt, w.now.toISOString(), mode);
          return [];
        }
        return w.walk('guardian-spot-workers', deps);
      };
      if (idle || ['incident', 'incident-ended', 'refused', 'race'].includes(mode)) {
        await tick();
        let left = ttl - 1;
        while (left > 0) {
          const step = Math.min(left, d.policy.launchWhen.maxFactAgeMin);
          w.tick(step);
          await tick();
          left -= step;
        }
      } else {
        w.tick((unread ? d.policy.fleet.maxLifeH * 60 : ttl) - 1);
        await tick();
      }
      const deletes = () => w.calls.filter(c => c === `terminate:${host}`).length;
      equal(deletes(), 0, `${mode} before TTL`);
      if (mode === 'unused') equal(w.fleet().workers[0]!.zeroWorkSince, at, 'blocked queue preserves the original idle window');
      w.tick(1);
      const path = await tick(true);
      const retired = mode === 'unused' || mode === 'incident';
      if (mode === 'unused') ok(w.events().some(e => e.kind === 'spot-forecast' && e.stage === 'impl' && e.forecast === 1 && e.servable === 0));
      equal(deletes(), Number(retired || mode === 'refused'), `${mode} at TTL, terminate calls = ${deletes()}`);
      equal(w.cloud[host]!.state, retired ? 'terminated' : 'running', mode);
      equal(w.fleet().workers[0]!.state, retired ? 'retired' : 'ready', mode);
      equal(host in w.registry, !retired, mode);
      if (retired) {
        deepStrictEqual(path, ['facts', 'guard', 'decide', 'retire', 'report', 'done']);
        deepStrictEqual(w.events().filter(e => e.kind === 'retire' && e.host === host).map(e => e.reason),
          [mode === 'unused' ? 'zero work' : 'failed onboarding']);
        ok(w.fleet().workers[0]!.endedAt);
      }
      if (mode === 'refused') ok(w.incidents.length && w.events().some(e => e.kind === 'retire-fail'));
      if (unread) ok(w.events().some(e => e.kind === 'guard-deny' && e.host === host && String(e.deny).includes(unread + ' unread')), mode);
      if (betweenSamples || ['race', 'resampled'].includes(mode)) ok(w.events().some(e => e.kind === 'guard-deny' && String(e.deny).includes('TTL')));
      if (betweenSamples) {
        const since = w.fleet().workers[0]!.zeroWorkSince;
        w.tick(1);
        await tick();
        equal(deletes(), 0, `${mode} next guard`);
        equal(w.fleet().workers[0]!.zeroWorkSince, since, mode);
      }
    } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REIMPL-ZOMBIE-VM-TTL-PROOF',
  title: 'Guardian retires failed and unused spots at the floor and preserves work in flight',
  async run(ctx) {
    try { await proveRetirement(ctx.universeRoot); return { ok: true }; }
    catch (error) {
      if (error instanceof AssertionError) return { ok: false, diff: error.message };
      throw error;
    }
  },
}];
