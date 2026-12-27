import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { drFromTsv, loadBoardPolicy, tailReceipt } from '../../../kit/res-organs/situation-board-live.js';
import type { DrIn } from '../../../kit/res-organs/situation-board.js';
import { listFires, listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../scenario.js';

export function createPostRecorder() {
  const posts: Array<{ key: string; to: string; body: string }> = [];
  return {
    post(key: string, to: string, body: string) { posts.push({ key, to, body }); return 1; },
    assertNoOpMail() { assert.deepEqual(posts.filter(post => post.to === 'OP'), [], 'no mail may be sent to OP'); },
  };
}

// Inject observations at the real resident pulse, with isolated registry and memory per door.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-DR-REPAIR-DOORS-PROOF',
  title: 'Guardian repairs DR RED through trigger doors',
  async run(ctx) {
    try {
      const policy = loadBoardPolicy();
      const golden = policy.dr.find(d => d.id === 'golden-image');
      assert.ok(golden);
      const old = drFromTsv('ts_kst\tboot_test\n2026-12-15 09:00:00\tok\n', golden);
      assert.ok(old);
      const start = Date.parse('2026-12-19T09:00:00+09:00');
      for (const door of [
        { id: 'golden-image', graph: 'hq-golden-daily', stage: 'retired' as const },
        { id: 'backup-rpo', graph: 'hq-backup-chain-tail', stage: 'live' as const },
      ]) {
        const root = join(ctx.universeRoot, door.id);
        const registry = <T>(fn: (db: ReturnType<typeof openTriggerRegistry>) => T): T => {
          const db = openTriggerRegistry(root);
          try { return fn(db); } finally { db.close(); }
        };
        registry(db => {
          registerTrigger(db, readTriggerDecl(`graphs/triggers/${door.graph}.yaml`, process.cwd()));
          setTriggerStage(db, door.graph, door.stage);
        });
        const posts = createPostRecorder();
        const tick = (minutes: number, sample: DrIn) => {
          const now = new Date(start + minutes * 60_000);
          const memory = fileMemory(root, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
          memory.setLevel('L1', 'OP', 'DR scene', now);
          return runResidentPulse({
            stateRoot: root, now, memory, probes: () => [], fuelSnapshot: () => null, refreshFuel() {},
            credentials: () => [], scanSecrets: () => [], supervisors: () => [], beat() {},
            heavy: () => { throw new Error('no heavy view'); },
            post: posts.post,
            situation: () => ({ policy, input: { nowMs: now.getTime(), hosts: [], lanes: [], freezes: [], spots: [],
              llm: [], mail: [], dr: [sample], ruleValues: {}, seen: {} } }),
          }).elan?.situation;
        };
        const red: DrIn = door.id === 'golden-image' ? old : { id: 'backup-rpo', status: 'measured', at: old.at, since: old.at, ok: false };
        const first = tick(0, red);
        assert.ok(first, 'situation board must be available');
        assert.ok(first.due.some(row => row.includes(door.id)), `${door.id} must be due`);
        assert.match(first.ladder.join(' '), new RegExp(`${door.graph} queued`));
        assert.equal(registry(db => listTriggers(db).find(t => t.graphId === door.graph)?.stage), 'live');
        assert.equal(registry(db => listFires(db, door.graph).length), 1);
        // A queued fire is not a successful repair: without a new receipt the
        // durable attempt must remain pending and the board must keep waiting.
        const waiting = tick(1, red);
        assert.match(waiting?.ladder.join(' ') ?? '', /awaiting ledger/, `${door.id}: expected to wait for a receipt`);
        assert.deepEqual(registry(db => db.query('SELECT status, baseline FROM guardian_dr_repairs WHERE graph = ?').get(door.graph)),
          { status: 'pending', baseline: door.id === 'golden-image' ? red.at : red.receiptAt ?? null },
          `${door.id}: expected a pending repair with its original receipt baseline`);
        const recovered: DrIn = door.id === 'golden-image'
          ? drFromTsv('ts_kst\tboot_test\n2026-12-15 09:00:00\tok\n2026-12-19 09:09:00\tok\n', golden)!
          : { ...red, ok: true, at: new Date(start + 17_000).toISOString(), receiptAt: tailReceipt('2026-12-19 09:00\ttail\t-\t-\t0\t0\tSAME\n') };
        const early = tick(door.id === 'golden-image' ? 10 : 3, recovered);
        assert.match(early?.ladder.join(' ') ?? '', /awaiting ledger/);
        assert.equal(registry(db => listFires(db, door.graph).length), 1);
        const beforeDeadline = tick(door.id === 'golden-image' ? 74 : 19, recovered);
        assert.match(beforeDeadline?.ladder.join(' ') ?? '', /awaiting ledger/);
        const next = tick(door.id === 'golden-image' ? 75 : 20, recovered);
        assert.match(next?.ladder.join(' ') ?? '', /verified ledger/);
        assert.equal(registry(db => listFires(db, door.graph).length), 1);
        posts.assertNoOpMail();
        ctx.recorder.event('dr-repaired', { door: door.id, graph: door.graph });
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'DR repair door did not run', diff: String(error instanceof Error ? error.stack : error) };
    }
  },
}];
