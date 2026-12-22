import { equal } from 'node:assert/strict';
import {
  admitChildHarness, fedDensityKpi, loadDensityPolicy, type GuardianHostView,
} from '../../../child-harness/density-governor.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic events enter admitChildHarness — the live density door. No shadow mode.
// E2–E7 proc-lifecycle (setsid, double-fork, sync-busy, reaper, windows, inherited-fd) are n/a:
// this governor admits from a measured view and starts no process.
const NA = ['setsid', 'double-fork', 'sync-busy', 'reaper', 'windows', 'inherited-fd'] as const;

function host16(policyRss: number): GuardianHostView {
  return {
    hostId: 'sim-host',
    totalRamMb: 16 * 1024,
    freeRamMb: 16 * 1024,
    cpus: 8,
    load1: 0,
    childSamples: [
      { rssMb: policyRss, cpu: 1 },
      { rssMb: policyRss, cpu: 1 },
    ],
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-DENSITY-GOVERNOR-PROOF',
  title: 'A 16GB host admits N measured child-harness capsules and the next one waits',
  async run(ctx) {
    const policy = loadDensityPolicy();
    equal(policy.procLifecycleNa.join(','), NA.join(','), 'proc-lifecycle n/a stated');
    const rss = 2400;
    const view = host16(rss);
    const usable = Math.min(view.totalRamMb - policy.osReserveMb, view.freeRamMb);
    const n = Math.floor(usable / rss);
    const asks = Array.from({ length: n + 1 }, (_, i) => ({ id: `ch-${i}` }));
    const repairOn = true;
    const on = admitChildHarness(view, asks, policy, repairOn);
    if (!on.measured || on.admitted !== n || on.waiting !== 1 || on.reason !== 'backpressure') {
      return { ok: false, reason: 'admit-cap', diff: JSON.stringify({ n, on, usable }) };
    }
    if (on.waitingIndexes[0] !== n) {
      return { ok: false, reason: 'n-plus-one', diff: JSON.stringify(on.waitingIndexes) };
    }
    // E1 mutation: admitChildHarness(..., enabled=false) admits N+1 (waiting 0). This scene calls enabled=true.
    const off = admitChildHarness(view, asks, policy, false);
    if (off.admitted !== n + 1 || off.waiting !== 0) {
      return { ok: false, reason: 'repair-off-control', diff: JSON.stringify(off) };
    }
    const kpi = fedDensityKpi([
      { body: 'child-harness', usableOutputs: 3, gbHours: (rss / 1024) * 1 },
      { body: 'subagent', usableOutputs: 6, gbHours: 0.2 },
      { body: 'mission', usableOutputs: 1, gbHours: 8 },
    ]);
    const child = kpi.find((r) => r.body === 'child-harness');
    const sub = kpi.find((r) => r.body === 'subagent');
    const mission = kpi.find((r) => r.body === 'mission');
    if (!child?.usablePerGbHour || !sub?.usablePerGbHour || !mission?.usablePerGbHour) {
      return { ok: false, reason: 'fed-kpi', diff: JSON.stringify(kpi) };
    }
    if (!(sub.usablePerGbHour > child.usablePerGbHour && child.usablePerGbHour > mission.usablePerGbHour)) {
      return { ok: false, reason: 'fed-kpi-order', diff: JSON.stringify(kpi) };
    }
    ctx.recorder.event('child-harness.density', {
      admitted: on.admitted, waiting: on.waiting, n,
      usablePerGbHour: { child: child.usablePerGbHour, subagent: sub.usablePerGbHour, mission: mission.usablePerGbHour },
      procLifecycleNa: policy.procLifecycleNa,
    });
    return { ok: true };
  },
}];
