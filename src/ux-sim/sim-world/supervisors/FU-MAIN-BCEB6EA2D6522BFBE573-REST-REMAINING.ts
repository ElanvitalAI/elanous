import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { drFromTsv, loadBoardPolicy, tailReceipt } from '../../../kit/res-organs/situation-board-live.js';
import type { DrIn } from '../../../kit/res-organs/situation-board.js';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-BCEB6EA2D6522BFBE573-REST-REMAINING',
  title: 'Backup and golden repairs wait for their new receipts without duplicate fires',
  async run(ctx) {
    const policy = loadBoardPolicy();
    const golden = policy.dr.find(d => d.id === 'golden-image');
    const backup = policy.dr.find(d => d.id === 'backup-rpo');
    assert.ok(golden); assert.ok(backup);
    const ledger = 'ts_kst\tboot_test\n2026-12-15 09:00:00\tok\n';
    const old = drFromTsv(ledger, golden);
    assert.ok(old);
    const start = Date.parse('2026-12-19T09:00:00+09:00');
    function exercise(graph: string, stage: 'live' | 'retired', sample: DrIn, recovered: DrIn, before: number, deadline: number) {
      const root = join(ctx.universeRoot, graph);
      const registry = <T>(fn: (db: ReturnType<typeof openTriggerRegistry>) => T): T => {
        const db = openTriggerRegistry(root);
        try { return fn(db); } finally { db.close(); }
      };
      registry(db => { registerTrigger(db, readTriggerDecl(`graphs/triggers/${graph}.yaml`, process.cwd())); setTriggerStage(db, graph, stage); });
      const posts: string[] = [];
      const tick = (minutes: number, dr: DrIn) => {
        const now = new Date(start + minutes * 60_000);
        const memory = fileMemory(root, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
        memory.setLevel('L1', 'OP', 'DR scene', now);
        const pulse = runResidentPulse({ stateRoot: root, now, memory, probes: () => [], fuelSnapshot: () => null, refreshFuel() {},
          credentials: () => [], scanSecrets: () => [], supervisors: () => [], beat() {}, heavy: () => { throw new Error('no heavy view'); },
          post(key) { if (key.startsWith('guardian-board:') || key.startsWith('fire:guardian:dr:')) posts.push(key); return 1; },
          situation: () => ({ policy, input: { nowMs: now.getTime(), hosts: [], lanes: [], freezes: [], spots: [], llm: [], mail: [], dr: [dr], ruleValues: {}, seen: {} } }),
        });
        return pulse.elan?.situation?.ladder.join(' ') ?? '';
      };
      const statuses = () => registry(db => db.query('SELECT status FROM guardian_dr_repairs ORDER BY at').values().flat());
      assert.match(tick(0, sample), /queued/);
      assert.equal(registry(db => listFires(db, graph)).length, 1);
      assert.match(tick(before, recovered), /awaiting ledger/);
      assert.deepEqual(statuses(), ['pending']);
      assert.match(tick(deadline, recovered), /verified/);
      tick(deadline + 1, recovered);
      assert.deepEqual(statuses(), ['verified']);
      assert.equal(registry(db => listFires(db, graph)).length, 1);
      assert.deepEqual(posts, []);
    }
    const red: DrIn = { id: backup.id, status: 'measured', at: old.at, since: old.at, ok: false };
    const recovered: DrIn = { ...red, ok: true, at: '2026-12-19T00:00:17.000Z', receiptAt: tailReceipt('2026-12-19 09:00\ttail\t-\t-\t0\t0\tSAME\n') };
    exercise('hq-backup-chain-tail', 'live', red, recovered, 19, 20);
    const goldenReceipt = drFromTsv(ledger + '2026-12-19 09:09:00\tok\n', golden);
    assert.ok(goldenReceipt);
    exercise('hq-golden-daily', 'retired', old, goldenReceipt, 74, 75);
    const goal = { contract: { core: [{ id: 'C1', claim: 'Backup proof' }] } } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven verified\nDONE_CONDITION C1 proven verified'), 'REST: REMAINING — C1: Backup proof (not-measured: duplicate answers)');
    ctx.recorder.event('dr-repair-receipts', { backup: 'verified-once', golden: 'verified-once', duplicateAnswers: 'not-measured' });
    return { ok: true };
  },
}];
