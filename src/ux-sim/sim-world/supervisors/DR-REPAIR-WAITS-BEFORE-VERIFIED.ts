import { join } from 'node:path';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadBoardPolicy } from '../../../kit/res-organs/situation-board-live.js';
import type { DrIn } from '../../../kit/res-organs/situation-board.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../scenario.js';

const scene: SimWorldScenario = {
  id: 'DR-REPAIR-WAITS-BEFORE-VERIFIED',
  title: 'DR repair waits for the longer deadline on the real pulse',
  async run(ctx) {
    const errors: string[] = [];
    const check = (part: string, label: string, expected: unknown, observed: unknown) => {
      if (expected !== observed) errors.push(`${part}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    for (const c of [
      { name: 'deadline-longer', remeasure: 5, part: 'C1' },
      { name: 'remeasure-longer', remeasure: 30, part: 'C1' },
      { name: 'old-receipt', remeasure: 5, part: 'E1' },
      { name: 'failed-receipt', remeasure: 5, part: 'E1' },
      { name: 'missing-receipt', remeasure: 5, part: 'E1' },
    ]) {
      try {
        const root = join(ctx.universeRoot, c.name);
        const graph = 'hq-backup-chain-tail';
        const policy = { ...loadBoardPolicy(), remeasureMin: c.remeasure };
        const start = Date.parse('2026-12-19T00:00:00Z');
        const registry = <T>(fn: (db: ReturnType<typeof openTriggerRegistry>) => T): T => {
          const db = openTriggerRegistry(root);
          try { return fn(db); } finally { db.close(); }
        };
        registry(db => {
          registerTrigger(db, readTriggerDecl(`graphs/triggers/${graph}.yaml`, process.cwd()));
          setTriggerStage(db, graph, 'live');
        });
        const status = () => registry(db => (db.query('SELECT status FROM guardian_dr_repairs WHERE graph = ? ORDER BY at DESC LIMIT 1').get(graph) as { status: string } | null)?.status ?? 'missing');
        const tick = (minutes: number, sample: DrIn) => {
          const now = new Date(start + minutes * 60_000);
          const memory = fileMemory(root, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
          memory.setLevel('L1', 'OP', 'DR wait scene', now);
          return runResidentPulse({ stateRoot: root, now, memory, probes: () => [], fuelSnapshot: () => null,
            refreshFuel() {}, credentials: () => [], scanSecrets: () => [], supervisors: () => [], beat() {},
            heavy: () => { throw new Error('no heavy view'); }, post: () => 1,
            situation: () => ({ policy, input: { nowMs: now.getTime(), hosts: [], lanes: [], freezes: [], spots: [],
              llm: [], mail: [], dr: [sample], ruleValues: {}, seen: {} } }),
          }).elan?.situation;
        };
        const red: DrIn = { id: 'backup-rpo', status: 'measured', at: '2026-12-15T00:00:00Z', since: '2026-12-15T00:00:00Z', ok: false };
        const first = tick(0, red);
        check('U1', `${c.name} real pulse queued repair`, true, first?.ladder.some(line => line.includes(`${graph} queued`)) ?? false);
        check(c.part, `${c.name} starts pending`, 'pending', status());
        const sample: DrIn = { ...red, ok: c.name !== 'failed-receipt', at: new Date(start + 17_000).toISOString(),
          receiptAt: c.name === 'missing-receipt' ? undefined : new Date(start + (c.name === 'old-receipt' ? -60_000 : 60_000)).toISOString() };
        const early = tick(2, sample);
        check(c.part, `${c.name} at minute 2`, 'pending', status());
        if (c.part === 'C1') check('U1', `${c.name} next real pulse awaits fresh success`, true, early?.ladder.some(line => line.includes(`${graph} awaiting ledger`)) ?? false);
        const limit = Math.max(c.remeasure, 15);
        tick(limit - 1, sample);
        check(c.part, `${c.name} before minute ${limit}`, 'pending', status());
        const last = tick(limit, sample);
        const good = c.part === 'C1';
        check(c.part, `${c.name} at minute ${limit}`, good ? 'verified' : 'failed', status());
        if (good) {
          check('E1', `${c.name} fresh success at minute ${limit}`, 'verified', status());
          check('U1', `${c.name} real pulse reports verification`, true, last?.ladder.some(line => line.includes(`${graph} verified ledger`)) ?? false);
        }
      } catch (error) {
        errors.push(`${c.part}: ${c.name} expected the real pulse to run, observed ${String(error).replace(/[\r\n\u2028]+/g, ' ')}`);
      }
    }
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scene, { ...scene, id: 'GREEN-DR-REPAIR-WAITS-BEFORE-VERIFIED' }];
