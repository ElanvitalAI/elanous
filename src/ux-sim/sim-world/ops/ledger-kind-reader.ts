// LEDGER-KIND-READER (OP 12-23) — a chat turn that asks for the LLM policy rows does not hold the whole resource ledger.
//
// S: each chat child parsed and kept every ledger row to answer from a handful of policy rows (≈ 330 MB of heap for a 540k-row ledger).
// Q: is the same answer given without keeping the other rows?
// A: a synthetic ledger with a few policy rows is read through the chat's own path; the answer equals the full reader's, a row
//    written later is seen, and the heap in use after a collection grows by a small share of the ledger's size.
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heapStats } from 'bun:jsc';
import { LEDGER_TTL_MS, readLocalLlmPolicyEvents, resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { resetLedgerKindCache } from '../../../resource-ledger/kind-reader.js';
import { readResourceLedger, resetResourceLedgerCache } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ROWS = 60_000; // 출처: LEDGER-KIND-READER large enough that keeping the rows is far above collector noise
const SHARE = 0.2; // 출처: LEDGER-KIND-READER heap kept over ledger bytes (keeping every row gave more than 1)
const START = Date.parse('2026-12-23T00:00:00.000Z');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const at = (i: number): string => new Date(START + i).toISOString();
const other = (i: number): string => `${JSON.stringify({ event: 'lease-heartbeat', at: at(i), id: `lease-${i}`, heartbeatAt: at(i) })}\n`;
const policy = (i: number): string => `${JSON.stringify({ event: 'llm-override', at: at(i), by: 'OP', op: 'clear', id: `ovr-${i}`, why: 'sim' })}\n`;
async function heldBytes(): Promise<number> {
  for (let i = 0; i < 3; i++) { Bun.gc(true); await Bun.sleep(0); }
  return heapStats().heapSize;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-KIND-READER',
  title: 'A chat turn reads the LLM policy rows without holding the rest of the resource ledger',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'events.jsonl');
    writeFileSync(path, Array.from({ length: ROWS }, (_, i) => i % (ROWS / 5) === 0 ? policy(i) : other(i)).join(''));
    const before = process.env.RESOURCE_FACTS_LEDGER;
    process.env.RESOURCE_FACTS_LEDGER = path;
    const reset = (): void => { resetLlmDecisionCache(); resetResourceLedgerCache(); resetLedgerKindCache(); };
    reset();
    try {
      ctx.recorder.step('first-read');
      const start = await heldBytes();
      const got = readLocalLlmPolicyEvents(START);
      if (got.warning) return fail('read', got.warning);
      const kept = await heldBytes() - start;
      const size = statSync(path).size;
      if (kept > size * SHARE) return fail('ledger-held', `the read keeps ${Math.round(kept / 1024)} KiB of heap for a ${Math.round(size / 1024)} KiB ledger (limit ${SHARE})`);
      const wanted = (): string => JSON.stringify(readResourceLedger(path).filter(e => e.event === 'llm-override' || e.event === 'llm-state'));
      if (JSON.stringify(got.events) !== wanted()) return fail('rows-differ', `${got.events.length} rows are not the full reader's`);
      ctx.recorder.step('later-row-seen');
      appendFileSync(path, other(ROWS) + policy(ROWS + 1));
      const later = readLocalLlmPolicyEvents(START + LEDGER_TTL_MS + 1);
      if (later.events.length !== got.events.length + 1 || JSON.stringify(later.events) !== wanted()) return fail('later-row-missed', `${later.events.length} rows after one more was written`);
      return { ok: true };
    } finally {
      if (before === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = before;
      reset();
    }
  },
}];
