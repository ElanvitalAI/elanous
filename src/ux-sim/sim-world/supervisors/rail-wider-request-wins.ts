// The shipped rail declaration, event ledger and trigger tick; only graph execution is a fake device.
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-WIDER-REQUEST-WINS', title: 'A pending all-host request wins over HQ-only',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const dir = mkdtempSync(join(ctx.universeRoot, 'rail-wider-'));
    const t = (minute: number) => new Date(Date.parse('2026-12-23T00:00:00Z') + minute * 60_000);
    try {
      const sha = 'a'.repeat(40);
      const inputs: unknown[] = [];
      for (const [index, mode] of ['all-then-local', 'local-only', 'approved-then-all'].entries()) {
        const state = join(dir, String(index));
        const db = openTriggerRegistry(state, root);
        try {
          registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', root), { now: t(0), packageRoot: root });
          setTriggerStage(db, 'rail', 'live', t(0));
          if (mode === 'all-then-local') {
            appendTriggerEvent(triggerEventLedgerPath(state), 'rail.now', { why: 'all', actor: 'OP' }, t(1));
            appendTriggerEvent(triggerEventLedgerPath(state), 'rail.now', { why: 'local', actor: 'REL', hosts: 'local' }, t(2));
          } else if (mode === 'local-only') {
            appendTriggerEvent(triggerEventLedgerPath(state), 'rail.now', { why: 'local', actor: 'REL', hosts: 'local' }, t(2));
          } else {
            appendTriggerEvent(triggerEventLedgerPath(state), 'rail.now', { why: 'approved', actor: 'OP', hosts: 'mshq aws8', expected_sha: sha }, t(1));
            appendTriggerEvent(triggerEventLedgerPath(state), 'rail.now', { why: 'automatic', actor: 'TC' }, t(2));
          }
          const tick = () => tickTriggers(db, {
            now: () => t(3), vars: { stateRoot: state, seatState: join(state, 'seat') }, probes: { ...defaultConditionProbes(), now: () => t(3) },
            runLiveness: async () => ({ alive: true, startedAt: t(3).toISOString(), why: 'fake graph device' }),
            runGraph: async (_decl, input, runId) => {
              const row = db.query("SELECT event_input FROM graph_trigger_fires WHERE graph_id = 'rail' AND window = ?").get(input.window) as { event_input: string };
              inputs.push(JSON.parse(row.event_input)); return { status: 'done', runId };
            }, postCard: async () => 'card', scheduleAction: async () => {},
          }, { only: 'rail' });
          await tick(); await tick();
        } finally { db.close(); }
      }
      ctx.recorder.event('rail-inputs', { inputs });
      const rows = inputs as Array<{ hosts?: string; why?: string; expected_sha?: string }>;
      if (rows.length !== 3 || rows[0]?.hosts !== undefined || rows[0]?.why !== 'all' || rows[1]?.hosts !== 'local' || rows[2]?.why !== 'approved' || rows[2]?.expected_sha !== sha)
        return simWorldFailure(`rail inputs: ${JSON.stringify(inputs)}`);
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
