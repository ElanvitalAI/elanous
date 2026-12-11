// GOAL-GUARDIAN-RES-SPOT-KNOWN-PROOF — C1/E1/U1 (0.4.12 P0 · 대표 12-11 08:4x «수호자 스스로 띄웠는데 스스로 등록 방법을 모르면 큰 문제»).
// Scene: the guardian-spot door launches 3 spot workers (VM ledger start rows · market spot · roles without burst) → the same RES
// patrol tick reads unknown-vm 0 and charges the 3 ledger prices into today's spend → the cloud reclaims them (terminated) and the
// door writes stop rows → RES still reads unknown-vm 0 and stops charging. Control: the same tick without the ledger read (the old
// paidHostsFor('burst')-only patrol) cards all 3 as unknown-vm.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadGuardianVmPolicy, readGuardianVms } from '../../../res-policy/guardian-vms.js';
import { runResPatrolWith, type PatrolRunDeps } from '../../../res-policy/patrol-run.js';
import type { SimWorldScenario } from '../types.js';

const OWNER = 'guardian-spot';
// Scene fixtures (not real hosts): three spot workers with their ledger prices.
const SPOTS = [
  { host: 'spot-sim-a', instanceId: 'i-sim-a', hourlyUsd: 0.1 },
  { host: 'spot-sim-b', instanceId: 'i-sim-b', hourlyUsd: 0.12 },
  { host: 'spot-sim-c', instanceId: 'i-sim-c', hourlyUsd: 0.09 },
] as const;

export interface SpotKnownTick { readonly unknownVm: readonly string[]; readonly spendUsd: number; readonly expectedSpendUsd: number }
export interface SpotKnownSceneResult { readonly launched: SpotKnownTick; readonly control: SpotKnownTick; readonly reclaimed: SpotKnownTick }

/** Expected spend: ledger price × hours from max(local midnight, start) — the rule the patrol must follow. */
function expectedSpend(now: Date, startedAt: Date, prices: readonly number[]): number {
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const hours = Math.max(0, now.getTime() - Math.max(midnight.getTime(), startedAt.getTime())) / 3_600_000;
  return prices.reduce((sum, p) => sum + p * hours, 0);
}

export async function runSpotKnownScene(root: string): Promise<SpotKnownSceneResult> {
  // The real policy YAML (owner sources ⊕ ledger path) — the scene proves the shipped policy, not a fixture copy.
  const policy = loadGuardianVmPolicy();
  const meter = join(root, policy.meterPath);
  mkdirSync(dirname(meter), { recursive: true });
  const launchAt = new Date('2026-12-10T23:08:48.000Z');
  let now = new Date(launchAt.getTime() + 20 * 60_000);
  let inventory: Array<{ id: string; name: string; state: string; protected: true | null }> = [];
  const deps = (withLedger: boolean): PatrolRunDeps => ({
    now: () => now,
    // No role literal: the policy knows no burst host at all — the spot VMs can only be known through the ledger.
    config: () => ({ dormant: true, policy: { cloudHosts: [], preApprovedTestHosts: [], forbiddenTestHosts: [] } }),
    ledger: () => [],
    processTable: () => [],
    localHost: () => 'sim-local',
    inflightDir: () => join(root, 'inflight-missing'),
    alive: () => false,
    cloud: async () => inventory,
    credentials: async () => [],
    statePath: () => join(root, 'state.json'),
    applyReap: async () => ({ ok: true, detail: 'sim' }),
    runVmCommand: () => ({ status: 0, output: '' }),
    recordDecision: () => undefined,
    postCard: () => undefined,
    ...(withLedger ? { guardianVms: () => readGuardianVms(root, policy) } : {}),
  });
  const tick = async (withLedger: boolean, prices: readonly number[]): Promise<SpotKnownTick> => {
    let spend = Number.NaN;
    const r = await runResPatrolWith({ ...deps(withLedger), simulationObserver: (_at, snap) => { spend = snap.vmSpentTodayUsd; } }, { dryRun: true });
    const unknownVm = r.findings.filter((f) => f.rule === 'unknown-vm').map((f) => f.subject).sort();
    return { unknownVm, spendUsd: spend, expectedSpendUsd: expectedSpend(now, launchAt, prices) };
  };

  // 1) The guardian-spot door launches 3 spot workers: ledger start rows (as spot-workers.ts meterRow writes them).
  for (const s of SPOTS) appendFileSync(meter, `${JSON.stringify({ ts: launchAt.toISOString(), host: s.host, provider: 'aws', instanceId: s.instanceId,
    instanceType: 'sim.large', action: 'start', result: 'confirmed', hourlyUsd: s.hourlyUsd, market: 'spot', reason: 'spot pressure', source: OWNER })}\n`);
  inventory = SPOTS.map((s) => ({ id: s.instanceId, name: `elanous-${s.host}`, state: 'running', protected: null }));
  const launched = await tick(true, SPOTS.map((s) => s.hourlyUsd));
  const control = await tick(false, []);

  // 2) AWS reclaims them: inventory terminated · the door writes stop rows → the ledger no longer shows them up.
  now = new Date(now.getTime() + 30 * 60_000);
  for (const s of SPOTS) appendFileSync(meter, `${JSON.stringify({ ts: now.toISOString(), host: s.host, provider: 'aws', instanceId: s.instanceId,
    instanceType: 'sim.large', action: 'stop', result: 'confirmed', hourlyUsd: s.hourlyUsd, market: 'spot', reason: 'spot cloud-api:terminated', source: OWNER })}\n`);
  inventory = SPOTS.map((s) => ({ id: s.instanceId, name: `elanous-${s.host}`, state: 'terminated', protected: null }));
  const reclaimed = await tick(true, []);
  return { launched, control, reclaimed };
}

const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

export function spotKnownSceneOk(r: SpotKnownSceneResult): boolean {
  return r.launched.unknownVm.length === 0 && r.launched.spendUsd > 0 && close(r.launched.spendUsd, r.launched.expectedSpendUsd)
    && r.control.unknownVm.length === SPOTS.length
    && r.reclaimed.unknownVm.length === 0 && close(r.reclaimed.spendUsd, 0);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-GUARDIAN-RES-SPOT-KNOWN-PROOF',
    title: 'RES patrol knows the spot VMs the guardian launched (VM ledger) — unknown-vm 0, their ledger price in today\'s spend, still 0 after reclaim',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'spot-known-'));
      try {
        const r = await runSpotKnownScene(root);
        return spotKnownSceneOk(r) ? { ok: true } : { ok: false, reason: 'guardian-spot-vm-unknown-to-res', diff: JSON.stringify(r) };
      } finally { rmSync(root, { recursive: true, force: true }); }
    },
  },
];
