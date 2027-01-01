// SHARED-GRID-OF-GRIDS — Three captains on three servers with three subscriptions finish one shared job
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readUnionReceipts } from '../../../cli/fleet-union-cli.js';
import type { ConductorDeps, Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { placeSharedCaptainsOnLedger, releaseSharedCaptainOnLedger } from '../../../kit/fleet-conductor/shared-grid.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import {
  initSharedJob,
  readSharedJob,
  registerSharedCaptain,
  runSharedCaptain,
  settleSharedJobReceipt,
  stopSharedCaptain,
} from '../../../kit/grid/shared-job.js';
import type { SimWorldScenario } from '../types.js';

function makeEnvelope(name: string, write: string[]): WorkEnvelope {
  return {
    schema: 'grid-envelope@1',
    kind: 'work',
    do: `Complete ${name}`,
    verb: 'make',
    gives: 'code',
    done: [{ id: 'D1', text: `${name} verified` }],
    inputs: [],
    write,
    skills: [],
    brain: 'standard',
    limits: { minutes: 30, gb: 4, tries: 2 },
    result: 'commit',
    never: [],
    ask: 'captain',
  };
}

function fakeConductorDeps(dir: string, hosts: string[], subs: Record<string, string>, nowMs: () => number): ConductorDeps {
  return {
    dir,
    ledgerFile: join(dir, 'ledger.json'),
    runId: 'sim-grid-of-grids',
    now: new Date(nowMs()),
    policy: {
      placement: { purpose: 'code', bodyLease: { stopMin: 15 } },
      grid: { seatMin: 15, captainShare: 0.25, allShare: 0.5, residencePlaces: 4 },
      lock: { turnWaitSec: 5 },
    } as unknown as ConductorDeps['policy'],
    ports: {
      hosts: () => hosts,
      market: () => 'local',
      gateway: () => false,
      drain: () => false,
      goingAway: () => false,
      batchHost: () => ({ cpus: 8, totalRamMb: 16384, freeRamMb: 12288 }),
      resourceRoom: (_host: string, placed: number) => ({ cap: 8, left: Math.max(0, 8 - placed) }),
      sandbox: () => true,
      accountPin: (host: string) => {
        const sub = subs[host];
        if (!sub) return { account: null, why: 'no brain', wait: 'no brain' };
        const [payer, account] = sub.split(':');
        return { account: account ?? null, why: 'ok', brain: { route: payer!, payer: payer!, account } };
      },
    } as unknown as ConductorDeps['ports'],
  } as unknown as ConductorDeps;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SHARED-GRID-OF-GRIDS',
    title: 'Three captains on three servers with three subscriptions finish one shared job',
    async run(ctx) {
      let now = 1_700_000_000_000;
      const conductorDir = join(ctx.universeRoot, 'conductor');

      // 0. Fail-closed checks: fewer than 3 servers or fewer than 3 distinct subscriptions cannot place 3 captains.
      const twoHostLedger: Ledger = { batches: {}, lent: {} } as unknown as Ledger;
      const twoHostDeps = fakeConductorDeps(conductorDir, ['srv-1', 'srv-2'], {
        'srv-1': 'claude:acct-1',
        'srv-2': 'codex:acct-2',
      }, () => now);
      const refusedHosts = placeSharedCaptainsOnLedger(twoHostDeps, twoHostLedger, {
        jobId: 'job-two-hosts',
        count: 3,
        minSubscriptions: 3,
        until: now + 600_000,
      });
      assert.equal(refusedHosts.ok, false, 'fewer than 3 servers must fail closed');

      const narrowLedger: Ledger = { batches: {}, lent: {} } as unknown as Ledger;
      const narrowDeps = fakeConductorDeps(conductorDir, ['srv-1', 'srv-2', 'srv-3'], {
        'srv-1': 'claude:acct-1',
        'srv-2': 'claude:acct-1',
        'srv-3': 'codex:acct-2',
      }, () => now);
      const refused = placeSharedCaptainsOnLedger(narrowDeps, narrowLedger, {
        jobId: 'job-narrow',
        count: 3,
        minSubscriptions: 3,
        until: now + 600_000,
      });
      assert.equal(refused.ok, false, 'fewer than 3 distinct subscriptions must fail closed');

      // 1. Place 3 captains on 3 distinct servers with 3 distinct subscriptions.
      const ledger: Ledger = { batches: {}, lent: {} } as unknown as Ledger;
      const deps = fakeConductorDeps(conductorDir, ['srv-1', 'srv-2', 'srv-3'], {
        'srv-1': 'claude:acct-1',
        'srv-2': 'codex:acct-2',
        'srv-3': 'gemini:acct-3',
      }, () => now);
      const placed = placeSharedCaptainsOnLedger(deps, ledger, {
        jobId: 'job-grid',
        count: 3,
        minSubscriptions: 3,
        until: now + 600_000,
      });
      assert.equal(placed.ok, true, 'conductor places 3 captains on 3 servers with 3 subscriptions');
      assert.equal(placed.placements.length, 3);
      assert.equal(new Set(placed.placements.map(p => p.host)).size, 3);
      assert.equal(new Set(placed.placements.map(p => p.subscription)).size, 3);

      // 2. Initialize one shared job (6 pieces, including a same-file group).
      const envelopes: WorkEnvelope[] = [
        makeEnvelope('piece-1', ['src/shared.ts']),
        makeEnvelope('piece-2', ['src/shared.ts']),
        makeEnvelope('piece-3', ['src/alpha.ts']),
        makeEnvelope('piece-4', ['src/beta.ts']),
        makeEnvelope('piece-5', ['src/gamma.ts']),
        makeEnvelope('piece-6', ['src/delta.ts']),
      ];
      initSharedJob(ctx.universeRoot, {
        jobId: 'job-grid',
        base: 'a'.repeat(40),
        until: now + 600_000,
        tries: 2,
        minHosts: 3,
        minSubscriptions: 3,
        envelopes,
      });
      for (const p of placed.placements) {
        registerSharedCaptain(ctx.universeRoot, 'job-grid', {
          captain: p.captain,
          host: p.host,
          subscription: p.subscription,
        });
      }

      // Incomplete job must fail closed without writing a receipt.
      const incompleteSettle = settleSharedJobReceipt(ctx.universeRoot, 'job-grid', now);
      assert.equal(incompleteSettle.written, false, 'incomplete job must not write a receipt');
      assert.equal(incompleteSettle.reason, 'incomplete');
      assert.equal(readUnionReceipts(ctx.universeRoot).length, 0);

      // 3. Run all 3 captains; deliberately stop captain 2 mid-job.
      const activeExec = new Set<string>();
      let overlapCount = 0;
      let stoppedCap2 = false;
      let cap2RanOne = false;
      const stoppedPlacement = placed.placements[1]!;

      const makeExecutor = (captain: string) => async (group: readonly WorkEnvelope[]) => {
        const answers = [];
        for (const e of group) {
          const id = envelopeId(e);
          if (activeExec.has(id)) overlapCount++;
          activeExec.add(id);
          try {
            if (captain === stoppedPlacement.captain) {
              if (!cap2RanOne) {
                cap2RanOne = true;
              } else {
                stoppedCap2 = true;
                stopSharedCaptain(ctx.universeRoot, 'job-grid', captain, now, 'deliberately stopped mid-job');
                releaseSharedCaptainOnLedger(deps, ledger, captain, { seat: stoppedPlacement.seat, epoch: stoppedPlacement.epoch });
                return [];
              }
            }
            answers.push({ envelope: id, reply: `GRID_RECEIPT ${id}\nD1 proven sim-ok\nGRID_END` });
          } finally {
            activeExec.delete(id);
          }
        }
        return answers;
      };

      const results = await Promise.all(
        placed.placements.map(p =>
          runSharedCaptain({
            root: ctx.universeRoot,
            jobId: 'job-grid',
            captain: p.captain,
            places: 1,
            leaseMs: 60_000,
            now: () => now,
            wait: async () => { now += 10; },
            execute: makeExecutor(p.captain),
            shouldStop: p.captain === stoppedPlacement.captain ? () => stoppedCap2 : undefined,
          }),
        ),
      );

      assert.equal(overlapCount, 0, 'no two captains execute the same piece concurrently');
      assert.equal(results[1]!.stopped, true, 'captain 2 stopped on purpose');
      assert.equal(results[0]!.done + results[1]!.done + results[2]!.done, 6, 'all 6 pieces finished across captains');
      assert.equal(Object.keys(ledger.lent ?? {}).length, 2, 'stopped captain seat was released from ledger');

      const finalJob = readSharedJob(ctx.universeRoot, 'job-grid')!;
      assert.equal(Object.values(finalJob.pieces).every(p => p.status === 'done'), true, 'every piece is done');
      assert.equal(Object.values(finalJob.pieces).every(p => p.completions === 1), true, 'every piece completed exactly once');

      // 4. HQ writes exactly one receipt (second call is idempotent no-op).
      const firstSettle = settleSharedJobReceipt(ctx.universeRoot, 'job-grid', now);
      const secondSettle = settleSharedJobReceipt(ctx.universeRoot, 'job-grid', now + 5);
      assert.equal(firstSettle.written, true, 'HQ writes one receipt');
      assert.equal(secondSettle.written, false, 'second settle does not write a duplicate receipt');
      assert.equal(secondSettle.alreadyWritten, true);

      const receipts = readUnionReceipts(ctx.universeRoot);
      assert.equal(receipts.length, 1, 'exactly one receipt row in union-receipts.jsonl');
      assert.equal(receipts[0].kind, 'grid.shared-job');
      assert.equal(receipts[0].status, 'PASS');
      assert.equal(receipts[0].piecesDone, 6);
      assert.equal(receipts[0].duplicateWork, 0);
      assert.deepEqual(receipts[0].hosts, ['srv-1', 'srv-2', 'srv-3']);
      assert.deepEqual(receipts[0].subscriptions, ['claude:acct-1', 'codex:acct-2', 'gemini:acct-3']);
      assert.deepEqual(receipts[0].stoppedCaptains, [stoppedPlacement.captain]);

      ctx.recorder.event('grid-of-grids.settled', {
        jobId: 'job-grid',
        hosts: receipts[0].hosts,
        subscriptions: receipts[0].subscriptions,
        stoppedCaptains: receipts[0].stoppedCaptains,
        receipts: receipts.length,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 6,
        completed: 6,
        hints: 0,
        calls: 6,
        costUsd: 0,
        timeMs: now - 1_700_000_000_000,
      });

      return {
        ok: true,
        summary: '3 captains on 3 servers with 3 subscriptions finished 6 pieces without duplicate work after 1 deliberate stop; 1 receipt written',
      };
    },
  },
];
