import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRANT-SEAT-LIMIT-SET',
  title: 'Change a grant seat limit through the official CLI',
  async run(ctx) {
    if (!ctx.universeRoot) throw new Error('An isolated grant store is required');
    const root = ctx.universeRoot;
    const store = new GrantStore(join(root, 'compute-grant', 'grants.db'));
    try {
      const grant = store.createGrant({ label: 'Studio', provider: 'runpod', secretRef: 'fixture',
        budgetMicros: 5_000_000, perSeatMicros: 1_000_000, expiresAt: '2099-01-01T00:00:00.000Z',
        allow: ['gpu-probe'], runsPerHour: 2, concurrent: 1 });
      const seat = store.redeem(store.share(grant.id, 1, null).code, 'device', 'Alice');
      if (!seat.ok) return simWorldFailure('Seat redemption failed', seat.refusal);
      const job = { id: 'gpu-probe', runnable: true, holdMicros: 2_000_000 };
      const before = store.admitRun(seat.token, job);
      if (before.ok || before.refusal !== 'seat-cap-reached') return simWorldFailure('Expected the old cap to refuse the job', 'initial admission');
      const runCli = (args: string[]) => simCli(['--config-dir', root, ...args], {
        mode: 'spawn', stateRoot: root, configRoot: root, env: { HOME: root }, allowPaths: [['grant', 'seat-limit']],
      });
      const set = (...amounts: string[]) => runCli(['grant', 'seat-limit', 'set', grant.id, ...amounts]);
      const result = await set('2', '6');
      const row = store.grant(grant.id);
      ctx.recorder.event('grant.limit', { exit: result.exitCode, limit: row?.per_seat_micros });
      if (result.exitCode !== 0 || row?.per_seat_micros !== 2_000_000 || row.budget_micros !== 6_000_000)
        return simWorldFailure('Expected a $2 seat limit and $6 grant budget', result.stderr);
      const after = store.admitRun(seat.token, job);
      if (!after.ok) return simWorldFailure('Existing seat should admit the $2 job', after.refusal);
      const invalid = await set('0');
      if (invalid.exitCode !== 1 || !invalid.stderr.includes('positive amount') || store.grant(grant.id)?.per_seat_micros !== 2_000_000)
        return simWorldFailure('Zero must be rejected without changing the limit', invalid.stderr);
      const undoArgs = result.stdout.match(/^Undo: eln (grant seat-limit set \S+ \S+ \S+)$/m)?.[1];
      if (!undoArgs) return simWorldFailure('Missing or malformed undo command', result.stdout);
      const undo = await runCli(undoArgs.split(' '));
      const restored = store.grant(grant.id);
      const history = store.db.query('SELECT old_per_seat, old_budget, new_per_seat, new_budget FROM compute_grant_limit_changes ORDER BY rowid').values();
      if (undo.exitCode !== 0 ||
          restored?.per_seat_micros !== 1_000_000 || restored.budget_micros !== 5_000_000 ||
          JSON.stringify(history) !== '[[1000000,5000000,2000000,6000000],[2000000,6000000,1000000,5000000]]')
        return simWorldFailure('Expected exactly two reciprocal ledger entries and restored limits', `eln ${undoArgs}\n${undo.stderr}`);
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2 });
      return { ok: true };
    } finally { store.close(); }
  },
}];
