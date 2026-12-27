import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { renderShow, showReport } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, livePhasePolicy, liveSet, measuredOf } from '../../../kit/op-phase/live.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-PHASE-EXPIRY-RESTORES-PRIOR-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'C1 E1 U1 · guardian expiry restores the remaining OP window',
  async run(ctx) {
    const { fixture: f } = parse(readFileSync(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs', ctx.world, id + '.yaml'), 'utf8'));
    const policy = livePhasePolicy();
    const boundary = Date.parse(f.guardian.until);
    const end = Date.parse(f.op.until);
    const failures: string[] = [];
    for (const kind of ['cross', 'both-ended', 'same']) {
      const root = join(ctx.universeRoot, kind);
      function set(phase: string, by: string, why: string, land: number, at: string, untilMs: number) {
        const result = liveSet(root, { phase, by, why, ...(by === policy.decider ? { land } : {}), untilMs, budgets: {} }, new Date(at));
        if (!result.ok) throw new Error(result.error);
        appendRow(root, result.row);
        return result.row;
      }
      const op = set('ACCEL', 'OP', 'OP acceleration', f.op.land, f.start, kind === 'both-ended' ? boundary : end);
      const top = set('RECOVERY', kind === 'same' ? 'OP' : 'GUARDIAN', 'Temporary recovery', f.guardian.land, f.override, boundary);
      const before = liveActive(root, Date.parse(f.override)).active;
      const { active, rows } = liveActive(root, boundary);
      const line = renderShow(showReport(rows, [], {}, active, measuredOf([]), policy, boundary), boundary).split('\n')[0]!;
      const recorded = rows.find(r => r.id === top.id);
      ctx.recorder.event('phase.expiry', { kind, before, recorded, active, line });
      // A temporary recovery window carries the decider's targets unless OP changes them.
      const expectedTargets = kind === 'same' ? 50 : 30;
      if (before.phase !== 'RECOVERY' || before.desiredId !== top.id || before.targets.landsPerHour !== expectedTargets) failures.push(kind + ' override');
      if (kind === 'cross') {
        if (recorded?.type !== 'desired' || recorded.priorDesiredId !== op.id) failures.push('C1 missing prior');
        if (active.desiredId !== op.id || active.targets.landsPerHour !== 30 || active.why !== 'OP acceleration' ||
            active.until !== '2026-12-15T15:51:00.000Z' || !line.includes('국면 ACCEL') || !line.includes('by OP')) failures.push('U1/E1 ' + line);
        const again = liveActive(root, boundary);
        if (again.active.desiredId !== op.id || again.rows.filter(r => r.type === 'expired' && r.of === top.id).length !== 1) failures.push('C1 repeat read');
        if (liveActive(root, end).active.desiredId !== null) failures.push('E1 OP expiry');
      } else if (active.desiredId !== null || active.phase !== policy.defaultPhase) failures.push('E1 ' + kind);
    }
    return failures.length ? { ok: false, diff: failures.join(' · ') } : { ok: true };
  },
}];
