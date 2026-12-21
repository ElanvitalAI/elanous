import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadRunTimeoutPolicy, triggerGroupSummary } from '../../../loops/trigger-launch.js';
import { changeTrigger, listTriggers, openTriggerRegistry, registerTrigger, tickTriggers, triggerDeclDefaults,
  type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

// E7: no process creation or lifecycle changes. Only the SQLite writer lock applies.
export async function exerciseRegistry(root: string) {
  const db = openTriggerRegistry(root);
  const policy = loadRunTimeoutPolicy().startRate!.groups!;
  const cap = policy.sizeWarn;
  const now = new Date('2026-12-21T07:30:00Z');
  const cards: string[] = [];
  const deps: TriggerTickDeps = {
    now: () => now, vars: { stateRoot: root, seatState: root },
    runGraph: async (_, __, runId) => ({ status: 'done', runId }),
    postCard: async seat => { cards.push(seat); return 'sent'; }, scheduleAction: async () => {},
  };
  const cron = (graphId: string, group?: string): TriggerDecl => ({
    ...triggerDeclDefaults(), graphId, file: 'graphs/triggers/sim.yaml', owner: 'OP', supervisor: 'guardian',
    group, cron: '0 0 * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: join(root, graphId) },
  });
  try {
    for (let i = 0; i < cap; i++) {
      registerTrigger(db, cron('base-' + i));
      registerTrigger(db, cron('world-' + i, 'GUARDIAN/world'));
    }
    assert.throws(() => registerTrigger(db, cron('overflow')), /TriggerGroupFull.*base-0/);
    const spare = cron('spare', 'GUARDIAN/supply');
    registerTrigger(db, spare);
    assert.throws(() => changeTrigger(db, 'spare', 'group', 'GUARDIAN', 'OP', 'full'), /TriggerGroupFull/);
    assert.throws(() => changeTrigger(db, 'spare', 'owner', 'GUARDIAN', 'OP', 'self'), /Self escalation/);
    assert.throws(() => changeTrigger(db, 'spare', 'owner', 'UNKNOWN', 'OP', 'invalid'), /Unknown liaison/);
    changeTrigger(db, 'spare', 'group', 'GUARDIAN/hygiene', 'OP', 'split');
    changeTrigger(db, 'spare', 'owner', 'TC', 'OP', 'handoff', now);
    const { row } = registerTrigger(db, { ...spare, owner: 'COS' }, { update: true });
    assert.deepEqual([row.declaredOwner, row.owner, row.group, row.declaredGroup], ['COS', 'TC', 'GUARDIAN/hygiene', spare.group]);
    assert.deepEqual(row.lastReason, { field: 'owner', by: 'OP', why: 'handoff', value: 'TC', at: now.toISOString() });
    const writer = openTriggerRegistry(root);
    try {
      writer.exec('BEGIN IMMEDIATE');
      db.exec('PRAGMA busy_timeout=20'); // simulated short lock budget
      assert.throws(() => changeTrigger(db, 'spare', 'owner', 'OP', 'TC', 'busy'), /locked|busy/i);
    } finally { writer.exec('ROLLBACK'); writer.close(); }
    assert.equal(listTriggers(db).find(r => r.graphId === spare.graphId)!.lastReason?.why, 'handoff');
    // Pre-upgrade rows have no split.
    db.exec("UPDATE graph_trigger_registry SET decl_json=json_remove(decl_json,'$.group') WHERE graph_id LIKE 'world-%'");
    const summary = triggerGroupSummary(listTriggers(db), policy);
    assert.equal(summary[0]!.group, 'GUARDIAN');
    assert.equal(summary[0]!.count, cap * 2);
    assert.ok(summary[0]!.oversized);
    await tickTriggers(db, deps);
    await tickTriggers(db, deps);
    assert.equal(cards.filter(s => s === 'TRIGGER-STEWARD').length, 1);
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRIGGER-REACTIVE-TO-SUPERVISOR-LIST-PROOF',
  title: 'Supervisor groups admit crons independently of card ownership',
  async run(ctx) {
    await exerciseRegistry(join(ctx.universeRoot, 'accountability'));
    return { ok: true };
  },
}];
