// VM-STEPDOWN-2-USE-LOCAL-1 — Live VM-count contract reports on-demand work-VM count two below its 07:00Z baseline.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSpotPolicy, nodeStepdown, onDemandWorkers, STEPDOWN_TICK_FILE, type OnDemandVm, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VM-STEPDOWN-LOCAL',
    title: 'Live VM-count contract reports on-demand work-VM count two below its 07:00Z baseline',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'vm-stepdown-'));
      try {
        mkdirSync(join(root, 'spot-workers'), { recursive: true });
        writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify({ phase: 'hq_on_cloud' }));
        const vms: OnDemandVm[] = [
          { host: 'work-vm-1', status: 'running', hourlyUsd: 2.0, inMap: true, protect: false, provider: 'aws' },
          { host: 'work-vm-2', status: 'running', hourlyUsd: 1.5, inMap: true, protect: false, provider: 'gcp' },
          { host: 'work-vm-3', status: 'running', hourlyUsd: 1.0, inMap: true, protect: false, provider: 'gcp' },
          { host: 'work-vm-4', status: 'running', hourlyUsd: 0.8, inMap: true, protect: false, provider: 'aws' },
          { host: 'hq-vm', status: 'running', hourlyUsd: 2.5, inMap: true, protect: false, provider: 'gcp' },
          { host: 'keep-vm', status: 'running', hourlyUsd: 1.2, inMap: true, protect: true, provider: 'gcp' },
          { host: 'spot-vm-1', status: 'running', hourlyUsd: 0.3, inMap: true, protect: false, provider: 'aws' },
          { host: 'off-vm', status: 'stopped', hourlyUsd: 1.0, inMap: true, protect: false, provider: 'gcp' },
        ];
        const hqHosts = ['hq-vm'];
        // HOST-CLASS-FROM-LEDGER (#48811): «spot» is a host the guardian's fleet ledger says it launched, not a name shape.
        writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers: [{ host: 'spot-vm-1' }] }));
        const spotHosts = new Set(['spot-vm-1']);
        const policy = loadSpotPolicy();
        const baselineCount = onDemandWorkers(vms, hqHosts, spotHosts).length;
        const baseMs = Date.parse('2026-12-08T07:00:00.000Z');
        const tick = (offsetMin: number) => {
          const now = new Date(baseMs + offsetMin * 60_000);
          const deps = {
            root,
            now,
            policy,
            onDemandVms: () => vms,
            hqHosts: () => hqHosts,
            reservedHosts: () => [],
            landed: () => 10,
            waitP50: () => 20,
            localLoad: () => 0.5,
            res: (step: string) => ({ status: 0, stdout: step === 'signal' ? '0.05 0.05 0.05\n8\n' : '', stderr: '' }),
            stopOnDemand: (host: string) => {
              const target = vms.find(v => v.host === host);
              if (!target) return false;
              target.status = 'stopped';
              return true;
            },
          } as unknown as SpotDeps;
          const out = nodeStepdown(deps);
          const activeCount = onDemandWorkers(vms, hqHosts, spotHosts).length;
          ctx.recorder.event('ops.vm-stepdown', {
            at: now.toISOString(),
            step: out.step ?? null,
            decision: out.decision ?? null,
            activeCount,
            acts: out.acts ?? [],
          });
          return { out, activeCount };
        };

        // 07:00Z + 07:15Z: step 0 (on_demand_workers_max=3) drains and stops 1st VM (4 -> 3).
        tick(0);
        const afterStep0 = tick(15);
        // 08:00Z + 08:15Z: flat_h=1h and KPIs pass -> step 1 (on_demand_workers_max=2) stops 2nd VM (3 -> 2).
        tick(60);
        const afterStep1 = tick(75);

        const ledger = JSON.parse(readFileSync(join(root, 'spot-workers', 'stepdown.json'), 'utf8')) as {
          step: number;
          stopped: Array<{ host: string; step: number }>;
        };
        const tickFile = JSON.parse(readFileSync(join(root, 'spot-workers', STEPDOWN_TICK_FILE), 'utf8')) as {
          outcome: string;
          step: number | null;
        };
        const stoppedHosts = ledger.stopped.map(s => s.host);
        if (baselineCount !== 4 || afterStep0.activeCount !== 3 || afterStep1.activeCount !== 2
          || baselineCount - afterStep1.activeCount !== 2 || ledger.step !== 1 || tickFile.outcome !== 'ok'
          || tickFile.step !== 1 || JSON.stringify(stoppedHosts) !== JSON.stringify(['work-vm-1', 'work-vm-2'])) {
          return {
            ok: false,
            reason: 'On-demand work-VM count did not step down two below 07:00Z baseline',
            diff: JSON.stringify({ baselineCount, afterStep0: afterStep0.activeCount, afterStep1: afterStep1.activeCount, ledger, tickFile }),
          };
        }
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
