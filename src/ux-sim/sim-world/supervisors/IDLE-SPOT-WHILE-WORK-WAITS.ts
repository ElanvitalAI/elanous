import { AssertionError } from 'node:assert';
import { join } from 'node:path';
import { emptyFleet, failureHolds, loadFleet, saveFleet, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as proof } from './GOAL-SPOT-FIRST-WORK-PROOF.js';
import { simWorldScenarios as lifecycleProof } from './SPOT-BACKOFF-THROUGH-THE-LIFECYCLE.js';

// Events enter through the shipped guardian graph. Only cloud, clock and external facts are simulated.
async function observe(root: string, quiet: boolean, arrives = false) {
  let queueDepth = 3;
  const w = spotWorld(root, { stageSlots: () => ({ stages: { test: { queueDepth, localRoom: 0 } } }) as StageSlots });
  try {
    const base = w.deps(), offer = base.policy.offers.find(o => o.market === 'spot')!;
    const host = base.newHost!(offer), at = w.now.toISOString();
    w.cloud[host] = { state: 'running' }; w.registry[host] = {}; w.load[host] = 4;
    saveFleet(base, { ...emptyFleet(), workers: [{ host, stage: 'test', offerId: offer.id, provider: offer.provider,
      region: offer.region, market: offer.market, zone: offer.zone, type: offer.type, instanceId: host, state: 'ready',
      launchedAt: at, stateAt: at, roles: ['gate', 'test'], hourlyUsd: offer.maxHourlyUsd, publicIp: null, tailnetIp: null }] });
    const launches: Array<[number, number, string, string[]]> = [], repairs: unknown[] = [];
    let row: unknown = null, holds: unknown = null, afterHold: unknown = null;
    for (let minute = 0; minute <= 75; minute += 5, w.tick(5)) {
      if (quiet && minute >= 30 && (!arrives || minute < 35)) {
        queueDepth = 0;
        // Keep an independent, sustained autoscale signal fresh: the measured local
        // queue must still prevent a launch once the 20-minute hold has expired.
        w.setPressure(true);
      }
      if (arrives && minute === 35) queueDepth = 3;
      const d = w.deps();
      d.worldHosts = () => Object.keys(w.cloud);
      d.placedBatches = () => ({}); d.deskRunning = () => ({});
      d.incident = { raise: (i) => { if (i.detail.startsWith(`${host} was ready`)) repairs.push({ key: i.key, owner: i.owner, coordinator: i.coordinator, severity: i.severity, by: i.by, detail: i.detail }); return 'raised'; } };
      const before = w.calls.length;
      const path = await w.walk('guardian-spot-workers', d);
      for (const call of w.calls.slice(before).filter(c => c.startsWith('launch:'))) launches.push([minute, queueDepth, call, path]);
      if (minute === 20) row = w.registry[host] ?? null;
      if (minute === 30) holds = [...failureHolds(loadFleet(base.root), base.policy, w.now)];
      if (quiet && minute === 55) afterHold = [minute, queueDepth, [...failureHolds(loadFleet(base.root), base.policy, w.now)], path];
    }
    return { launches, repairs, row, holds, afterHold };
  } finally { w.restoreEnv(); }
}

const launchPath = ['facts', 'guard', 'decide', 'launch', 'report', 'done', 'prepare', 'done'];
const continuing = [
  [35, 3, 'launch:spot-aws-sim-2:aws-spot-r8g-2xl-c', launchPath],
  [70, 3, 'launch:spot-aws-sim-3:aws-spot-r8g-2xl-c', launchPath],
];
const registryRow = { roles: ['gate', 'test'], paid: true, paidApproved: true, preemptible: true, spotProfile: { tailnetIp: null },
  tags: ['capability:userns', 'billing:spot', 'cloud:aws'], priority: 40,
  note: 'guardian-spot spot aws-spot-r8g-2xl-c spot-aws-sim-1 · $0.35/h · disposable (going-away facts)' };
const repair = [{ key: 'spot-idle-while-work-waits:work waits', owner: 'GUARDIAN', coordinator: 'OP', severity: 'P2', by: 'guardian-spot-workers',
  detail: 'spot-aws-sim-1 was ready for 20 min without work while 3 jobs could run and 0 waited at the desk. Cause: work waits (demand 3 · desk 0) but none was placed here · roles gate,test. row published again. Repair the placement; launches go on.' }];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...proof[0]!, id: 'IDLE-SPOT-WHILE-WORK-WAITS',
  async run(ctx) {
    const results = {
      cWait: await observe(join(ctx.universeRoot, 'c-wait'), false),
      cQuiet: await observe(join(ctx.universeRoot, 'c-quiet'), true),
      cArrives: await observe(join(ctx.universeRoot, 'c-arrives'), true, true),
      eWait: await observe(join(ctx.universeRoot, 'e-wait'), false),
      uWait: await observe(join(ctx.universeRoot, 'u-wait'), false),
      uQuiet: await observe(join(ctx.universeRoot, 'u-quiet'), true),
      uArrives: await observe(join(ctx.universeRoot, 'u-arrives'), true, true),
    };
    const cases = [
      { part: 'C1.1', event: results.cWait.launches, expect: continuing },
      { part: 'C1.2', event: [results.cQuiet.launches, results.cQuiet.holds, results.cQuiet.afterHold], expect: [[], [['*', 'failed launch backoff (20분) · no first work']], [55, 0, [], ['facts', 'guard', 'report', 'done']]] },
      { part: 'C1.3', event: results.cArrives.launches.filter(([minute]) => minute === 35).length, expect: 1 },
      { part: 'E1.1', event: results.eWait.launches, expect: continuing },
      { part: 'E1.2', event: results.eWait.row, expect: registryRow },
      { part: 'E1.3', event: results.eWait.repairs, expect: repair },
      { part: 'U1.1', event: results.uWait.launches, expect: continuing },
      { part: 'U1.2', event: [results.uQuiet.launches, results.uQuiet.holds, results.uQuiet.afterHold], expect: [[], [['*', 'failed launch backoff (20분) · no first work']], [55, 0, [], ['facts', 'guard', 'report', 'done']]] },
      { part: 'U1.3', event: results.uArrives.launches.filter(([minute]) => minute === 35).length, expect: 1 },
    ];
    const failures: string[] = [];
    for (const c of cases) {
      if (JSON.stringify(c.event) !== JSON.stringify(c.expect)) {
        if (c.part.endsWith('.3') && c.part !== 'E1.3') { failures.push(`${c.part} starts when work arrives: expected ${c.expect} starts, observed ${c.event} starts`); continue; }
        const what = c.part === 'E1.2' ? 'the spot registry row was not republished' : c.part === 'E1.3' ? 'the repair requests differed' : c.part.endsWith('.2') ? 'launch rest differed after the queue emptied' : 'repeated spot launches differed while work waited';
        const counts = c.part === 'E1.3' ? ` expected ${(c.expect as unknown[]).length} requests, observed ${(c.event as unknown[]).length} requests;` : '';
        failures.push(`${c.part} ${what}:${counts} expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(c.event)}`);
      }
    }
    if (failures.length) {
      // The kernel keeps the first LF-delimited summary line. Unicode line
      // separators preserve each part's own line in that summary as well.
      throw new AssertionError({ message: failures.join('\u2028') });
    }
    // Also exercise the real machine trigger and lifecycle, including return,
    // global backoff immediately before expiry, and expiry itself.
    const lifecycle = await lifecycleProof[0]!.run(ctx);
    if (!lifecycle.ok) return lifecycle;
    return proof[0]!.run(ctx);
  },
}];
