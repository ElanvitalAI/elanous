// The installed guardian tick with a fake network and an isolated real lease ledger.
import { join } from 'node:path';
import { hostObservation, liveHostHealthTick, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-HEALTH-ONE-WRITER-GUARDIAN',
  title: 'Guardian alone converges host health from shared observations',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'host-health.jsonl');
    const base = Date.now();
    const at = (n: number) => new Date(base + n * 1000);
    const added = writeHost({ op: 'add', host: 'sim-vm', kind: 'vm', by: 'GUARDIAN', reason: 'fixture', health: 'ready' }, { ledgerPath: ledger });
    const recorded = recordHostObservations([-3, -2, -1].map(n => hostObservation({ host: 'sim-vm', signal: 'push', ok: false, rc: 128, source: 'gate-desk', at: at(n).toISOString() })), ledger);
    const row = () => foldWorld(readResourceLedger(ledger), new Date()).actors.find(a => a.id === 'vm:sim-vm' || a.id === 'host:sim-vm')?.meta;
    const rx = () => readResourceLedger(ledger).filter(e => e.event === 'world-host-cognition').map(e => ({ result: e.result, by: e.by }));
    liveHostHealthTick(at(0), { ledgerPath: ledger, stateRoot: ctx.universeRoot, probe: () => [] });
    const down = { health: row()?.registryHealth, by: row()?.registryBy, rx: rx() };
    let tick = 1;
    const probe = (host: string) => (['tailnet', 'ssh'] as const).map(signal => hostObservation({ host, signal, ok: true, source: 'guardian:self-probe', by: 'GUARDIAN', at: at(tick).toISOString() }));
    liveHostHealthTick(at(tick), { ledgerPath: ledger, stateRoot: ctx.universeRoot, probe });
    const first = row()?.registryHealth;
    tick = 2;
    liveHostHealthTick(at(tick), { ledgerPath: ledger, stateRoot: ctx.universeRoot, probe });
    const ready = { health: row()?.registryHealth, by: row()?.registryBy, rx: rx() };
    // An already-down VM with a person's transport reason, as in the installed fleet.
    const other = join(ctx.universeRoot, 'held-host.jsonl');
    const held = writeHost({ op: 'add', host: 'sim-aws', kind: 'vm', by: 'GUARDIAN', reason: 'person: ssh and tailnet unavailable', health: 'down' }, { ledgerPath: other });
    tick = 3;
    liveHostHealthTick(at(tick), { ledgerPath: other, stateRoot: ctx.universeRoot, probe });
    const heldRow = () => foldWorld(readResourceLedger(other), new Date()).actors.find(a => a.id === 'vm:sim-aws')?.meta;
    const heldFirst = heldRow()?.registryHealth;
    tick = 4;
    liveHostHealthTick(at(tick), { ledgerPath: other, stateRoot: ctx.universeRoot, probe });
    const heldReady = { health: heldRow()?.registryHealth, by: heldRow()?.registryBy };
    const observed = { added: added.result, recorded, down, first, ready, held: held.result, heldFirst, heldReady };
    const expected = { added: 'applied', recorded: true, down: { health: 'down', by: 'GUARDIAN', rx: [{ result: 'acted', by: 'GUARDIAN' }] }, first: 'down', ready: { health: 'ready', by: 'GUARDIAN', rx: [{ result: 'acted', by: 'GUARDIAN' }, { result: 'acted', by: 'GUARDIAN' }] }, held: 'applied', heldFirst: 'down', heldReady: { health: 'ready', by: 'GUARDIAN' } };
    ctx.recorder.event('host-health', observed);
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
