// HARVEST-ENVELOPE-ATOMIC — Atomic harvest envelope and ownership-checked claim writes
// Drives the real fleet-harvest-route and nodePass code paths in ctx.universeRoot.
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePass, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import {
  claimHarvest,
  harvestPaths,
  parseHarvestRoutePolicy,
  readEnvelope,
  updateEnvelope,
  writeEnvelope,
  type Claim,
} from '../../../kit/fleet-harvest-route/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HARVEST-ENVELOPE-ATOMIC',
    title: 'Atomic harvest envelope and ownership-checked claim writes',
    async run(ctx) {
      const dir = mkdtempSync(join(ctx.universeRoot, 'harvest-atomic-'));
      try {
        const policy = parseHarvestRoutePolicy(
          Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')),
        );
        const paths = harvestPaths(dir, policy);
        const now = 1_798_000_000_000;
        const headA = 'a'.repeat(40);
        const headB = 'b'.repeat(40);
        const headC = 'c'.repeat(40);

        // 1. Concurrent envelope writers cannot overwrite a newer record with stale data.
        const pr1 = 101;
        const newerAt = new Date(now + 60_000).toISOString();
        const staleAt = new Date(now).toISOString();
        writeEnvelope(paths, { pr: pr1, head: headB, at: newerAt, cell: 'CELL-B', receipt: null, missing: [] }, policy, now + 60_000);
        const staleWrote = writeEnvelope(paths, { pr: pr1, head: headA, at: staleAt, cell: 'CELL-A', receipt: null, missing: [] }, policy, now);
        const env1 = readEnvelope(paths, pr1);
        ctx.recorder.event('harvest.envelope.stale_guard', { staleWrote, head: env1?.head, at: env1?.at });
        if (staleWrote || env1?.head !== headB || env1.at !== newerAt) {
          return simWorldFailure(
            `stale envelope overwrote newer record: staleWrote=${staleWrote} head=${env1?.head}`,
            'stale envelope must not overwrite newer record',
          );
        }

        // 2a. Ready check -> write race via nodePass: new head written during prReady is preserved.
        const pr2 = 102;
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
          goals: {},
          batches: {},
          pregates: { [pr2]: { pr: pr2, state: 'pass', head: headA, cell: null, at: staleAt } },
        }));
        const ports = {
          prView: () => ({ state: 'OPEN', isDraft: true, head: headA }),
          prReady: () => {
            writeEnvelope(paths, { pr: pr2, head: headB, at: newerAt, cell: null, receipt: null, missing: [] }, policy, now + 60_000);
            return true;
          },
        } as unknown as ConductorPorts;
        await nodePass({ dir, now: new Date(now), runId: 'sim-atomic', policy: loadFleetConductorPolicy(), ports, harvestRoute: { paths, policy } });
        const env2 = readEnvelope(paths, pr2);
        ctx.recorder.event('harvest.envelope.ready_race_nodepass', { head: env2?.head, readiedAt: env2?.readiedAt });
        if (env2?.head !== headB || env2.readiedAt !== undefined) {
          return simWorldFailure(
            `nodePass overwrote new head after prReady: head=${env2?.head} readiedAt=${env2?.readiedAt}`,
            'new head written during ready must be preserved',
          );
        }

        // 2b. Ready check -> write race inside updateEnvelope: mutex takeover between check and write aborts stale write.
        const pr3 = 103;
        writeEnvelope(paths, { pr: pr3, head: headA, at: staleAt, cell: null, receipt: null, missing: [] }, policy, now);
        const updateRes = updateEnvelope(paths, pr3, now, policy, (current) => {
          const lk = join(paths.claims, `${pr3}.lk`);
          const expired = new Date(now - (policy.mutexStaleSec + 1) * 1000);
          utimesSync(join(lk, readdirSync(lk)[0]!), expired, expired);
          writeEnvelope(paths, { pr: pr3, head: headC, at: staleAt, cell: null, receipt: null, missing: [] }, policy, now);
          return current?.head === headA ? { ...current, readiedAt: newerAt } : current;
        });
        const env3 = readEnvelope(paths, pr3);
        ctx.recorder.event('harvest.envelope.ready_race_atomic', { ok: updateRes.ok, busy: updateRes.busy, head: env3?.head });
        if (updateRes.ok || !updateRes.busy || env3?.head !== headC || env3.readiedAt !== undefined) {
          return simWorldFailure(
            `updateEnvelope overwrote new head after losing lock: ok=${updateRes.ok} head=${env3?.head}`,
            'updateEnvelope must abort when ownership is lost',
          );
        }

        // 3. A run that loses ownership must not overwrite a subsequent owner's claim.
        const pr4 = 104;
        writeEnvelope(paths, { pr: pr4, head: headA, at: staleAt, cell: null, receipt: null, missing: [] }, policy, now);
        let secondOwnerGranted = false;
        const firstClaim = claimHarvest(paths, { pr: pr4, head: headA, by: 'fleet' }, now, policy, () => {
          const lk = join(paths.claims, `${pr4}.lk`);
          const expired = new Date(now - (policy.mutexStaleSec + 1) * 1000);
          utimesSync(join(lk, readdirSync(lk)[0]!), expired, expired);
          const second = claimHarvest(paths, { pr: pr4, head: headB, by: 'shell' }, now, policy);
          secondOwnerGranted = second.granted && second.owner === 'shell';
        });
        const finalClaim = JSON.parse(readFileSync(join(paths.claims, `${pr4}.json`), 'utf8')) as Claim;
        ctx.recorder.event('harvest.claim.ownership_loss', {
          firstGranted: firstClaim.granted,
          firstBusy: firstClaim.busy,
          secondOwnerGranted,
          finalBy: finalClaim.by,
          finalHead: finalClaim.head,
        });
        if (firstClaim.granted || !firstClaim.busy || !secondOwnerGranted || finalClaim.by !== 'shell' || finalClaim.head !== headB) {
          return simWorldFailure(
            `lost-ownership claim overwrote successor: firstGranted=${firstClaim.granted} finalBy=${finalClaim.by} finalHead=${finalClaim.head}`,
            'run losing ownership must not overwrite subsequent owner claim',
          );
        }

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, timeMs: 1 });
        return { ok: true };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  },
];
