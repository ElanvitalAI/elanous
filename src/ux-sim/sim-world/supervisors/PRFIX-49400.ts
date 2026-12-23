// PRFIX-49400 — host-exclude reachability hold release + confirmed world-sweep heartbeat via real kitPorts.setHealth.
import { kitPorts } from '../../../kit/homeostasis/live.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRFIX-49400',
  title: 'host-exclude reach hold releases via host-facts probe and records a confirmed world-sweep heartbeat',
  async run(ctx) {
    const host = 'sim-exclude-host';
    const path = resourceLedgerPath(ctx.universeRoot);
    const live = kitPorts(ctx.universeRoot);
    recordWorldEvents([{
      event: 'world-actor',
      at: new Date().toISOString(),
      by: 'sim',
      actor: {
        id: `host:${host}`,
        kind: 'host',
        mode: 'owner',
        registered: true,
        host,
        heartbeatSource: 'host-registry',
        slaMin: 60,
        meta: { health: 'healthy', roles: ['gate'], priority: 0, diskFreeMb: 300_000 },
      },
    }], path);

    const holdNote = 'homeostasis:host-exclude ?% (by GUARDIAN)';
    if (!live.setHealth(host, 'unhealthy', holdNote)) {
      return { ok: false, diff: 'failed to place host-exclude hold via kitPorts.setHealth' };
    }
    const actor = () => foldWorld(readResourceLedger(path), new Date()).actors.find(a => a.id === `host:${host}`);
    let state = { unreachable: { [host]: 3 }, excluded: [host] };
    const ports = {
      ...live,
      hosts: () => {
        const a = actor();
        const hold = a?.meta.maintenance as { by?: string; note?: string } | null | undefined;
        return [{
          host,
          hq: false,
          health: String(a?.meta.health ?? 'unknown'),
          note: null,
          ...(hold?.by === 'homeostasis' && typeof hold.note === 'string' ? { holdNote: hold.note } : {}),
        }];
      },
      reachable: () => true,
      card: () => {},
      readState: () => state,
      writeState: (next: typeof state) => { state = next; },
    };

    const res = runPlaybook('graphs/loop-agents/guardian/homeostasis/host-facts.yaml', 'K-GUARDIAN-DUTY-HOSTS', ports, {
      owner: 'guardian',
      duty: 'host-facts',
      by: 'GUARDIAN',
      degraded: false,
      forbidArgv: ['release', 'cut', 'push'],
    });
    const rows = readResourceLedger(path);
    const sweeps = rows.filter(r => r.event === 'world-sweep') as Array<{ beats?: Record<string, string> }>;
    const hasBeat = sweeps.some(s => typeof s.beats?.[`host:${host}`] === 'string');
    const finalActor = actor();
    const checks: ReadonlyArray<readonly [string, unknown, unknown]> = [
      ['host-facts playbook succeeded', res.failed, []],
      ['host excluded state cleared', state.excluded, []],
      ['host health restored', finalActor?.meta.health, 'healthy'],
      ['host maintenance hold cleared', finalActor?.meta.maintenance ?? null, null],
      ['confirmed world-sweep heartbeat recorded', hasBeat, true],
    ];
    for (const [check, actual, expected] of checks) {
      ctx.recorder.event('prfix-49400.check', { check, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return { ok: false, diff: `${check}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
      }
    }
    return { ok: true };
  },
}];
