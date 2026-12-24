import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ScheduleCard } from './ScheduleCard';
import type { ScheduleProposal } from '../../../../../../src/domains/chat-schedule';

const proposal: ScheduleProposal = { id: 'proposal', title: 'Fictional weekly report', action: { kind: 'organ', organ: 'weekly-rnd-rollup', mission: 'Report fictional R&D tasks.' }, rule: '0 8 * * 1', timezone: 'Asia/Seoul', humanRule: 'Every Monday 08:00 KST', nextRuns: ['2026-12-13T23:00:00.000Z', '2026-12-20T23:00:00.000Z', '2026-12-27T23:00:00.000Z'], actionSummary: 'weekly-rnd-rollup: Report fictional R&D tasks.' };

test('schedule card shows the rule, three runs, and flips to its registry id on confirm', async () => {
  const calls: string[] = [];
  let rows: { id: string; enabled: boolean; command_full: string }[] = [];
  const client = { fetchJson: async (path: string, init?: RequestInit) => { calls.push(path); const action = init?.body ? JSON.parse(String(init.body)).action : undefined; if (action === 'disable') { rows = rows.map(row => ({ ...row, enabled: false })); return { disabled: 'Weekly report', id: 'schedule-id' }; }
    if (path === '/v1/schedules/action') return { schedules: rows };
    rows = [{ id: 'schedule-id', enabled: true, command_full: 'workflow run chat-schedule-proposal' }]; return { id: 'schedule-id' }; } };
  let view: ReturnType<typeof create>;
  const open = () => act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><ScheduleCard initial={proposal} /></DaemonContext.Provider>); });
  await open();
  const card = () => view!.root.findByProps({ 'data-elanous-schedule-card': true });
  expect(card().props['data-status']).toBe('proposed');
  expect(view!.root.findAllByType('li')).toHaveLength(3);
  expect(JSON.stringify(view!.toJSON())).toContain('Every Monday 8:00 AM');
  expect(JSON.stringify(view!.toJSON())).toContain('you can stop it any time');
  const confirm = view!.root.findAllByType('button').find(b => b.props.children === 'Set')!;
  await act(async () => { await confirm.props.onClick(); });
  expect(card().props['data-status']).toBe('scheduled');
  expect(JSON.stringify(view!.toJSON())).not.toContain('schedule-id');
  expect(JSON.stringify(view!.toJSON())).toContain('Automation scheduled');
  expect(view!.root.findByType('a').props.children).toBe('See all automations (1 on)');
  expect(calls).toEqual(['/v1/schedules/action', '/v1/schedules/confirm', '/v1/schedules/action']);
  // The chat is opened again: the card is drawn from the same proposal, and Stop is still there.
  await act(async () => view!.unmount());
  await open();
  expect(card().props['data-status']).toBe('scheduled');
  const stop = view!.root.findAllByType('button').find(b => b.props.children === 'Stop')!;
  await act(async () => { await stop.props.onClick(); });
  expect(card().props['data-status']).toBe('stopped');
  expect(JSON.stringify(view!.toJSON())).toContain('Automation stopped');
  expect(view!.root.findByType('a').props.children).toBe('See all automations (0 on)');
  await act(async () => view!.unmount());
  await open();
  expect(card().props['data-status']).toBe('stopped');
  await act(async () => { await view!.root.findAllByType('button').find(b => b.props.children === 'Start again')!.props.onClick(); });
  expect(card().props['data-status']).toBe('scheduled');
});

test('a service that could not keep it: the card says why and never says it is scheduled', async () => {
  const client = { fetchJson: async (path: string) => (path === '/v1/schedules/action' ? { schedules: [] } : { error: 'the disk is full' }) };
  let view: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><ScheduleCard initial={proposal} /></DaemonContext.Provider>); });
  await act(async () => { await view!.root.findAllByType('button').find(b => b.props.children === 'Set')!.props.onClick(); });
  expect(view!.root.findByProps({ 'data-elanous-schedule-card': true }).props['data-status']).toBe('proposed');
  expect(view!.root.findByProps({ role: 'alert' }).props.children).toBe('It could not be set: the disk is full');
  expect(JSON.stringify(view!.toJSON())).not.toContain('Automation scheduled');
});

test('a new time on one that is set replaces it', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const rows = [{ id: 'chat-proposal', enabled: true, command_full: 'workflow run chat-schedule-proposal' }];
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (path === '/v1/schedules/action') return { schedules: rows };
    if (path === '/v1/schedules/propose') return { proposal: { ...proposal, id: 'later', rule: body.rule } };
    sent.push(body); return { id: 'chat-later' };
  } };
  let view: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><ScheduleCard initial={proposal} /></DaemonContext.Provider>); });
  const press = (label: string) => act(async () => { await view!.root.findAllByType('button').find(b => b.props.children === label)!.props.onClick(); });
  await press('Edit time');
  await act(async () => { view!.root.findByType('input').props.onChange({ target: { value: '09:30' } }); });
  await press('Save this time');
  expect(sent.map(({ rule, replaces }) => ({ rule, replaces }))).toEqual([{ rule: '30 9 * * 1', replaces: 'chat-proposal' }]);
  expect(JSON.stringify(view!.toJSON())).toContain('Every Monday 9:30 AM');
});

test('a card for a chat request says what does not happen while the person is away', async () => {
  const client = { fetchJson: async () => ({ schedules: [] }) };
  const drawn = async (initial: ScheduleProposal) => {
    let view: ReturnType<typeof create>;
    await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><ScheduleCard initial={initial} /></DaemonContext.Provider>); });
    return view!.root.findAllByProps({ 'data-elanous-schedule-away-hint': true }).length;
  };
  expect(await drawn({ ...proposal, action: { kind: 'prompt', text: 'Write memo.txt' } })).toBe(1);
  expect(await drawn(proposal)).toBe(0);
});
