// CORE-FINDINGS-RECEIPT-ISSUED-ONCE — Batch brain supply issues exactly one receipt per injection
import { spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as brainSupply from '../../../kit/brain-supply/index.js';
import { batchBrainDoor } from '../../../kit/chaos-drill/batch-brain-door.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-RECEIPT-ISSUED-ONCE',
    title: 'Batch brain supply issues exactly one receipt per injection',
    async run(ctx) {
      const catalog = loadChaosCatalog();
      const once = { ...catalog, policy: { ...catalog.policy, reinject: false } };
      const now = new Date('2026-12-21T00:00:00Z');
      const original = brainSupply.brainReceiptFor;
      const calls: Array<{ who: string; what: string }> = [];
      const issuedIds: string[] = [];
      const spy = spyOn(brainSupply, 'brainReceiptFor').mockImplementation(async (...args) => {
        calls.push({ who: args[0].who, what: args[0].what });
        const res = await original(...args);
        if (res.ok) issuedIds.push(res.receipt.id);
        return res;
      });
      try {
        // Case 1: Shipped drill entry issues exactly one receipt at the supply boundary and writes one matching ledger row.
        const drillRoot = join(ctx.universeRoot, 'drill');
        const repaired = await runDrill(once, 'doctor.batch-brain-unleased', { universe: 'sim', root: drillRoot, now });
        ctx.recorder.event('supply.drill', { verdict: repaired.verdict, calls: calls.length, issued: issuedIds.length });
        if (repaired.verdict !== 'PASS' || !repaired.memoryUpdated) {
          return simWorldFailure('Drill did not pass and update memory', JSON.stringify(repaired));
        }
        if (calls.length !== 1 || issuedIds.length !== 1) {
          return simWorldFailure(
            `Expected 1 supply call and 1 issued receipt in drill, got calls=${calls.length} issued=${issuedIds.length}`,
            JSON.stringify({ calls, issuedIds }),
          );
        }
        const drillRows = readFileSync(join(drillRoot, 'immune', 'batch-brain.jsonl'), 'utf8').trim().split('\n');
        const drillReceipt = JSON.parse(drillRows[0]!) as { receipt?: string };
        if (drillRows.length !== 1 || drillReceipt.receipt !== issuedIds[0]) {
          return simWorldFailure('Drill ledger row mismatch', JSON.stringify({ drillRows, issuedIds }));
        }

        // Case 2: Repeated ticks on the same injection must not re-call supply or issue a second receipt.
        calls.length = 0;
        issuedIds.length = 0;
        const reentryRoot = join(ctx.universeRoot, 'reentry');
        const door = await batchBrainDoor(reentryRoot, {}, now);
        const tick1 = await door.tick(1, new Date(now.getTime() + 60_000));
        const tick2 = await door.tick(2, new Date(now.getTime() + 120_000));
        door.rollback();
        ctx.recorder.event('supply.reentry', { calls: calls.length, issued: issuedIds.length, tick1: tick1.healed, tick2: tick2.healed });
        if (calls.length !== 1 || issuedIds.length !== 1) {
          return simWorldFailure(
            `Duplicate supply issuance on repeated ticks: calls=${calls.length} issued=${issuedIds.length}`,
            JSON.stringify({ calls, issuedIds, tick1, tick2 }),
          );
        }
        const note1 = JSON.parse(tick1.note) as { supplyCalls: number; receiptCount: number; receiptId: string | null };
        const note2 = JSON.parse(tick2.note) as { supplyCalls: number; receiptCount: number; receiptId: string | null };
        if (tick1.healed !== 'GUARDIAN' || tick2.healed !== null || note1.supplyCalls !== 1 || note2.supplyCalls !== 1 || note2.receiptCount !== 1) {
          return simWorldFailure('Unexpected tick state after single issuance', JSON.stringify({ note1, note2, tick1, tick2 }));
        }
        const reentryRows = readFileSync(join(reentryRoot, 'immune', 'batch-brain.jsonl'), 'utf8').trim().split('\n');
        if (reentryRows.length !== 1) {
          return simWorldFailure(`Expected 1 ledger row on reentry, got ${reentryRows.length}`, JSON.stringify(reentryRows));
        }

        // Case 3: Exhausted supply stays refused with 1 supply attempt and 0 issued receipts.
        calls.length = 0;
        issuedIds.length = 0;
        const refused = await runDrill(once, 'doctor.batch-brain-unleased', {
          universe: 'sim', root: join(ctx.universeRoot, 'exhausted'), now, overrides: { exhausted: true },
        });
        ctx.recorder.event('supply.exhausted', { verdict: refused.verdict, reason: refused.reason, calls: calls.length, issued: issuedIds.length });
        if (refused.verdict !== 'FAIL' || refused.reason !== 'detected-not-healed' || refused.memoryUpdated) {
          return simWorldFailure('Exhausted supply was falsely healed', JSON.stringify(refused));
        }
        if (calls.length !== once.policy.maxTicks || issuedIds.length !== 0) {
          return simWorldFailure(
            `Expected ${once.policy.maxTicks} supply attempts and 0 issued receipts when exhausted, got calls=${calls.length} issued=${issuedIds.length}`,
            JSON.stringify({ calls, issuedIds }),
          );
        }

        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, calls: 3, hints: 0 });
        return { ok: true };
      } finally {
        spy.mockRestore();
      }
    },
  },
];
