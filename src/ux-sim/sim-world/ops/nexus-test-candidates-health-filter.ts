import { healthyTestHosts } from '../../../release-loop/checklist-evidence-run.js';
import type { SimWorldScenario } from '../types.js';

/** NEXUS-TEST-CANDIDATES-HEALTH-FILTER (12-17 live): aws2 read unhealthy · registry down in the world host ledger, yet stayed first
 *  in the nexus test-host order — every e4 falling back to the registry tried it first («push-failed rc=128 … access rights»). */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEXUS-TEST-CANDIDATES-HEALTH-FILTER',
  title: 'A test-host candidate the world ledger reads as down is dropped; unknown and degraded stay',
  async run(ctx) {
    const listed = ['aws2', 'minih', 'msb1', 'old-box', 'not-in-world'];
    const rows = [
      { id: 'aws2', health: 'unhealthy', registryHealth: 'down', state: 'active' },
      { id: 'minih', health: 'reserved', registryHealth: 'degraded', state: 'active' },
      { id: 'msb1', health: 'healthy', registryHealth: 'ready', state: 'active' },
      { id: 'old-box', health: 'healthy', registryHealth: 'ready', state: 'retired' },
    ];
    const observed = {
      filtered: healthyTestHosts(listed, rows).join(','),
      unreadable: healthyTestHosts(listed, null).join(','),
    };
    ctx.recorder.event('nexus-test-candidates', observed);
    const expected = { filtered: 'minih,msb1,not-in-world', unreadable: listed.join(',') };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
