// LEDGER-SNAPSHOT-CHAIN-LEAK (OP 12-23) — a chat child that lives for hours keeps one copy of the resource ledger, not every copy.
//
// S: a hand's chat child reads the ledger's LLM policy rows for each call (kit/resource-facts/llm-decide · cached 30 s) through the
//    shared reader; other processes append to the ledger all the time (minim5: 557k rows).
// C: 12-23 the children on minim5 held 7–9 GB after 3–5 h and filled the swap: each grown snapshot kept a link to the one before it,
//    so every copy of the row list stayed alive (measured: 477 MB before, 7.9 GB after 200 reads of a 550k-row ledger).
// Q: after a conversation of the same length, is the memory still that of one read?
// A: a synthetic ledger grows by one row between 200 reads of the chat's own path (the clock moves past the cache each time); after a
//    collection the heap stays near the first read's, few old snapshots are alive, and the policy answer is still right.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heapStats } from 'bun:jsc';
import { LEDGER_TTL_MS, readLocalLlmPolicyEvents, resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { readResourceLedgerShared, resetResourceLedgerCache } from '../../../resource-ledger/resource-ledger.js';
import { latestSlotCapacityPolicy, readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ROWS = 40_000; // 출처: LEDGER-SNAPSHOT-CHAIN-LEAK large enough that one kept copy per read is far above collector noise
const READS = 200; // 출처: LEDGER-SNAPSHOT-CHAIN-LEAK 200 reads at the 30 s cache = 100 minutes of conversation
const GROWTH = 1.5; // 출처: LEDGER-SNAPSHOT-CHAIN-LEAK heap after the conversation over heap after its first read (the leak gave > 10)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const START = Date.parse('2026-12-23T00:00:00.000Z');
const row = (i: number): string => {
  const at = new Date(START + i).toISOString();
  return `${JSON.stringify({ event: 'lease-heartbeat', at, id: `lease-${i}`, heartbeatAt: at })}\n`;
};
/** The heap in use once everything unreachable is gone. */
async function heldBytes(): Promise<number> {
  for (let i = 0; i < 3; i++) { Bun.gc(true); await Bun.sleep(0); }
  return heapStats().heapSize;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-SNAPSHOT-CHAIN-LEAK',
  title: 'A chat child that reads the growing resource ledger for hours keeps the memory of one read',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'events.jsonl');
    writeFileSync(path, Array.from({ length: ROWS }, (_, i) => row(i)).join(''));
    const before = process.env.RESOURCE_FACTS_LEDGER;
    process.env.RESOURCE_FACTS_LEDGER = path;
    resetLlmDecisionCache(); resetResourceLedgerCache();
    try {
      const old: WeakRef<object>[] = [];
      const readAt = (read: number): string | null => {
        appendFileSync(path, row(ROWS + read));
        const got = readLocalLlmPolicyEvents(START + read * (LEDGER_TTL_MS + 1));
        const snapshot = readResourceLedgerShared(path);
        old.push(new WeakRef(snapshot));
        return got.warning ?? (snapshot.length === ROWS + read + 1 ? null : `read ${read}: ${snapshot.length} rows, want ${ROWS + read + 1}`);
      };
      ctx.recorder.step('first-read');
      const first = readAt(0);
      if (first) return fail('read', first);
      const start = await heldBytes();
      ctx.recorder.step('long-conversation');
      for (let read = 1; read <= READS; read++) {
        const wrong = readAt(read);
        if (wrong) return fail('read', wrong);
        if (read % 20 === 0) await Bun.sleep(0);
      }
      const end = await heldBytes();
      const alive = old.filter(ref => ref.deref()).length;
      if (alive > READS / 10) return fail('old-snapshots-kept', `${alive} of ${old.length} ledger snapshots are still alive after a collection`);
      if (end > start * GROWTH) return fail('memory-grew', `heap ${Math.round(start / 1024)} KiB after the first read · ${Math.round(end / 1024)} KiB after ${READS} more (limit ×${GROWTH})`);
      ctx.recorder.step('newest-row-still-read');
      const at = new Date(START).toISOString();
      appendFileSync(path, `${JSON.stringify({ event: 'llm-override', at, by: 'GUARDIAN', op: 'clear', id: 'ovr-sim', why: 'sim' })}\n`);
      const last = readLocalLlmPolicyEvents(START + (READS + 1) * (LEDGER_TTL_MS + 1));
      if (last.warning || last.events.length !== 1) return fail('policy-row-missed', `${last.events.length} policy rows · ${last.warning ?? 'no warning'}`);
      ctx.recorder.step('cached-answers-match-full-reread');
      const comparisonPath = join(ctx.universeRoot, 'comparison-events.jsonl');
      const policyLine = (id: string): string => `${JSON.stringify({
        event: 'llm-override', at: '2026-12-23T00:00:00.000Z', by: 'GUARDIAN', op: 'clear', id, why: 'sim',
      })}\n`;
      const capacityLine = (capacity: number): string => `${JSON.stringify({
        event: 'slot-capacity-policy', at: '2026-12-23T00:00:00.000Z', writer: 'RES',
        policy: { kind: 'host', host: 'sim-host', capacity },
      })}\n`;
      writeFileSync(comparisonPath, Array.from({ length: ROWS }, (_, i) => row(i)).join('')
        + policyLine('first') + capacityLine(2));
      process.env.RESOURCE_FACTS_LEDGER = comparisonPath;
      const comparisonOld: WeakRef<object>[] = [];
      let cachedPolicies = '';
      let cachedCapacity = '';
      const comparisonRead = (read: number): string | null => {
        appendFileSync(comparisonPath, read === 50 ? capacityLine(5) : read === 100 ? policyLine('second') : row(ROWS + read));
        const policies = readLocalLlmPolicyEvents(START + read * (LEDGER_TTL_MS + 1));
        const snapshot = readResourceLedgerShared(comparisonPath);
        comparisonOld.push(new WeakRef(snapshot));
        cachedPolicies = JSON.stringify(policies.events);
        cachedCapacity = JSON.stringify(latestSlotCapacityPolicy(snapshot, 'host', 'sim-host'));
        return policies.warning;
      };
      for (let read = 0; read < READS; read++) {
        const warning = comparisonRead(read);
        if (warning) return fail('comparison-read', `expected no warning; observed ${warning}`);
        if (read % 20 === 0) await Bun.sleep(0);
      }
      await heldBytes();
      const comparisonAlive = comparisonOld.filter(ref => ref.deref()).length;
      if (comparisonAlive > READS / 10)
        return fail('comparison-snapshots-kept', `expected at most ${READS / 10} snapshots alive; observed ${comparisonAlive} of ${comparisonOld.length}`);
      const full = readResourceLedger(comparisonPath);
      const fullPolicies = JSON.stringify(full.filter(event => event.event === 'llm-override' || event.event === 'llm-state'));
      const fullCapacity = JSON.stringify(latestSlotCapacityPolicy(full, 'host', 'sim-host'));
      const expectedPolicies = JSON.stringify([
        { event: 'llm-override', at: '2026-12-23T00:00:00.000Z', by: 'GUARDIAN', op: 'clear', id: 'first', why: 'sim' },
        { event: 'llm-override', at: '2026-12-23T00:00:00.000Z', by: 'GUARDIAN', op: 'clear', id: 'second', why: 'sim' },
      ]);
      const expectedCapacity = JSON.stringify({ kind: 'host', host: 'sim-host', capacity: 5 });
      if (cachedPolicies !== expectedPolicies || fullPolicies !== expectedPolicies)
        return fail('policy-reread-mismatch', `expected ${expectedPolicies}; cached ${cachedPolicies}; full reread ${fullPolicies}`);
      if (cachedCapacity !== expectedCapacity || fullCapacity !== expectedCapacity)
        return fail('capacity-reread-mismatch', `expected ${expectedCapacity}; cached ${cachedCapacity}; full reread ${fullCapacity}`);
      return { ok: true };
    } finally {
      if (before === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = before;
      resetLlmDecisionCache(); resetResourceLedgerCache();
    }
  },
}];
