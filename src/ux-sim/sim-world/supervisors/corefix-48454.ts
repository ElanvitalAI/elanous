import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { RunTimeoutPolicy, StartRatePolicy } from '../../../loops/trigger-launch.js';
import type { SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-18T03:00:00Z');
const desk = 'gate-desk-agent', other = 'other-supervisor', capacity = 'capacity-agent';

async function replay(root: string, rate: StartRatePolicy, ids: string[], reserved: string[], load1: number): Promise<string[]> {
  const graphDir = join(root, 'graphs/triggers');
  mkdirSync(graphDir, { recursive: true });
  const stateRoot = join(root, 'state');
  const db = openTriggerRegistry(stateRoot);
  const launched: string[] = [];
  let pid = 5000;
  const policy: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 100,
    reserve: { slots: 20, graphs: reserved, lagMin: 600, shedMax: 1, cardTo: 'SIM', mode: 'partition' }, startRate: rate };
  const deps: TriggerTickDeps = { now: () => new Date(now), vars: { stateRoot, seatState: root },
    runGraph: async () => { throw new Error('unexpected in-process run'); }, postCard: async () => 'card', scheduleAction: async () => {},
    launcher: { root, timeouts: policy, start: async row => { launched.push(row.graphId); return { pid: pid++, pidStartedAt: new Date(now).toISOString() }; },
      alive: () => true, stop: () => 'stopped', load: () => ({ load1, ncpu: 1 }) } };
  try {
    for (const id of ids) {
      writeFileSync(join(graphDir, `${id}.yaml`), `graph_id: ${id}\n`);
      const decl: TriggerDecl = { graphId: id, file: `graphs/triggers/${id}.yaml`, owner: 'SIM', cron: '*/2 * * * *', timeZone: 'UTC',
        goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${id}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 };
      registerTrigger(db, decl, { now: new Date(now - 60_000) });
    }
    for (const id of ids) await tickTriggers(db, deps, { only: id });
    return launched;
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48454', title: 'Priority and capacity starts respect their shares and the total',
  async run(ctx) {
    const base = { windowSec: 120, max: 4, supervisorMax: 1, partition: true, priorityReserve: [desk] };
    const single = await replay(join(ctx.universeRoot, 'single'), base, [desk, other], [desk, other], 0);
    const shed = await replay(join(ctx.universeRoot, 'shed'), { ...base, shed: { load1PerCore: 1, max: 3 } }, [desk, other], [desk, other], 2);
    const overlap = await replay(join(ctx.universeRoot, 'overlap'), { ...base, max: 5, supervisorMax: 2, capacityReserve: [capacity] }, [capacity, other, desk], [capacity, other, desk], 0);
    const capIds = ['cap-1', 'cap-2', 'cap-3'];
    const full = await replay(join(ctx.universeRoot, 'full'), { ...base, max: 3, supervisorMax: 2, capacityReserve: capIds }, [...capIds, desk], [desk], 0);
    const checks: [string, string[], string[]][] = [
      ['single', [desk], single], ['shed', [desk], shed], ['overlap', [capacity, other, desk], overlap], ['total', capIds, full],
    ];
    const failed = ['C1', 'E1', 'U1'].flatMap(row => checks
      .filter(([, expected, seen]) => JSON.stringify(expected) !== JSON.stringify(seen))
      .map(([part, expected, seen]) => `${row}-${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}.`));
    ctx.recorder.event('corefix-48454', { single, shed, overlap, full });
    return failed.length ? { ok: false, diff: failed.join('\u2028') } : { ok: true };
  },
}];
