import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerHome } from '../../../judge-butler/memory.js';
import { closeFailure, failures } from '../../../kit/failure-inbox/index.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LINE = 'REVIEW fleet unavailable for review';
const DEVICE_LINE = 'REVIEW fleet unavailable for device-BROWSER';

function writeTick(root: string, atMs: number, deviceTopics: readonly string[], level: 'live' | 'dry' = 'live') {
  mkdirSync(butlerHome(root), { recursive: true });
  const at = new Date(atMs).toISOString();
  const since = new Date(atMs - 30 * 60_000).toISOString();
  writeFileSync(join(butlerHome(root), 'last-tick.json'), JSON.stringify({
    at,
    level,
    queue: deviceTopics.map(cell => ({ cell, since, lane: 'butler' })),
    deviceTopics,
    fleetGoals: [],
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-40DF513603014A32EEE9-2089-PROOF',
  title: 'Device waits do not create shortages; review shortages reopen only after closure',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fu-recovery-40df');
    const t0 = Date.parse('2026-12-23T04:00:00Z');
    const topics = ['BROWSER-A', 'BROWSER-B'];

    // Non-live judge tick must not open a device-BROWSER failure.
    writeTick(root, t0, topics, 'dry');
    const dry = reviewFleet(root, t0, null, 0, () => ({ review: [], judge: [] }));
    if (dry) await dry.act();
    if (failures(root).some(f => f.line === DEVICE_LINE || f.line === LINE)) {
      return simWorldFailure('dry-tick-opened', 'Non-live tick opened device-BROWSER shortage');
    }

    // Device evidence without a fleet goal must not create an incident.
    writeTick(root, t0 + 30_000, topics, 'live');
    const waiting = reviewFleet(root, t0 + 30_000, null, 0, () => ({ review: [], judge: [] }));
    if (!waiting) return simWorldFailure('no-wait-act', 'Live device wait did not invoke reviewFleet');
    await waiting.act();
    if (failures(root).some(f => f.line === DEVICE_LINE || f.line === LINE)) {
      return simWorldFailure('wait-opened', 'Device wait alone opened a fleet incident');
    }

    // A long review wait without review capacity opens one incident.
    writeTick(root, t0 + 60_000, topics, 'live');
    const first = reviewFleet(root, t0 + 60_000, [{ since: new Date(t0 - 120 * 60_000).toISOString() }], 0, () => ({ review: [], judge: [] }));
    if (!first) return simWorldFailure('no-first-act', 'Live judge sign did not invoke reviewFleet');
    await first.act();
    const opened = failures(root).filter(f => f.line === LINE);
    if (opened.length !== 1 || opened[0]!.count !== 1 || opened[0]!.ref !== 'review') {
      return simWorldFailure(JSON.stringify(opened), 'Expected one open review incident with count=1');
    }

    // Second live tick with the same open incident must not recount it.
    writeTick(root, t0 + 120_000, topics, 'live');
    const second = reviewFleet(root, t0 + 120_000, [{ since: new Date(t0 - 120 * 60_000).toISOString() }], 0, () => ({ review: [], judge: [] }));
    if (!second) return simWorldFailure('no-second-act', 'Second live tick did not invoke reviewFleet');
    await second.act();
    const again = failures(root).filter(f => f.line === LINE);
    if (again.length !== 1 || again[0]!.count !== 1) {
      return simWorldFailure(JSON.stringify(again), 'Open review incident was recounted on next tick');
    }

    // Once closed, a new live tick with a review wait opens a fresh incident.
    const receipt = join(root, 'device-browser-run.json');
    writeFileSync(receipt, JSON.stringify({
      graphId: opened[0]!.ref, runId: 'simulated-device-browser-run', status: 'done', dryRun: false,
      startedAt: new Date(t0 + 150_000).toISOString(), finishedAt: new Date(t0 + 170_000).toISOString(),
    }));
    await closeFailure(opened[0]!.id, `test green ${receipt}`, root, t0 + 180_000);
    writeTick(root, t0 + 240_000, topics, 'live');
    const third = reviewFleet(root, t0 + 240_000, [{ since: new Date(t0 - 120 * 60_000).toISOString() }], 0, () => ({ review: [], judge: [] }));
    if (!third) return simWorldFailure('no-third-act', 'Third live tick did not invoke reviewFleet');
    await third.act();
    const all = failures(root).filter(f => f.line === LINE);
    const openAfter = all.filter(f => f.closed === undefined);
    if (all.length !== 2 || openAfter.length !== 1 || openAfter[0]!.count !== 1) {
      return simWorldFailure(JSON.stringify({ all, openAfter }), 'Closed review incident did not reopen cleanly');
    }

    if (failures(root).some(f => f.line === DEVICE_LINE)) {
      return simWorldFailure('device-opened', 'Device evidence created a device fleet incident');
    }
    ctx.recorder.event('fu-recovery-40df-device-browser', {
      firstCount: opened[0]!.count,
      secondCount: again[0]!.count,
      totalAfterReopen: all.length,
    });
    return { ok: true };
  },
}];
