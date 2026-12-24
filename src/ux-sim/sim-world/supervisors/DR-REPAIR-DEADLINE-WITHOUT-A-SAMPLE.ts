import { join } from 'node:path';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadBoardPolicy } from '../../../kit/res-organs/situation-board-live.js';
import type { DrIn } from '../../../kit/res-organs/situation-board.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../scenario.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DR-REPAIR-DEADLINE-WITHOUT-A-SAMPLE',
  title: 'Pending DR repair deadlines continue without remote readings',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, description: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: ${description}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    for (const door of [{ id: 'golden-image', graph: 'hq-golden-daily' }, { id: 'backup-rpo', graph: 'hq-backup-chain-tail' }]) {
      for (const loss of ['missing', 'unreachable'] as const) {
        try {
          const root = join(ctx.universeRoot, `${door.id}-${loss}`);
          const db = <T>(fn: (db: ReturnType<typeof openTriggerRegistry>) => T): T => {
            const opened = openTriggerRegistry(root);
            try { return fn(opened); } finally { opened.close(); }
          };
          db(d => { registerTrigger(d, readTriggerDecl(`graphs/triggers/${door.graph}.yaml`, process.cwd())); setTriggerStage(d, door.graph, 'live'); });
          const policy = { ...loadBoardPolicy(), drDailyCap: 2, drCardAfter: 2 };
          const start = Date.parse('2026-12-19T09:00:00+09:00');
          const posts: string[] = [];
          const tick = (minute: number, sample: DrIn | null) => {
            const now = new Date(start + minute * 60_000);
            const memory = fileMemory(root, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
            memory.setLevel('L1', 'OP', 'DR deadline scene', now);
            return runResidentPulse({ stateRoot: root, now, memory, probes: () => [], fuelSnapshot: () => null, refreshFuel() {}, credentials: () => [], scanSecrets: () => [], supervisors: () => [], beat() {}, heavy: () => { throw new Error('no heavy view'); },
              post(key, to, body) { if (key.startsWith('fire:guardian:dr:') && to === 'OP') posts.push(body); return 1; },
              situation: () => ({ policy, input: { nowMs: now.getTime(), hosts: [], lanes: [], freezes: [], spots: [], llm: [], mail: [], dr: sample ? [sample] : [], ruleValues: {}, seen: {} } }),
            }).elan?.situation;
          };
          const missing = loss === 'missing' ? null : { id: door.id, status: 'unreachable' as const, at: new Date(start + 180 * 60_000).toISOString(), receiptAt: new Date(start + 180 * 60_000).toISOString(), ok: true };
          const red: DrIn = { id: door.id, status: 'measured', at: '2026-12-15T00:00:00.000Z', since: '2026-12-15T00:00:00.000Z', ok: false };
          const attempts = () => db(d => d.query("SELECT name FROM sqlite_master WHERE type='table' AND name='guardian_dr_repairs'").get() ? d.query('SELECT status FROM guardian_dr_repairs WHERE graph=? ORDER BY at').values(door.graph).flat() : []);
          const fires = () => db(d => listFires(d, door.graph).length);
          const label = `${door.id} ${loss}`;
          tick(0, missing);
          check('E1', `${label} no pending attempt starts no fire`, fires(), 0);
          check('E1', `${label} no pending attempt creates no repair`, attempts(), []);
          const first = tick(1, red);
          check('U1', `${label} resident pulse reports the queued repair`, first?.ladder.some(line => line.includes(`${door.graph} queued`)), true);
          check('U1', `${label} resident pulse queues first repair`, fires(), 1);
          tick(2, missing);
          check('C1', `${label} lost reading does not verify before deadline`, attempts(), ['pending']);
          db(d => d.run("UPDATE graph_trigger_fires SET status='exception' WHERE graph_id=?", [door.graph]));
          tick(91, missing);
          check('C1', `${label} first deadline fails without verifying`, attempts(), ['failed']);
          tick(92, red);
          check('C1', `${label} measured failure starts the second attempt`, fires(), 2);
          db(d => d.run("UPDATE graph_trigger_fires SET status='exception' WHERE graph_id=?", [door.graph]));
          tick(182, missing);
          check('C1', `${label} second deadline records two failures`, attempts(), ['failed', 'failed']);
          check('C1', `${label} two failures hand over exactly once`, posts.length, 1);
        } catch (e) {
          failures.push(`U1: ${door.id} ${loss} real pulse expected completion, observed ${String(e).replace(/[\r\n\u2028]+/g, ' ')}`);
        }
      }
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
