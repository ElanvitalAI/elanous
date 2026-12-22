// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) N/A.
import { join } from 'node:path';
import { emptyFleet, failureHolds, loadFleet, saveFleet, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

/** One ready spot while work it never gets keeps waiting. Returns what the guardian did, minute by minute. */
export async function firstWork(root: string, mode: 'never' | 'worked' | 'unread' | 'held') {
  const w = spotWorld(root, { stageSlots: () => ({ stages: { test: { queueDepth: 3, localRoom: 0 } } }) as StageSlots });
  try {
    const base = w.deps(), first = base.policy.fleet.firstWork!;
    const offer = base.policy.offers.find(o => o.market === 'spot')!, host = base.newHost!(offer), at = w.now.toISOString();
    w.cloud[host] = { state: 'running' }; w.registry[host] = {}; w.load[host] = 4; // housekeeping looks busy
    saveFleet(base, { ...emptyFleet(), workers: [{ host, stage: 'test', offerId: offer.id, provider: offer.provider, region: offer.region, market: offer.market, zone: offer.zone, type: offer.type,
      instanceId: host, state: 'ready', launchedAt: at, stateAt: at, roles: ['gate', 'test'], ...(mode === 'held' ? { handHeld: 'relay:no-token' } : {}), hourlyUsd: offer.maxHourlyUsd, publicIp: null, tailnetIp: null }] });
    const events = () => { try { return w.events(); } catch { return []; } }; // no event yet = no file
    let retiredAt: number | null = null, minute = 0;
    const step = 5;
    for (; minute <= first.ttlMin + step; minute += step, w.tick(step)) {
      const d = w.deps();
      d.worldHosts = () => [host];
      d.placedBatches = () => mode === 'unread' ? null : {};
      d.deskRunning = () => mode === 'worked' && minute === step ? { [host]: 1 } : {};
      await w.walk('guardian-spot-workers', d);
      if (events().some(e => e.kind === 'retire' && e.host === host)) { retiredAt = minute; break; }
    }
    const late = events().filter(e => e.kind === 'first-work-late');
    const holds = [...failureHolds(loadFleet(base.root), base.policy, w.now)];
    const launchesAtRetire = w.calls.filter(c => c.startsWith('launch:')).length;
    w.tick(step);
    const d = w.deps(); d.placedBatches = () => ({}); d.deskRunning = () => ({});
    await w.walk('guardian-spot-workers', d);
    return { retiredAt, holds, late: late.map(e => [e.waitedMin, String(e.why)]), relaunched: w.calls.filter(c => c.startsWith('launch:')).length > launchesAtRetire, first };
  } finally { w.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-FIRST-WORK-PROOF',
  title: 'A spot that gets no first work names why, then is returned even while demand waits',
  async run(ctx) {
    const got = { never: await firstWork(join(ctx.universeRoot, 'never'), 'never'), held: await firstWork(join(ctx.universeRoot, 'held'), 'held'),
      worked: await firstWork(join(ctx.universeRoot, 'worked'), 'worked'), unread: await firstWork(join(ctx.universeRoot, 'unread'), 'unread') };
    ctx.recorder.event('spot-first-work', got);
    const { warnMin, ttlMin } = got.never.first;
    const bad = [
      got.never.retiredAt !== ttlMin && 'a spot without work was not returned at the limit',
      (got.never.late.length !== 1 || got.never.late[0]![0] !== warnMin || !String(got.never.late[0]![1]).startsWith('work waits')) && 'the reason was not named once at the warning',
      got.never.relaunched && 'another spot was bought right after',
      !String(got.held.late[0]?.[1]).includes('relay:no-token') && 'a held hand role was not named',
      (got.worked.retiredAt !== null || got.worked.late.length > 0) && 'a spot that had worked was treated as new',
      (got.unread.retiredAt !== null || got.unread.late.length > 0) && 'an unread ledger returned a spot',
    ].filter(Boolean);
    return bad.length ? { ok: false, reason: String(bad[0]), diff: JSON.stringify({ bad, got }) } : { ok: true };
  },
}];
