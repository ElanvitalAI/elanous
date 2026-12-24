import { join } from 'node:path';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadBoardPolicy } from '../../../kit/res-organs/situation-board-live.js';
import type { DrIn } from '../../../kit/res-organs/situation-board.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../scenario.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-DR-REPAIR-ENDS-WITHOUT-A-SAMPLE',
  title: 'Pending DR repairs end even when remote reading breaks',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, description: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: ${description}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    for (const door of [{ id: 'golden-image', graph: 'hq-golden-daily' }, { id: 'backup-rpo', graph: 'hq-backup-chain-tail' }]) {
      for (const loss of ['missing', 'unreachable', 'readable'] as const) {
        try {
          const label = `${door.id} ${loss}`;
          const root = join(ctx.universeRoot, label);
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
          const red: DrIn = { id: door.id, status: 'measured', at: '2026-12-15T00:00:00.000Z', since: '2026-12-15T00:00:00.000Z', ok: false };
          const attempts = () => db(d => d.query("SELECT name FROM sqlite_master WHERE type='table' AND name='guardian_dr_repairs'").get() ? d.query('SELECT status FROM guardian_dr_repairs WHERE graph=? ORDER BY at').values(door.graph).flat() : []);
          const fires = () => db(d => listFires(d, door.graph).length);
          const first = tick(1, red);
          check('U1', `${label} real resident pulse queues first repair`, first?.ladder.some(line => line.includes(`${door.graph} queued`)), true);
          check('U1', `${label} first real trigger fire`, fires(), 1);
          if (loss === 'readable') {
            const fresh = new Date(start + 80 * 60_000).toISOString();
            const recovered: DrIn = { id: door.id, status: 'measured', at: fresh, receiptAt: fresh, ok: true };
            const done = tick(91, recovered);
            check('E1', `${label} readable fresh receipt verifies through pulse`, done?.ladder.some(line => line.includes('verified ledger')), true);
            check('E1', `${label} readable fresh receipt records verified`, attempts(), ['verified']);
            check('E1', `${label} readable recovery sends no handoff`, posts.length, 0);
            continue;
          }
          const unavailable: DrIn | null = loss === 'missing' ? null : { id: door.id, status: 'unreachable', at: new Date(start + 180 * 60_000).toISOString(), receiptAt: new Date(start + 180 * 60_000).toISOString(), ok: true };
          tick(2, unavailable);
          check('C1', `${label} unavailable reading does not verify before deadline`, attempts(), ['pending']);
          db(d => d.run("UPDATE graph_trigger_fires SET status='exception' WHERE graph_id=?", [door.graph]));
          tick(91, unavailable);
          check('C1', `${label} first deadline records failure instead of success`, attempts(), ['failed']);
          const second = tick(92, red);
          check('U1', `${label} restored reading queues second attempt through pulse`, second?.ladder.some(line => line.includes(`${door.graph} queued`)), true);
          check('U1', `${label} second real trigger fire`, fires(), 2);
          db(d => d.run("UPDATE graph_trigger_fires SET status='exception' WHERE graph_id=?", [door.graph]));
          tick(182, unavailable);
          check('C1', `${label} second deadline records two failures`, attempts(), ['failed', 'failed']);
          check('C1', `${label} two failures hand over exactly once`, posts.length, 1);
        } catch (error) {
          failures.push(`U1: ${door.id} ${loss} real pulse expected completion, observed ${String(error).replace(/[\r\n\u2028]+/g, ' ')}`);
        }
      }
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
