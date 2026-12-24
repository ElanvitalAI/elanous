// TERMINAL-LIST-KEEPS-LAST-ADDRESS (CEO 12-24) — listing terminals does not hold every row about every host.
//
// S: the list asks the world ledger for the address of each host's els and kept all its world-actor rows: 180,000 rows, about
//    120 MB in every process and nexus thread that lists terminals on HQ.
// Q: is the same address found when only the last row that gives one is held?
// A: a ledger where hosts write their load again and again gives the same hosts as before, a later address is seen, a rewritten
//    ledger is read again, and the heap kept after the read is a small share of the ledger's size.
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heapStats } from 'bun:jsc';
import { deriveHostsFromWorldLedger } from '../../../els/hosts.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetLedgerKindCache } from '../../../resource-ledger/kind-reader.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ROWS = 30_000; // 출처: TERMINAL-LIST-KEEPS-LAST-ADDRESS large enough that keeping the rows is far above collector noise
const SHARE = 0.2; // 출처: LEDGER-KIND-READER heap kept over ledger bytes (keeping every row gives more than half)
const START = Date.parse('2026-12-24T00:00:00.000Z');
const HOSTS = ['node-a', 'node-b'];
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const row = (i: number, host: string, meta: Record<string, unknown>): string => `${JSON.stringify({ event: 'world-actor', at: new Date(START + i).toISOString(), by: 'GUARDIAN',
  actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, registered: true, owner: 'GUARDIAN', meta: { tags: ['role:els'], registryState: 'active', registryHealth: 'ready', ...meta } } })}\n`;
async function heldBytes(): Promise<number> {
  for (let i = 0; i < 3; i++) { Bun.gc(true); await Bun.sleep(0); }
  return heapStats().heapSize;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-LIST-KEEPS-LAST-ADDRESS',
  title: 'Listing terminals keeps the last address of each host, not every row about it',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'terminal-list'); const ledgerPath = join(stateRoot, 'resource-ledger', 'events.jsonl');
    mkdirSync(join(stateRoot, 'resource-ledger'), { recursive: true });
    for (const host of HOSTS) writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'els host', addTags: ['role:els'] }, { ledgerPath });
    const base = readFileSync(ledgerPath, 'utf8');
    const address = (n: number): string => `http://127.0.0.1:${8800 + n}`;
    const hosts = (): string => { resetResourceFactsCache(); return deriveHostsFromWorldLedger({ stateRoot, ledgerPath, selfHost: 'self-hq' }).hosts.map(h => `${h.name} ${h.baseUrl}`).sort().join(' · '); };
    const load = (from: number): string => Array.from({ length: ROWS }, (_, i) => row(from + i, HOSTS[i % HOSTS.length]!, { load1: i, diskFreeMb: i * 3, capacity: { cpu: i, mem: i } })).join('');
    resetLedgerKindCache();
    try {
      writeFileSync(ledgerPath, base + row(1, 'node-a', { elsBaseUrl: address(1) }) + row(2, 'node-b', { elsBaseUrl: address(2) }));
      if (hosts() !== `node-a ${address(1)} · node-b ${address(2)}`) return fail('first-address', hosts());
      ctx.recorder.step('many-load-rows');
      const start = await heldBytes();
      appendFileSync(ledgerPath, load(10));
      if (hosts() !== `node-a ${address(1)} · node-b ${address(2)}`) return fail('address-lost-behind-load-rows', hosts());
      const size = statSync(ledgerPath).size; const kept = await heldBytes() - start;
      if (kept > size * SHARE) return fail('rows-held', `the list keeps ${Math.round(kept / 1024)} KiB of heap for a ${Math.round(size / 1024)} KiB ledger (limit ${SHARE})`);
      ctx.recorder.step('later-address');
      appendFileSync(ledgerPath, row(ROWS + 20, 'node-a', { elsBaseUrl: address(3) }) + row(ROWS + 21, 'node-a', { load1: 1 }));
      if (hosts() !== `node-a ${address(3)} · node-b ${address(2)}`) return fail('later-address-missed', hosts());
      ctx.recorder.step('rewritten-ledger');
      writeFileSync(ledgerPath, base + row(1, 'node-a', { elsBaseUrl: address(4) }) + row(2, 'node-b', { elsBaseUrl: address(5) }));
      if (hosts() !== `node-a ${address(4)} · node-b ${address(5)}`) return fail('old-address-after-rewrite', hosts());
      return { ok: true };
    } finally { resetLedgerKindCache(); resetResourceFactsCache(); }
  },
}];
