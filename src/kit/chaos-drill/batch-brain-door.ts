// Exercise the fleet CLI's live supply entry point; only the provider transport is synthetic.
// Observation: drill ledger + receipt. Decision: supply-contracts ladder and tool ping.
// Recovery: one replacement receipt; exhausted supply stays detected, never healed.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as brainSupply from '../brain-supply/index.js';
import type { DoorFactory } from './doors.js';

export const batchBrainDoor: DoorFactory = async (root, inject, t0) => {
  const contract = brainSupply.loadSupplyContract();
  const shape = contract.defaultShape;
  const names = contract.shapes[shape]!.ladder;
  const brains = new Map(names.map(name => [name, { name, model: name, billing: 'subscription' } satisfies brainSupply.BrainEntry]));
  const memory = join(root, 'immune', 'batch-brain.jsonl');
  let issuedReceipt: brainSupply.BrainReceipt | null = null;
  let supplyCalls = 0;
  let receiptCount = 0;
  return {
    memoryFiles: [memory],
    async tick(_tick, now) {
      if (issuedReceipt !== null) {
        return {
          detected: null,
          healed: null,
          note: JSON.stringify({
            supplyCalls,
            receiptCount,
            pings: [],
            supplied: true,
            alreadySupplied: true,
            receiptId: issuedReceipt.id,
            attempts: issuedReceipt.attempts,
          }),
        };
      }
      const pings: string[] = [];
      supplyCalls++;
      const result = await brainSupply.brainReceiptFor({ who: 'fleet-batch', what: 'chaos-unleased', shape, how_many: 1 }, contract, {
        resolve: name => brains.get(name) ?? null,
        seed: brain => ({ ELANOUS_LLM_MODEL: brain.model }),
        now: () => now.getTime(),
        ping: async brain => {
          pings.push(brain.name);
          const ok = inject.exhausted !== true && brain.name !== names[0];
          return { ok, toolCalls: ok ? 1 : 0, reason: ok ? undefined : 'synthetic missing brain lease' };
        },
      }, null);
      const healed = result.ok && result.receipt.attempts.some(a => !a.ok)
        && result.receipt.attempts.some(a => a.ok && a.toolCalls > 0);
      if (result.ok) {
        issuedReceipt = result.receipt;
        receiptCount++;
        if (healed) {
          mkdirSync(join(root, 'immune'), { recursive: true });
          appendFileSync(memory, JSON.stringify({
            antigen: 'fleet.batch-brain-unleased',
            at: now.toISOString(),
            injectedAt: t0.toISOString(),
            receipt: result.receipt.id,
            attempts: result.receipt.attempts,
          }) + '\n');
        }
      }
      return {
        detected: pings.length ? 'GUARDIAN' : null,
        healed: healed ? 'GUARDIAN' : null,
        note: JSON.stringify({
          supplyCalls,
          receiptCount,
          pings,
          supplied: result.ok,
          receiptId: result.ok ? result.receipt.id : null,
          attempts: result.ok ? result.receipt.attempts : result.attempts,
        }),
      };
    },
    rollback() { /* Provider fault is in-memory; retain only the treatment receipt. */ },
  };
};
