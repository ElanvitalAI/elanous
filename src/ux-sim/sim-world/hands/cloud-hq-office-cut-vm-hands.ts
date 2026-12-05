import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  detectOfficeCut,
  detectOfficeReturn,
  loadOfficeCutPolicy,
  planRelease,
  planScaleUp,
  planShrink,
  type HostProbe,
  type LiveVmHand,
  type OccupancyRow,
} from '../../../guardian/office-cut.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
export const MISSING_LIVE_OFFICE_CUT_REASON =
  'office-cut.live.ts and guardian trigger wiring do not persist occupancy-release ledger entries or office-cut.json receipts automatically';

type SelectableUniverseHost = Pick<HostFact, 'host' | 'roles' | 'paid' | 'hq' | 'priority'>;

export interface OfficeCutSceneChecks {
  readonly scaleOutWithin5m: boolean;
  readonly releasePlanPure: boolean;
  readonly scaleInOnRecovery: boolean;
  readonly liveAutomationWired: boolean;
}

export function evaluateOfficeCutChecks(checks: OfficeCutSceneChecks): SimWorldScenarioOutcome {
  if (!checks.scaleOutWithin5m) {
    return {
      ok: false,
      reason: 'pure scale-out plan within 5m failed literal expectations',
      diff: 'scaleOutWithin5m=false',
    };
  }
  if (!checks.releasePlanPure) {
    return {
      ok: false,
      reason: 'pure host-lost release plan failed literal expectations',
      diff: 'releasePlanPure=false',
    };
  }
  if (!checks.scaleInOnRecovery) {
    return {
      ok: false,
      reason: 'pure scale-in plan on recovery failed literal expectations',
      diff: 'scaleInOnRecovery=false',
    };
  }
  if (!checks.liveAutomationWired) {
    return {
      ok: false,
      reason: MISSING_LIVE_OFFICE_CUT_REASON,
      diff: 'missing src/kit/guard/office-cut.live.ts, guardian trigger recipe, and automatic ledger/receipt persistence',
    };
  }
  return { ok: true };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLOUD-HQ-OFFICE-CUT-VM-HANDS',
    title: 'Office connectivity loss scales VM hands (<=6/VM), releases disconnected slot occupancy, and scales in on recovery',
    async run(ctx) {
      const universeDir = join(ctx.universeRoot, `office-cut-${ctx.engine}-${ctx.seed}`);
      mkdirSync(universeDir, { recursive: true });

      const universeHosts: readonly SelectableUniverseHost[] = [
        { host: 'sim-hq-1', roles: ['hand'], paid: false, hq: true, priority: 0 },
        { host: 'sim-office-1', roles: ['hand'], paid: false, hq: false, priority: 1 },
        { host: 'sim-office-2', roles: ['hand'], paid: false, hq: false, priority: 2 },
        { host: 'sim-office-3', roles: ['hand'], paid: false, hq: false, priority: 3 },
        { host: 'sim-office-4', roles: ['hand'], paid: false, hq: false, priority: 4 },
        { host: 'sim-vm-1', roles: ['burst'], paid: true, hq: false, priority: 10 },
        { host: 'sim-vm-2', roles: ['burst'], paid: true, hq: false, priority: 11 },
      ];
      writeJson(join(universeDir, 'hosts.json'), universeHosts);
      const loadedHosts = JSON.parse(readFileSync(join(universeDir, 'hosts.json'), 'utf8')) as SelectableUniverseHost[];
      const policy = loadOfficeCutPolicy(loadedHosts);

      const t0 = Date.parse('2026-12-04T12:00:00.000Z');
      const localHosts = ['sim-office-1', 'sim-office-2', 'sim-office-3', 'sim-office-4'] as const;
      const cutProbes: HostProbe[] = [
        ...localHosts.map((host) => ({ host, ok: false, at: t0 - 5 * 60_000 })),
        ...localHosts.map((host) => ({ host, ok: false, at: t0 })),
      ];
      const shortProbes: HostProbe[] = [
        ...localHosts.map((host) => ({ host, ok: false, at: t0 - 3 * 60_000 })),
        ...localHosts.map((host) => ({ host, ok: false, at: t0 })),
      ];
      const partialProbes: HostProbe[] = [
        ...localHosts.slice(0, 3).map((host) => ({ host, ok: false, at: t0 - 6 * 60_000 })),
        ...localHosts.slice(0, 3).map((host) => ({ host, ok: false, at: t0 })),
        { host: 'sim-office-4', ok: true, at: t0 },
      ];
      const unprobed: HostProbe[] = localHosts.slice(0, 3).map((host) => ({ host, ok: false, at: t0 }));
      writeJson(join(universeDir, 'probes-cut.json'), cutProbes);

      const initialLiveVmHands: LiveVmHand[] = [
        { seat: 'HAND-11', host: 'sim-vm-1', model: 'glm', working: false, openCell: null },
        { seat: 'HAND-12', host: 'sim-vm-1', model: 'grok', working: true, openCell: 'X-1' },
      ];
      const fullSimVm1: LiveVmHand[] = Array.from({ length: 6 }, (_, i) => ({
        seat: `HAND-2${i}`,
        host: 'sim-vm-1',
        model: i < 5 ? 'glm' : 'grok',
        working: false,
        openCell: null,
      }));
      writeJson(join(universeDir, 'live-vm-hands.json'), initialLiveVmHands);

      // Step 1: 4 local hosts lose heartbeat within 5 minutes -> VM scale-out plan (<= 6/VM)
      ctx.recorder.step('scale-out-within-5m');
      const cutDetected = detectOfficeCut(cutProbes, policy);
      const shortDetected = detectOfficeCut(shortProbes, policy);
      const partialDetected = detectOfficeCut(partialProbes, policy);
      const unprobedDetected = detectOfficeCut(unprobed, policy);
      const scalePlan = planScaleUp(initialLiveVmHands, policy);
      const fullVmPlan = planScaleUp(fullSimVm1, policy);
      const scaleOutWithin5m =
        JSON.stringify(policy.office.hosts) === JSON.stringify(['sim-office-1', 'sim-office-2', 'sim-office-3', 'sim-office-4']) &&
        policy.office.cutAfterMin === 5 &&
        JSON.stringify(policy.vm.hosts) === JSON.stringify(['sim-vm-1', 'sim-vm-2']) &&
        policy.vm.maxHands === 6 &&
        JSON.stringify(policy.vm.modelsPrefer) === JSON.stringify(['glm', 'glm-flash']) &&
        policy.vm.grokCapPct === 80 &&
        JSON.stringify(policy.vm.modelsExclude) === JSON.stringify(['terra']) &&
        cutDetected === true &&
        shortDetected === false &&
        partialDetected === false &&
        unprobedDetected === false &&
        scalePlan.phase === 'office_cut' &&
        scalePlan.total === 10 &&
        JSON.stringify(scalePlan.spawn) === JSON.stringify([
          { host: 'sim-vm-1', model: 'glm', count: 4 },
          { host: 'sim-vm-2', model: 'glm', count: 6 },
        ]) &&
        JSON.stringify(scalePlan.refused) === JSON.stringify([]) &&
        scalePlan.spawn.every((item) => {
          const existing = initialLiveVmHands.filter((h) => h.host === item.host).length;
          return existing + item.count <= 6 && item.model !== 'terra';
        }) &&
        JSON.stringify(fullVmPlan.refused) === JSON.stringify(['sim-vm-1']) &&
        JSON.stringify(fullVmPlan.spawn) === JSON.stringify([{ host: 'sim-vm-2', model: 'glm', count: 6 }]);
      ctx.recorder.event('office-cut.scale-out', {
        scaleOutWithin5m,
        cutDetected,
        shortDetected,
        partialDetected,
        unprobedDetected,
        scalePlan,
        fullVmPlan,
      });

      // Step 2: Disconnected local slot occupancy release plan + live ledger/automation check
      ctx.recorder.step('release-ledger-and-transfer');
      const occupancy: OccupancyRow[] = [
        { seat: 'HAND-01', host: 'sim-office-1', cellId: 'WIP-CELL' },
        { seat: 'HAND-02', host: 'sim-office-2', cellId: null },
        { seat: 'HAND-11', host: 'sim-vm-1', cellId: null },
      ];
      writeJson(join(universeDir, 'occupancy.json'), occupancy);
      const releasePlan = planRelease(occupancy, policy);
      const releasePlanPure =
        releasePlan.phase === 'office_cut' &&
        JSON.stringify(releasePlan.release) === JSON.stringify([
          { seat: 'HAND-01', host: 'sim-office-1', reason: 'host-lost', carryoverMail: true },
          { seat: 'HAND-02', host: 'sim-office-2', reason: 'host-lost', carryoverMail: true },
        ]);

      const liveModulePath = join(REPO_ROOT, 'src/kit/guard/office-cut.live.ts');
      const liveModuleExists = existsSync(liveModulePath);
      const recipes = parseYaml(readFileSync(join(REPO_ROOT, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command?: unknown }> | null;
      const officeCutRecipe = recipes?.['office-cut'] ?? recipes?.['office-cut-tick'] ?? recipes?.['office-cut-vm-hands'];
      const hasTriggerRecipe = typeof officeCutRecipe?.command === 'string' && officeCutRecipe.command.trim().length > 0;
      const receiptPath = join(universeDir, 'state/loop-agents/guardian/office-cut.json');
      const liveReceiptExists = existsSync(receiptPath);
      const liveAutomationWired = liveModuleExists && hasTriggerRecipe && liveReceiptExists;
      ctx.recorder.event('office-cut.release', {
        releasePlanPure,
        releasePlan,
        liveModuleExists,
        hasTriggerRecipe,
        liveReceiptExists,
      });

      // Step 3: Synthetic host recovery -> VM scale-in plan (idle first, keep busy cell-holding hands)
      ctx.recorder.step('scale-in-on-recovery');
      const recoveryProbes: HostProbe[] = localHosts.map((host) => ({ host, ok: true, at: t0 + 6 * 60_000 }));
      writeJson(join(universeDir, 'probes-recovery.json'), recoveryProbes);
      const postCutVmHands: LiveVmHand[] = [
        { seat: 'HAND-11', host: 'sim-vm-1', model: 'glm', working: false, openCell: null },
        { seat: 'HAND-12', host: 'sim-vm-1', model: 'grok', working: true, openCell: 'CLOUD-9' },
        { seat: 'HAND-01', host: 'sim-office-1', model: 'glm', working: true, openCell: 'WIP-2' },
      ];
      const returnDetected = detectOfficeReturn(recoveryProbes);
      const shrinkPlan = planShrink(postCutVmHands, policy);
      const scaleInOnRecovery =
        returnDetected === true &&
        shrinkPlan.phase === 'returned' &&
        JSON.stringify(shrinkPlan.stop) === JSON.stringify(['HAND-11']) &&
        JSON.stringify(shrinkPlan.keep) === JSON.stringify(['HAND-12']) &&
        !shrinkPlan.stop.includes('HAND-01') &&
        shrinkPlan.why.includes('local-first');
      ctx.recorder.event('office-cut.scale-in', { scaleInOnRecovery, returnDetected, shrinkPlan });

      const completed = [scaleOutWithin5m, releasePlanPure && liveAutomationWired, scaleInOnRecovery].filter(Boolean).length;
      ctx.recorder.event('simkit.metric', { tasks: 3, completed, hints: 0, calls: 6, costUsd: 0, timeMs: 300_000 });

      return evaluateOfficeCutChecks({
        scaleOutWithin5m,
        releasePlanPure,
        scaleInOnRecovery,
        liveAutomationWired,
      });
    },
  },
];
