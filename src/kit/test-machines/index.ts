// Test machines are world actors, never host/vm actors. A reservation decision and
// its expiry are appended under the resource ledger's existing decision lock.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { join } from 'node:path';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { recordWorldEvents, recordWorldEventsWith, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { readWorldView } from '../../resource-ledger/room-view.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import type { WorldActor, WorldKind } from '../../resource-ledger/world-types.js';

type Entry = { ssh?: string; prlctl?: string; mcp?: string };
export interface TestMachine {
  id: string; kind: string; processor: string; carrier?: string; entry: Entry;
  purposes: string[]; snapshot: string; owner: string; cloud?: boolean; personal?: boolean; lookOnly?: boolean;
}
type Observation = { reachable: boolean; vms?: string[] };
type Gap = { code: string; owner: string; subject: string };
type Ask = { kind: string; id?: string; processor?: string; purpose: string; asker: string; realX64?: boolean };
type Lease = { asker: string; until: string };
const idFor = (id: string) => `test-machine:${id}`;
const isText = (x: unknown): x is string => typeof x === 'string' && !!x.trim();
function valid(x: unknown): x is TestMachine {
  if (!x || typeof x !== 'object') return false;
  const r = x as TestMachine;
  return isText(r.id) && isText(r.kind) && isText(r.processor) && isText(r.owner) && isText(r.snapshot)
    && Array.isArray(r.purposes) && r.purposes.length > 0 && r.purposes.every(isText)
    && !!r.entry && [r.entry.ssh, r.entry.prlctl, r.entry.mcp].filter(isText).length === 1
    && (!r.entry.prlctl || isText(r.carrier)) && (!r.carrier || isText(r.carrier))
    && [r.cloud, r.personal, r.lookOnly].every(v => v === undefined || typeof v === 'boolean');
}
function policy() {
  const p = parse(readFileSync(join(runtimeRoot(), 'graphs/policies/host-registry.yaml'), 'utf8')).test_machines;
  if (!Number.isFinite(p?.lease_minutes) || p.lease_minutes <= 0 || !Number.isFinite(p.observation_fresh_minutes) || p.observation_fresh_minutes <= 0 || !isText(p.gap_owner)) throw new Error('invalid test machine policy');
  return { leaseMs: p.lease_minutes * 60_000, freshMs: p.observation_fresh_minutes * 60_000, owner: p.gap_owner as string };
}
function machine(a: WorldActor): TestMachine | null {
  const r = a.meta.testMachine;
  return a.kind === 'test-machine' && a.registered && a.declaredState === 'live' && valid(r) ? r : null;
}
function available(a: WorldActor, now: Date, freshMs: number): boolean {
  const row = machine(a); const lease = a.meta.testMachineLease as Lease | undefined;
  const seen = Date.parse(String(a.meta.testMachineLastSeen ?? ''));
  return !!row && !row.personal && !row.lookOnly && a.meta.testMachineSeen === true
    && Number.isFinite(seen) && +now >= seen && +now - seen <= freshMs
    && (!lease || (Number.isFinite(Date.parse(lease.until)) && Date.parse(lease.until) <= +now));
}
export function openTestMachines(opts: { root: string; now?: Date; clock?: () => Date }) {
  const path = resourceLedgerPath(opts.root), clock = opts.clock ?? (() => opts.now ?? new Date()), settings = policy();
  const actors = () => readWorldView(path, clock()).actors;
  return {
    importFile(file: string): void {
      const rows: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(rows) || !rows.every(valid) || new Set(rows.map(r => r.id)).size !== rows.length) throw new Error('invalid test machine list');
      const at = clock().toISOString();
      recordWorldEvents(rows.map(row => ({ event: 'world-actor' as const, at, by: 'GUARDIAN', actor: {
        id: idFor(row.id), kind: 'test-machine' as WorldKind, mode: 'owner' as const, registered: true,
        owner: row.owner, purpose: row.purposes.join(', '), host: row.carrier ?? null, meta: { testMachine: row },
      } })), path);
    },
    list(): TestMachine[] { return actors().flatMap(a => { const r = machine(a); return r ? [r] : []; }); },
    free(id: string): boolean { const actor = actors().find(a => a.id === idFor(id)); return !!actor && available(actor, clock(), settings.freshMs); },
    round(observations: Record<string, Observation>, needed: string[]): Gap[] {
      const before = actors(), rows = before.flatMap(a => { const r = machine(a); return r ? [r] : []; });
      const at = clock().toISOString();
      const updates = rows.filter(r => !r.personal).map(r => {
        const probe = observations[r.carrier ?? r.id];
        const seen = !!probe?.reachable && (!r.entry.prlctl || !!probe.vms?.includes(r.entry.prlctl));
        return { event: 'world-actor' as const, at, by: 'GUARDIAN', actor: { id: idFor(r.id), kind: 'test-machine' as const,
          mode: 'discover' as const, meta: { testMachineSeen: seen, ...(seen ? { testMachineLastSeen: at } : {}) } } };
      });
      recordWorldEvents(updates, path);
      const gaps: Gap[] = [];
      for (const r of rows.filter(r => !r.personal)) {
        const probe = observations[r.carrier ?? r.id];
        if (!probe?.reachable || (r.entry.prlctl && !probe.vms?.includes(r.entry.prlctl))) gaps.push({ code: 'not-seen', owner: r.owner, subject: r.id });
      }
      for (const [carrier, probe] of Object.entries(observations)) if (probe.reachable) {
        for (const vm of new Set(probe.vms ?? [])) if (!rows.some(r => r.carrier === carrier && r.entry.prlctl === vm))
          gaps.push({ code: 'unregistered-vm', owner: settings.owner, subject: `${carrier}: ${vm}` });
      }
      const updated = actors();
      for (const kind of new Set(needed)) if (!updated.some(a => machine(a)?.kind === kind && available(a, clock(), settings.freshMs)))
        gaps.push({ code: 'no-free-kind', owner: settings.owner, subject: kind });
      return gaps;
    },
    acquire(ask: Ask): { row: TestMachine; reason: string; lease: Lease } | null {
      if (!isText(ask.kind) || !isText(ask.purpose) || !isText(ask.asker)) throw new Error('kind, purpose and asker required');
      const now = clock(); let answer: { row: TestMachine; reason: string; lease: Lease } | null = null;
      recordWorldEventsWith(path, events => {
        const candidates = foldWorld(events, now).actors.filter(a => {
          const r = machine(a);
          return r && available(a, now, settings.freshMs) && (!ask.id || r.id === ask.id) && r.kind === ask.kind && r.purposes.includes(ask.purpose)
            && (!ask.processor || r.processor === ask.processor) && (!ask.realX64 || (r.cloud === true && r.processor === 'x64'))
            && (!r.cloud || (ask.realX64 === true && ask.processor === 'x64'));
        }).sort((a, b) => Number(!machine(a)!.entry.prlctl) - Number(!machine(b)!.entry.prlctl) || a.id.localeCompare(b.id));
        const a = candidates[0]; if (!a) return [];
        const row = machine(a)!; const lease = { asker: ask.asker, until: new Date(+now + settings.leaseMs).toISOString() };
        answer = { row, lease, reason: row.cloud ? 'Cloud selected because real x64 was explicitly requested.' : 'Available test machine; Parallels preferred.' };
        return [{ event: 'world-actor', at: now.toISOString(), by: 'GUARDIAN', actor: { id: a.id, kind: 'test-machine', mode: 'discover', meta: { testMachineLease: lease } } }];
      });
      return answer;
    },
    release(id: string, asker?: string): boolean {
      const now = clock(); let released = false;
      recordWorldEventsWith(path, events => {
        const actor = foldWorld(events, now).actors.find(a => a.id === idFor(id));
        const row = actor && machine(actor); const lease = actor?.meta.testMachineLease as Lease | undefined;
        if (!row || (asker && lease?.asker && lease.asker !== asker)) return [];
        released = !!lease;
        if (!released) return [];
        return [{ event: 'world-actor' as const, at: now.toISOString(), by: 'GUARDIAN', actor: { id: idFor(id), kind: 'test-machine' as const, mode: 'discover' as const, meta: { testMachineLease: null } } }];
      });
      return released;
    },
  };
}
