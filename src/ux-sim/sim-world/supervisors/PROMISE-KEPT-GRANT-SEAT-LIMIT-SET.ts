import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios as oldScenes } from '../ops/grant-seat-limit-set.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-GRANT-SEAT-LIMIT-SET',
  title: 'The promised seat-limit flags change and undo limits with ledger entries',
  async run(ctx) {
    const old = await oldScenes[0]!.run(ctx);
    if (!old.ok) return old;
    const root = ctx.universeRoot;
    const store = new GrantStore(join(root, 'compute-grant', 'grants.db'));
    try {
      const grant = store.createGrant({ label: 'Flags', provider: 'runpod', secretRef: 'fixture',
        budgetMicros: 5_000_000, perSeatMicros: 1_000_000, expiresAt: '2099-01-01T00:00:00.000Z',
        allow: ['gpu-probe'], runsPerHour: 2, concurrent: 1 });
      const seat = store.redeem(store.share(grant.id, 1, null).code, 'device', 'Alice');
      if (!seat.ok) return simWorldFailure('Expected a redeemed seat', String(seat.refusal));
      const job = { id: 'gpu-probe', runnable: true, holdMicros: 2_000_000 };
      const before = store.admitRun(seat.token, job);
      if (before.ok || before.refusal !== 'seat-cap-reached') return simWorldFailure('Expected old cap to refuse job', JSON.stringify(before));
      const runCli = (args: string[]) => simCli(['--config-dir', root, ...args], {
        mode: 'spawn', stateRoot: root, configRoot: root, env: { HOME: root }, allowPaths: [['grant', 'seat-limit']],
      });
      const result = await runCli(['grant', 'seat-limit', 'set', grant.id, '--per-seat', '2', '--budget', '6']);
      const row = store.grant(grant.id);
      if (result.exitCode !== 0 || row?.per_seat_micros !== 2_000_000 || row.budget_micros !== 6_000_000)
        return simWorldFailure('Expected flags to set $2 per seat and $6 budget', `observed exit ${result.exitCode}, row ${JSON.stringify(row)}, stderr ${result.stderr}`);
      const after = store.admitRun(seat.token, job);
      if (!after.ok) return simWorldFailure('Expected existing seat to admit $2 job', JSON.stringify(after));
      const invalid = await runCli(['grant', 'seat-limit', 'set', grant.id, '--per-seat', '0']);
      if (invalid.exitCode !== 1 || !invalid.stderr.includes('positive amount') || store.grant(grant.id)?.per_seat_micros !== 2_000_000)
        return simWorldFailure('Expected zero flag value to be rejected without changing limit', `exit ${invalid.exitCode}, stderr ${invalid.stderr}`);
      const undoArgs = result.stdout.match(/^Undo: eln (grant seat-limit set \S+ --per-seat \S+ --budget \S+)$/m)?.[1];
      if (!undoArgs) return simWorldFailure('Expected flag-form undo command', `observed ${result.stdout}`);
      const undo = await runCli(undoArgs.split(' '));
      const restored = store.grant(grant.id);
      const history = store.db.query('SELECT old_per_seat, old_budget, new_per_seat, new_budget FROM compute_grant_limit_changes WHERE grant_id = ? ORDER BY rowid').values(grant.id);
      if (undo.exitCode !== 0 || restored?.per_seat_micros !== 1_000_000 || restored.budget_micros !== 5_000_000 ||
          JSON.stringify(history) !== '[[1000000,5000000,2000000,6000000],[2000000,6000000,1000000,5000000]]')
        return simWorldFailure('Expected restored limits and two reciprocal ledger entries', `observed exit ${undo.exitCode}, row ${JSON.stringify(restored)}, history ${JSON.stringify(history)}, stderr ${undo.stderr}`);
      return { ok: true };
    } finally { store.close(); }
  },
}];
