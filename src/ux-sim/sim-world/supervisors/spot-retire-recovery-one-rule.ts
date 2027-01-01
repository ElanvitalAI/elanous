import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recoverMachines } from '../../../res-graphs/machine-recovery.js';
import { emptyFleet, loadSpotPolicy, nodeRetire, runSpotNode, saveFleet, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-RETIRE-RECOVERY-ONE-RULE',
  title: 'Pending spot recovery is shared by both retirement doors',
  async run(ctx) {
    const seen: unknown[] = [];
    for (const [i, workers] of [[], [{ host: 'new-host', state: 'failed', launchedAt: '2026-12-21T02:00:00Z' }],
      // 12-21: this one had ended before its failure was written. It closes its own row and asks nobody.
      [{ host: 'new-host', state: 'failed', instanceId: 'i-new', launchedAt: '2026-12-21T01:00:00Z', endedAt: '2026-12-21T01:09:00Z' }]].entries()) {
      const root = join(ctx.universeRoot, 'unmatched-' + i);
      mkdirSync(join(root, 'spot-workers'), { recursive: true });
      mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
      writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers, preemptions: [], lastLaunchAt: null }));
      writeFileSync(join(root, 'machine-lifecycle', 'ledger.jsonl'), JSON.stringify({ at: '2026-12-21T01:10:19Z', old: 'old-host', fresh: 'new-host', step: 'autopsy', fault: 'verify' }) + '\n');
      const notices: string[] = [];
      const d = { root, now: new Date('2026-12-21T05:28:00Z'), askOp(key: string) { notices.push(key); } } as unknown as SpotDeps;
      for (let tick = 0; tick < 2; tick++) {
        const plan: { host: string; reason: string; failures: number; action: string }[] = [];
        const pending = await recoverMachines(root, d, () => [], [], false, plan, []);
        seen.push({ pending: [...pending].sort(), plan, notices: [...notices] });
      }
    }
    const expected = [
      { pending: ['new-host', 'old-host'], plan: [], notices: ['machine:new-host'] },
      { pending: ['new-host', 'old-host'], plan: [], notices: ['machine:new-host', 'machine:new-host'] },
      { pending: ['new-host', 'old-host'], plan: [], notices: ['machine:new-host'] },
      { pending: ['new-host', 'old-host'], plan: [], notices: ['machine:new-host', 'machine:new-host'] },
      { pending: [], plan: [], notices: [] }, { pending: [], plan: [], notices: [] },
    ];
    ctx.recorder.event('unmatched-recovery', { seen });
    if (JSON.stringify(seen) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify({ seen, expected }), 'unmatched recovery pending');

    const retirement: unknown[] = [];
    for (const explicit of [false, true]) {
      const root = join(ctx.universeRoot, explicit ? 'explicit' : 'automatic');
      const host = 'spot-recovery', at = new Date('2026-12-15T01:00:00Z');
      mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
      writeFileSync(join(root, 'machine-lifecycle', 'ledger.jsonl'), JSON.stringify({ at: at.toISOString(), old: 'old-host', fresh: host, step: 'autopsy', fault: 'verify' }) + '\n');
      const worker = { host, offerId: 'aws-spot-r8g-2xl-c', provider: 'aws' as const, market: 'spot' as const, region: 'r', zone: 'z', type: 'r8g.2xlarge', instanceId: 'i-recovery', publicIp: null, tailnetIp: null, hourlyUsd: 0.213, state: 'failed' as const, launchedAt: '2026-12-15T00:59:00Z', stateAt: '2026-12-15T00:59:00Z' };
      saveFleet({ root, now: at }, { ...emptyFleet(), workers: [worker] });
      let busy = 0, terminated = 0;
      const d = { root, stateRoot: root, now: at, policy: loadSpotPolicy(), meter() {}, facts: { register() {}, retire() {} },
        leases: () => [], placedBatches: () => ({ [host]: busy }), deskRunning: () => ({}),
        spot(step: string) { if (step === 'terminate') terminated++; return { status: 0, stdout: '{}', stderr: '' }; },
        async spotAsync(step: string) { if (step === 'terminate') terminated++; return { status: 0, stdout: '{}', stderr: '' }; } } as unknown as SpotDeps;
      for (const [minutes, work] of [[1, 0], [14, 0], [15, 1], [16, 0], [17, 0]]) {
        d.now = new Date(at.getTime() + minutes! * 60_000); busy = work!;
        writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify({ at: d.now.toISOString(), autoscale: null, monthSpendUsd: 0, load: {}, leases: [], demand: null, runRateUsd: 0, hoursLeft: 400, spotMonthUsd: 0, placed: { [host]: busy }, desk: {} }));
        await runSpotNode('guard', d);
        const { candidates } = JSON.parse(readFileSync(join(root, 'spot-workers', 'candidates.json'), 'utf8'));
        const allowed = candidates.some((c: { action: string; host: string; allowed: boolean }) => c.action === 'retire' && c.host === host && c.allowed);
        await nodeRetire(d, explicit ? host : undefined);
        retirement.push({ allowed, terminated });
      }
    }
    const expectedRetirement = [
      { allowed: false, terminated: 0 }, { allowed: false, terminated: 0 }, { allowed: false, terminated: 0 }, { allowed: true, terminated: 1 }, { allowed: false, terminated: 1 },
      { allowed: false, terminated: 0 }, { allowed: false, terminated: 0 }, { allowed: false, terminated: 0 }, { allowed: true, terminated: 1 }, { allowed: false, terminated: 1 },
    ];
    ctx.recorder.event('retirement-recovery', { retirement });
    return JSON.stringify(retirement) === JSON.stringify(expectedRetirement) ? { ok: true }
      : simWorldFailure(JSON.stringify({ retirement, expectedRetirement }), 'retirement recovery deadline and work');
  },
}];
