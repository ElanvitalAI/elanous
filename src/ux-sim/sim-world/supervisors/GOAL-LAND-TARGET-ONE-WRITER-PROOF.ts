import { join } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, liveCaps, liveDeciderTargets, livePhasePolicy, liveTargetsInForce, readRows, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-TARGET-ONE-WRITER-PROOF',
  title: 'OP records owner decisions and automatic phase renewals inherit targets',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'phase');
    const policy = livePhasePolicy();
    const failures: string[] = [];
    const at = (minute: number) => Date.parse('2026-12-18T06:28:00Z') + minute * 60_000;
    const set = (minute: number, by: string, why: string, land?: number, green?: number) => {
      const result = decideSet({ phase: 'ACCEL', by, why, land, green, budgets: {}, untilMs: at(minute + 60) },
        policy, standingTargets(), liveCaps(policy), new Date(at(minute)), liveDeciderTargets(root));
      if (result.row) appendRow(root, result.row);
      ctx.recorder.event('phase.set', { minute, by, land, green, accepted: result.ok, row: result.row });
      return result;
    };

    set(0, 'OP', 'Capacity decision', 30, 12);
    for (const by of ['GUARDIAN', 'COS']) {
      for (const attempt of [set(10, by, 'Competing land target', 50), set(10, by, 'Competing green target', undefined, 20)]) {
        if (attempt.ok || attempt.row) failures.push(`${by} override was not refused cleanly`);
      }
    }
    set(42, 'GUARDIAN', 'Hourly renewal');
    // OP expires at minute 60. Its open window can no longer mask a bad renewal.
    const active = liveActive(root, at(61)).active;
    ctx.recorder.event('phase.after-expiry', { by: active.by, targets: active.targets });
    if (active.by !== 'GUARDIAN' || active.targets.landsPerHour !== 30 || active.targets.greensPerHour !== 12)
      failures.push('Expected GUARDIAN at 30/12 after OP expiry');
    set(62, 'COS', 'Renew after expiry');
    // Both automatic writers read the old decision before OP corrects it.
    const stale = liveDeciderTargets(root);
    set(70, 'OP', '👑 restore landing target', 50, 16);
    for (const [minute, by] of [[71, 'COS'], [72, 'GUARDIAN']] as const) {
      const renewal = decideSet({ phase: 'ACCEL', by, why: 'Delayed renewal', budgets: {}, untilMs: at(minute + 60) },
        policy, standingTargets(), {}, new Date(at(minute)), stale);
      if (!renewal.ok) throw new Error(renewal.error);
      appendRow(root, renewal.row);
    }
    const ledger = readRows(root).map(row => row.type === 'desired'
      ? [row.by, row.targets.landsPerHour, row.targets.greensPerHour] : row.type);
    const expected = [
      ['OP', 30, 12], ['GUARDIAN', 30, 12], ['COS', 30, 12],
      ['OP', 50, 16], ['COS', 50, 16], ['GUARDIAN', 50, 16],
    ];
    if (JSON.stringify(ledger) !== JSON.stringify(expected)) failures.push(`Unexpected ledger ${JSON.stringify(ledger)}`);
    // The sticky OP window no longer hides a stale target at this boundary.
    const targets = liveTargetsInForce(standingTargets(), root, at(130));
    ctx.recorder.event('phase.subscriber', { stale, targets });
    if (targets.landsPerHour !== 50 || targets.greensPerHour !== 16)
      failures.push('Subscriber lost the corrected targets at OP expiry');

    return failures.length ? { ok: false, diff: failures.join(' · ') } : { ok: true };
  },
}];
