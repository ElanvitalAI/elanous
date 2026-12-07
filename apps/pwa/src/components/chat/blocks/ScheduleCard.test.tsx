import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ScheduleCard } from './ScheduleCard';
import type { ScheduleProposal } from '../../../../../../src/domains/chat-schedule';

const proposal: ScheduleProposal = { id: 'proposal', title: 'Fictional weekly report', action: { kind: 'organ', organ: 'weekly-rnd-rollup', mission: 'Report fictional R&D tasks.' }, rule: '0 8 * * 1', timezone: 'Asia/Seoul', humanRule: 'Every Monday 08:00 KST', nextRuns: ['2026-12-13T23:00:00.000Z', '2026-12-20T23:00:00.000Z', '2026-12-27T23:00:00.000Z'], actionSummary: 'weekly-rnd-rollup: Report fictional R&D tasks.' };

test('schedule card shows the rule, three runs, and flips to its registry id on confirm', async () => {
  const calls: string[] = [];
  const client = { fetchJson: async (path: string) => { calls.push(path); return path === '/v1/schedules/action' ? { schedules: [{ enabled: true }] } : { id: 'schedule-id' }; } };
  let view: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><ScheduleCard initial={proposal} /></DaemonContext.Provider>); });
  const card = () => view!.root.findByProps({ 'data-elanous-schedule-card': true });
  expect(card().props['data-status']).toBe('proposed');
  expect(view!.root.findAllByType('li')).toHaveLength(3);
  expect(JSON.stringify(view!.toJSON())).toContain('Every Monday 08:00 KST');
  const confirm = view!.root.findAllByType('button').find(b => b.props.children === 'Confirm')!;
  await act(async () => { await confirm.props.onClick(); });
  expect(card().props['data-status']).toBe('scheduled');
  expect(JSON.stringify(view!.toJSON())).toContain('schedule-id');
  expect(JSON.stringify(view!.toJSON())).toContain('Automation scheduled');
  expect(view!.root.findByType('a').props.children.join('')).toBe('Automations · 1 active');
  expect(calls).toEqual(['/v1/schedules/confirm', '/v1/schedules/action']);
});
