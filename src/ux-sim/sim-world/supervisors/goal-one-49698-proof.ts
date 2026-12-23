import { strict as assert } from 'node:assert';
import { readRx, rows, run, triage } from '../../../kit/elan-ledger/rx.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49698-PROOF',
  title: 'Preserve the new owner on replay after handoff',
  async run(ctx) {
    const root = ctx.universeRoot;
    const vars = { elan: 'replay-proof' };
    const policy = loadElanLedgerPolicy();
    const path = rxPath(root, 'default', vars, policy);
    const now = new Date('2026-12-22T12:00:00.000Z');
    const due = new Date(now.getTime() + 60_000);
    const later = new Date(due.getTime() + 1);
    const input = { universeRoot: root, vars, triage: [], read: () => null };
    try {
      triage(root, 'default', vars, {
        id: 'rx-replay', elan: 'TC', actor: 'GUARDIAN', succession: ['OP'],
        kpi: 'repair_pending', symptom: 'Repair pending', door: 'repair',
        due: due.toISOString(), verify: 'repair_pending == 0',
      }, now, policy, { liveness: { live: () => true, deputy: () => null, up: () => null } });
      const report = { rx: 'rx-replay', by: 'GUARDIAN', outcome: 'done' as const };
      await run({ ...input, now, outcomes: [report] });
      assert.equal(readRx(path)[0]?.status, 'done');
      const sweep = await run({ ...input, now: later });
      assert.equal(sweep.steps[0]?.to, 'handoff');
      const before = rows(path);
      assert.deepEqual(readRx(path).map(r => [r.status, r.actor, r.step]), [['handoff', 'OP', 1]]);
      const replay = await run({ ...input, now: later, outcomes: [report] });
      assert.equal(replay.outcomes[0]?.status, 'handoff');
      assert.deepEqual(readRx(path).map(r => [r.status, r.actor, r.step]), [['handoff', 'OP', 1]]);
      assert.deepEqual(rows(path), before);
      await run({ ...input, now: later, outcomes: [{ ...report, by: 'OP' }] });
      assert.deepEqual(readRx(path).map(r => [r.status, r.actor, r.step]), [['done', 'OP', 1]]);
      assert.deepEqual(rows(path).map(r => (r as { status: string }).status), ['open', 'done', 'handoff', 'done']);
      ctx.recorder.event('rx.replay', { owner: 'OP', history: ['open', 'done', 'handoff', 'done'] });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('Rx replay mismatch', String(error));
    }
  },
}];
