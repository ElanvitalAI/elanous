// Synthetic guardian tick over an isolated registry; no real hosts or network probes.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { hostObservation, liveHostHealthTick, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export function exercise(root: string) {
  const ledgerPath = join(root, 'events.jsonl');
  const base = Date.now();
  const at = (s: number) => new Date(base + 1000 * s);
  const add = (host: string, health: string, reason: string, addTags: string[] = []) => {
    const result = writeHost({ op: 'add', host, by: 'GUARDIAN', health, reason, addTags }, { ledgerPath, now: at(0) });
    if (result.result !== 'applied') throw new Error(`fixture ${host}: ${result.result}`);
  };
  add('worker', 'ready', 'fixture');
  add('headquarters', 'ready', 'fixture');
  recordWorldEvents([{ event: 'world-actor', at: at(0).toISOString(), by: 'GUARDIAN',
    actor: { id: 'host:headquarters', kind: 'host', mode: 'owner', meta: { hq: true } } }], ledgerPath);
  add('maintenance', 'down', 'maintenance');
  add('standby', 'down', 'fixture', ['lifecycle:standby']);
  const probes: string[] = [];
  const tick = (s: number) => liveHostHealthTick(at(s), { ledgerPath, stateRoot: root, leases: [], probe: h => { probes.push(h); return []; } });
  const row = (host: string, s: number) => hostRowOf(foldWorld(readResourceLedger(ledgerPath), at(s)).actors, host);
  const record = (hosts: string[], times: number[], ok: boolean) => {
    const rows = hosts.flatMap(host => times.flatMap(s => (ok ? ['ssh', 'tailnet'] as const : ['ssh'] as const).map(signal =>
      hostObservation({ host, signal, ok, source: 'synthetic', at: at(s).toISOString(), ...(ok ? {} : { rc: 255 }) }))));
    if (!recordHostObservations(rows, ledgerPath)) throw new Error('observation write failed');
  };
  record(['worker', 'headquarters'], [1, 12, 23], false);
  const down = tick(25);
  const afterDown = { worker: row('worker', 25)?.health, headquarters: row('headquarters', 25)?.health, standby: row('standby', 25)?.health };
  record(['worker', 'maintenance'], [28, 29], true);
  const recovered = tick(30);
  const afterRecovery = { worker: row('worker', 30)?.health, maintenance: row('maintenance', 30)?.health };
  return { down: down.applied.map(t => `${t.host}:${t.to}`), held: down.held.map(h => h.host), afterDown,
    recovered: recovered.applied.map(t => `${t.host}:${t.to}`), recoveryHeld: recovered.held.map(h => h.host), afterRecovery, probes };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-49839-PROOF',
  title: 'Guardian reconciles transport health without lifting maintenance or downing HQ and standby',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'rebuild-49839-'));
    try {
      const result = exercise(root);
      const ok = result.down.includes('worker:down') && result.held.includes('headquarters')
        && result.afterDown.worker === 'down' && result.afterDown.headquarters === 'ready' && result.afterDown.standby === 'standby'
        && result.recovered.includes('worker:ready') && result.recoveryHeld.includes('maintenance')
        && result.afterRecovery.worker === 'ready' && result.afterRecovery.maintenance === 'down'
        && !result.probes.includes('headquarters') && !result.probes.includes('standby');
      return ok ? { ok: true } : { ok: false, reason: 'host liveness reconciliation', diff: JSON.stringify(result) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
