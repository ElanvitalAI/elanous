import { simWorldScenarios as deadlineScenarios } from './OP-CEO-TICK-DEADLINE.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the shipped deadline scene itself, not a copy of its tick logic.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-BB7142457A6F7D4AC7B0-REST-REMAINING',
  title: 'The CEO tick deadline scene keeps its failed verification and existing boundaries',
  async run(ctx) {
    const events: { kind: string; data: any }[] = [];
    const result = await deadlineScenarios[0]!.run({ ...ctx, recorder: {
      ...ctx.recorder,
      event(kind, data) { events.push({ kind, data }); ctx.recorder.event(kind, data); },
    } });
    if (!result.ok) return result;
    const rows = events.filter(e => e.kind === 'op-ceo-tick').map(e => e.data);
    const mutant = events.filter(e => e.kind === 'op-ceo-tick.mutant');
    const valid = rows.length === 5
      && rows[0]?.mode === 'hang' && rows[0]?.status === 'failed' && rows[0]?.rows === 1 && rows[0]?.decisions >= 1 && rows[0]?.elapsed <= 150_000 && rows[0]?.calls.length > 0
      && rows[1]?.mode === 'spent' && rows[1]?.elapsed === 148_001 && rows[1]?.status === 'failed' && rows[1]?.rows === 1 && rows[1]?.calls.length === 0
      && rows[2]?.mode === 'remove' && rows[2]?.elapsed === 130_000 && rows[2]?.calls.filter((c: string) => c.includes('worktree remove')).length === 1
      && rows[3]?.mode === 'defer' && rows[3]?.elapsed === 130_001 && rows[3]?.calls.every((c: string) => !c.includes('worktree remove'))
      && rows[4]?.mode === 'probe' && rows[4]?.elapsed === 148_001 && rows[4]?.status === 'failed' && rows[4]?.rows === 1 && JSON.stringify(rows[4]?.calls) === '["lsof"]'
      && mutant.length === 1 && mutant[0]?.data.violations > 0 && typeof mutant[0]?.data.first === 'string';
    return valid ? { ok: true } : { ok: false, reason: 'Deadline scene evidence did not match', diff: JSON.stringify(events) };
  },
}];
