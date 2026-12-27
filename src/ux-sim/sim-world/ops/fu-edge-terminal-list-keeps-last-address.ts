// FU-EDGE-TERMINAL-LIST-KEEPS-LAST-ADDRESS — the shipped federation listing sees the latest
// els address after hosts append repeated load rows, while the ledger reader keeps one row per host.
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heapStats } from 'bun:jsc';
import { createFederation } from '../../../els/federation.js';
import { deriveHostsFromWorldLedger } from '../../../els/hosts.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetLedgerKindCache } from '../../../resource-ledger/kind-reader.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const ROWS = 30_000;
const SHARE = 0.2;
const START = Date.parse('2026-12-24T00:00:00.000Z');
const HOSTS = ['node-a', 'node-b'];
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => simWorldFailure(diff, reason);
const row = (i: number, host: string, meta: Record<string, unknown>): string => `${JSON.stringify({ event: 'world-actor', at: new Date(START + i).toISOString(), by: 'GUARDIAN',
  actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, registered: true, owner: 'GUARDIAN', meta: { tags: ['role:els'], registryState: 'active', registryHealth: 'ready', ...meta } } })}\n`;

async function heldBytes(): Promise<number> {
  for (let i = 0; i < 3; i++) { Bun.gc(true); await Bun.sleep(0); }
  return heapStats().heapSize;
}

type Listing = { hosts?: Array<{ name?: unknown; reach?: unknown }> };
type ListingRun = { registry: ReturnType<typeof deriveHostsFromWorldLedger>; listing: Listing; fetched: string[] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-TERMINAL-LIST-KEEPS-LAST-ADDRESS',
  title: "Terminal listing returns each host's latest address after repeated load updates",
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'terminal-list');
    const ledgerPath = join(stateRoot, 'resource-ledger', 'events.jsonl');
    mkdirSync(join(stateRoot, 'resource-ledger'), { recursive: true });
    for (const host of HOSTS) writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'els host', addTags: ['role:els'] }, { ledgerPath });
    const base = readFileSync(ledgerPath, 'utf8');
    const address = (n: number): string => `http://127.0.0.1:${8800 + n}`;
    const listThroughShippedEntry = async (): Promise<ListingRun | SimWorldScenarioOutcome> => {
      resetResourceFactsCache();
      const registry = deriveHostsFromWorldLedger({ stateRoot, ledgerPath, selfHost: 'self-hq' });
      const fetched: string[] = [];
      const federation = createFederation({
        localHost: 'self-hq',
        registry,
        askLocal: async () => ({ exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes: [] }) }),
        fetchJson: async (host) => { fetched.push(host.name); return { status: 200, body: { host: host.name, workspaces: [], panes: [] } }; },
      });
      const answer = await federation.list();
      if (answer.exitCode !== 0) return fail('listing-entry-failed', answer.message);
      try { return { registry, listing: JSON.parse(answer.message) as Listing, fetched }; }
      catch { return fail('listing-answer-not-json', answer.message); }
    };
    const load = (from: number): string => Array.from({ length: ROWS }, (_, i) => row(from + i, HOSTS[i % HOSTS.length]!, {
      load1: i, diskFreeMb: i * 3, capacity: { cpu: i, mem: i },
    })).join('');
    const expectedAddresses = (a: number, b: number): string => `node-a ${address(a)} · node-b ${address(b)}`;
    resetLedgerKindCache();
    try {
      writeFileSync(ledgerPath, base + row(1, 'node-a', { elsBaseUrl: address(1) }) + row(2, 'node-b', { elsBaseUrl: address(2) }));
      const first = await listThroughShippedEntry();
      if ('ok' in first) return first;
      if (first.registry.hosts.map(h => `${h.name} ${h.baseUrl}`).sort().join(' · ') !== expectedAddresses(1, 2)) {
        return fail('first-address', first.registry.hosts.map(h => `${h.name} ${h.baseUrl}`).join(' · '));
      }
      ctx.recorder.event('terminal-listing', { hosts: first.listing.hosts, addresses: expectedAddresses(1, 2) });
      ctx.recorder.step('many-load-rows');
      const start = await heldBytes();
      appendFileSync(ledgerPath, load(10));
      const afterLoad = await listThroughShippedEntry();
      if ('ok' in afterLoad) return afterLoad;
      const listedAfterLoad = afterLoad.listing.hosts?.map(h => `${h.name} ${h.reach}`).sort().join(' · ');
      if (listedAfterLoad !== 'node-a up · node-b up · self-hq local') return fail('listing-hosts-lost', listedAfterLoad ?? 'empty listing');
      if (afterLoad.fetched.sort().join(' · ') !== 'node-a · node-b') return fail('listing-entry-did-not-query-hosts', afterLoad.fetched.join(' · ') || 'no hosts queried');
      if (afterLoad.registry.hosts.map(h => `${h.name} ${h.baseUrl}`).sort().join(' · ') !== expectedAddresses(1, 2)) {
        return fail('address-lost-behind-load-rows', afterLoad.registry.hosts.map(h => `${h.name} ${h.baseUrl}`).join(' · '));
      }
      const size = statSync(ledgerPath).size;
      const kept = await heldBytes() - start;
      if (kept > size * SHARE) return fail('rows-held', `the list keeps ${Math.round(kept / 1024)} KiB of heap for a ${Math.round(size / 1024)} KiB ledger (limit ${SHARE})`);
      ctx.recorder.step('later-address');
      appendFileSync(ledgerPath, row(ROWS + 20, 'node-a', { elsBaseUrl: address(3) }) + row(ROWS + 21, 'node-a', { load1: 1 }));
      const later = await listThroughShippedEntry();
      if ('ok' in later) return later;
      if (later.registry.hosts.map(h => `${h.name} ${h.baseUrl}`).sort().join(' · ') !== expectedAddresses(3, 2)) {
        return fail('later-address-missed', later.registry.hosts.map(h => `${h.name} ${h.baseUrl}`).join(' · '));
      }
      ctx.recorder.step('rewritten-ledger');
      writeFileSync(ledgerPath, base + row(1, 'node-a', { elsBaseUrl: address(4) }) + row(2, 'node-b', { elsBaseUrl: address(5) }));
      const rewritten = await listThroughShippedEntry();
      if ('ok' in rewritten) return rewritten;
      if (rewritten.registry.hosts.map(h => `${h.name} ${h.baseUrl}`).sort().join(' · ') !== expectedAddresses(4, 5)) {
        return fail('old-address-after-rewrite', rewritten.registry.hosts.map(h => `${h.name} ${h.baseUrl}`).join(' · '));
      }
      return { ok: true };
    } finally { resetLedgerKindCache(); resetResourceFactsCache(); }
  },
}];
