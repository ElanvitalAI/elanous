import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { cachedSlotProbe, createTscSlotReserve, reserveKindOf } from '../../../land-graph/land-checks-remote.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { loadLandTrainPolicyFile, runShard, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

// Eight cars all prefer the same eight-core spot, as at 07:50. The probe stays cached while they run.
async function replay(ctx: SimWorldScenarioContext, capacities: readonly number[]) {
  const root = join(ctx.universeRoot, `slots-${ctx.engine}-${capacities.length}`);
  mkdirSync(root, { recursive: true });
  const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const slots = { memReserveGb: 16, memReserveGateSpotGb: 8, memGb: { tsc: 9, isolation: 3 }, probeCacheSec: 60 };
  const hosts: HostFact[] = capacities.map((cap, i) => ({
    host: `spot-${i}`, roles: ['gate'], preemptible: true, paid: false, paidApproved: true,
    hq: false, health: 'healthy', priority: i, ncpu: 8, load1: i, loadAt: new Date().toISOString(),
    memAvailGb: 8 + cap * 9, readiness: { at: new Date().toISOString(), verdict: 'ready', failed: [] },
    note: null, source: 'ledger', guardian: { capacity: { memGb: 8 + cap * 9 } },
  }));
  const ranked = hosts.map(h => h.host);
  const probeCalls: Record<string, number> = {};
  const probe = cachedSlotProbe(async host => {
    probeCalls[host] = (probeCalls[host] ?? 0) + 1;
    const cap = capacities[ranked.indexOf(host)]!;
    const kb = (8 + cap * 9) * 1048576;
    return { status: 0, stdout: `${kb}\n${kb}\n0\n0\n` };
  }, 60);
  const reserve = createTscSlotReserve({ probe, slots, hostKind: h => reserveKindOf(hosts.find(x => x.host === h)) });
  const active: Record<string, number> = Object.fromEntries(ranked.map(h => [h, 0]));
  const peak: Record<string, number> = { ...active };
  const dispatches: string[] = [];
  const now = 1_000_000;
  const lane = individualLane({
    now: () => now, ledger: () => {},
    history: () => [{ at: new Date(now - policy.individual!.stallMs - 1000).toISOString(), event: 'train.landed' }],
    main: async () => 'main-0',
    build: async (base, cars) => ({ merged: [...cars], conflicts: [], commit: `${base}+${cars[0]!.head}` }),
    fast: {
      cut: () => false,
      async check(commit, main, cars, signal, excluded) {
        const result = await runShard(paths, policy, 'tsc', { host: '', spot: true }, commit, main, cars, undefined, undefined, {
          fast: true, signal, excluded, gates: ranked, resources: { facts: [{ ...hosts[0]!, host: 'other-spot', priority: -1 }, ...hosts], ranked, slots }, slotReserve: reserve,
          execute: async (_cmd, args) => {
            const host = args[args.indexOf('--hosts') + 1]!;
            dispatches.push(host);
            active[host] = (active[host] ?? 0) + 1;
            peak[host] = Math.max(peak[host] ?? 0, active[host]!);
            await new Promise(resolve => setTimeout(resolve, 15));
            active[host]!--;
            return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
          },
        });
        return { ...result, verdict: result.verdict === 'preempted' ? 'unmeasured' : result.verdict };
      },
      async post() {},
    },
    verifyReceipt: async c => ({ reviewRequired: false, receipt: c.receipt, head: c.head }),
    land: async (_c, r) => ({ landed: true, detail: 'merged', mergeSha: `merge-${r.commit}` }),
  }, root);
  const cars: Car[] = Array.from({ length: 8 }, (_, i) => {
    const pr = i + 1, head = pr.toString(16).padStart(40, 'a');
    const receipt = join(root, 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    return { pr, head, receipt, files: [`src/part-${pr}.ts`], changedLines: 1, priorRefusals: 0 };
  });
  const selected = lane.select(cars, policy);
  const result = await lane.runner(() => false)(selected, { pickPolicy: policy });
  return { selected: selected.length, landed: result.landed.length, dispatches, peak, active, probeCalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE',
  title: 'Individual train checks respect measured host slots',
  async run(ctx) {
    const one = await replay(ctx, [4]);
    const two = await replay(ctx, [2, 2]);
    ctx.recorder.event('individual.host-slots', { one, two });
    const ok = one.selected === 8 && one.landed === 8 && one.dispatches.length === 8
      && one.peak['spot-0'] === 4 && one.active['spot-0'] === 0 && one.probeCalls['spot-0'] === 1
      && two.selected === 8 && two.landed === 8 && two.dispatches.length === 8
      && two.peak['spot-0'] === 2 && two.peak['spot-1'] === 2
      && two.active['spot-0'] === 0 && two.active['spot-1'] === 0
      && two.probeCalls['spot-0'] === 1 && two.probeCalls['spot-1'] === 1;
    return ok ? { ok: true } : { ok: false, reason: 'Individual checks exceeded host slots or did not finish', diff: JSON.stringify({ one, two }) };
  },
}];
