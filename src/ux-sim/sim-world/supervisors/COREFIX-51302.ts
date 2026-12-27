import { join } from 'node:path';
import { runReviewCeilingTick } from './review-loop-tick-ceiling.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51302',
  title: 'Must-today starts even without P0 or train priority',
  async run({ universeRoot }) {
    const failures: string[] = [];
    for (const mode of ['unreadable', 'disabled', 'normal'] as const) {
      const result = await runReviewCeilingTick(join(universeRoot, mode), {
        slots: 1, waits: 3, knob: 1, details: true, priorityCase: mode,
      });
      const expected = mode === 'normal' ? 51000 : 51002;
      if (result.starts?.[0] !== expected) failures.push(`${mode}: expected first start ${expected}, observed ${result.starts?.[0] ?? 'none'}`);
    }
    const mixed = await runReviewCeilingTick(join(universeRoot, 'mixed'), {
      slots: 9, waits: 26, completed: 6, knob: 9, priority: true, details: true,
    });
    const settled = mixed.actions?.filter(a => a.startsWith('settle:')).length;
    if (mixed.started !== 9 || settled !== 6 || mixed.starts?.slice(0, 2).join(',') !== '51025,51024')
      failures.push(`C1: expected 9 starts, 6 settles and P0/today 51025,51024; observed ${mixed.started}, ${settled}, ${mixed.starts?.slice(0, 2)}`);
    const full = await runReviewCeilingTick(join(universeRoot, 'full'), { slots: 9, waits: 20, knob: 9, full: true, details: true });
    if (full.started !== 0 || !full.facts?.join(' ').includes('빈 슬롯 0'))
      failures.push(`E1: expected 0 starts and 빈 슬롯 0; observed ${full.started} and ${full.facts?.join(' ')}`);
    const event = await runReviewCeilingTick(join(universeRoot, 'event'), {
      slots: 9, waits: 26, completed: 6, knob: 9, event: true, details: true,
    });
    const eventSettled = event.actions?.filter(a => a.startsWith('settle:')).length;
    if (event.started !== 9 || eventSettled !== 6 || event.subjects !== 26)
      failures.push(`U1: expected ledger tick 26 subjects, 9 starts and 6 settles; observed ${event.subjects}, ${event.started}, ${eventSettled}`);
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
