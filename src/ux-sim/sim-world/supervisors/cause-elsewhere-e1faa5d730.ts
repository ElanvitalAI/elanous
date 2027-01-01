import { proposeSchedule } from '../../../domains/chat-schedule.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-E1FAA5D730',
  title: 'Weekday schedules accept ranges',
  async run(ctx) {
    const args = { title: 'Standup digest', action: { kind: 'prompt', text: 'Prepare a standup digest' }, rule: '30 8 * * 1-5', timezone: 'Asia/Seoul' };
    const now = new Date('2026-12-10T23:00:00Z');
    const result = proposeSchedule(args, now);
    const daily = proposeSchedule({ ...args, rule: '0 9 * * *' }, now);
    const invalid = proposeSchedule({ ...args, rule: '30 8 * * 5-1' }, now);
    ctx.recorder.event('weekday-range', { args, result, daily, invalid });
    if (!('proposal' in result)) return { ok: false, diff: `weekday range rejected: ${JSON.stringify(result)}` };
    if (result.proposal.rule !== '30 8 * * 1-5' || result.proposal.humanRule !== 'Every Monday–Friday 08:30 KST' || JSON.stringify(result.proposal.nextRuns) !== JSON.stringify(['2026-12-10T23:30:00.000Z', '2026-12-13T23:30:00.000Z', '2026-12-14T23:30:00.000Z'])) return { ok: false, diff: `weekday preview incorrect: ${JSON.stringify(result)}` };
    if (!('proposal' in daily) || daily.proposal.humanRule !== 'Every day 09:00 KST' || !('error' in invalid)) return { ok: false, diff: 'existing daily or invalid-range behavior changed' };
    return { ok: true };
  },
}];
