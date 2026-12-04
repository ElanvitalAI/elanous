// Done-when: A dead PID's fresh claim is retired and a new claim takes its pool slot before wall_min.
// Done-when: A live PID's fresh claim remains active and continues to protect its pool slot.
// Done-when: An expired claim is retired and a new claim takes its pool slot.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-LEDGER-STALE-CLAIM',
  title: 'Dead and expired elan claims release pool capacity while live claims remain protected',
  async run(ctx) {
    // The subprocess really exits; the ledger and clock are confined to this universe.
    const child = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    if (child.error || child.status !== 0 || !child.pid) throw new Error('could not create an exited holder process');
    const deadHolder = `cli-${child.pid}-deadbeef`;
    const liveHolder = `cli-${process.pid}-liveface`;
    let time = new Date('2026-12-04T00:00:00.000Z');
    const base = { template: 'sim', goal: 'exercise pool', owner: 'sim', parent: null, maxActive: 1, staleMs: 600_000, reuse: null };
    const check = (name: string, ok: boolean, observed: unknown) => {
      ctx.recorder.event('claim.check', { name, ok, observed });
      return ok;
    };

    const dead = createElanLedger(join(ctx.universeRoot, 'dead'), () => time);
    const initial = dead.claim({ ...base, area: 'first', holder: deadHolder });
    const replacement = dead.claim({ ...base, area: 'second', holder: liveHolder });
    const deadRows = dead.list('sim');
    const deadOk = check('dead PID reclaimed before wall_min', initial.ok && replacement.ok &&
      deadRows.some(row => row.area === 'first' && row.state === 'retired' && row.holder === null) &&
      deadRows.some(row => row.area === 'second' && row.state === 'active'), { initial, replacement, rows: deadRows });

    const live = createElanLedger(join(ctx.universeRoot, 'live'), () => time);
    const liveInitial = live.claim({ ...base, area: 'first', holder: liveHolder });
    const liveReplacement = live.claim({ ...base, area: 'second', holder: deadHolder });
    const liveRows = live.list('sim');
    const liveOk = check('live PID retains fresh claim', liveInitial.ok && !liveReplacement.ok && liveReplacement.refused === 'pool-full' &&
      liveRows.length === 1 && liveRows[0]?.state === 'active' && liveRows[0]?.holder === liveHolder,
    { initial: liveInitial, replacement: liveReplacement, rows: liveRows });

    const expired = createElanLedger(join(ctx.universeRoot, 'expired'), () => time);
    const expiredInitial = expired.claim({ ...base, area: 'first', holder: deadHolder });
    time = new Date('2026-12-04T00:10:01.000Z');
    const expiredReplacement = expired.claim({ ...base, area: 'second', holder: liveHolder });
    const expiredRows = expired.list('sim');
    const expiredOk = check('expired claim reclaimed', expiredInitial.ok && expiredReplacement.ok &&
      expiredRows.some(row => row.area === 'first' && row.state === 'retired' && row.holder === null) &&
      expiredRows.some(row => row.area === 'second' && row.state === 'active'),
    { initial: expiredInitial, replacement: expiredReplacement, rows: expiredRows });

    if (!deadOk) return { ok: false, reason: 'dead PID claim remains active before wall_min', diff: 'dead PID claim remains active before wall_min: expected retired claim and replacement active' };
    if (!liveOk) return { ok: false, reason: 'live PID claim was not protected', diff: 'live PID claim was not protected: expected active claim and pool-full refusal' };
    if (!expiredOk) return { ok: false, reason: 'expired claim was not reclaimed', diff: 'expired claim was not reclaimed: expected retired claim and replacement active' };
    return { ok: true };
  },
}];
