import { expect, test } from 'bun:test';
import { applyToolProfile, parseToolProfile } from '../agent/tool-profile.js';
import { PROPOSE_SCHEDULE_SPEC, proposeSchedule } from './chat-schedule.js';

test('schedule tool is available initially and explains confirmation and unsupported one-off requests', () => {
  const { tools } = applyToolProfile([PROPOSE_SCHEDULE_SPEC], parseToolProfile('coding'));
  expect(tools?.map(tool => tool.name)).toEqual(['propose_schedule']);
  expect(PROPOSE_SCHEDULE_SPEC.description).toContain('every morning');
  expect(PROPOSE_SCHEDULE_SPEC.description).toContain('매일 아침 9시에');
  expect(PROPOSE_SCHEDULE_SPEC.description).toContain('in two hours');
  expect(PROPOSE_SCHEDULE_SPEC.description).toContain('until the person presses Set');
});

test('a daily proposal previews daily runs', () => {
  const result = proposeSchedule({ title: 'Daily report', action: { kind: 'prompt', text: 'Prepare a report' }, rule: '0 9 * * *', timezone: 'Asia/Seoul' }, new Date('2026-12-07T00:00:00Z'));
  expect('proposal' in result && result.proposal.humanRule).toBe('Every day 09:00 KST');
  expect('proposal' in result && result.proposal.nextRuns).toEqual(['2026-12-08T00:00:00.000Z', '2026-12-09T00:00:00.000Z', '2026-12-10T00:00:00.000Z']);
});

test('a weekly proposal previews the expected instants without registering a schedule', () => {
  const result = proposeSchedule({ title: 'Weekly report', action: { kind: 'prompt', text: 'Prepare a report' }, rule: '0 9 * * 1', timezone: 'Asia/Seoul' }, new Date('2026-12-07T00:00:00Z'));
  expect('proposal' in result && result.proposal.nextRuns).toEqual(['2026-12-14T00:00:00.000Z', '2026-12-21T00:00:00.000Z', '2026-12-28T00:00:00.000Z']);
});

test('weekday ranges preview weekdays and reject invalid ranges', () => {
  const args = { title: 'Standup digest', action: { kind: 'prompt', text: 'Prepare a digest' }, rule: '30 8 * * 1-5', timezone: 'Asia/Seoul' };
  const now = new Date('2026-12-10T23:00:00Z');
  const result = proposeSchedule(args, now);
  expect('proposal' in result && result.proposal.humanRule).toBe('Every Monday–Friday 08:30 KST');
  expect('proposal' in result && result.proposal.nextRuns).toEqual(['2026-12-10T23:30:00.000Z', '2026-12-13T23:30:00.000Z', '2026-12-14T23:30:00.000Z']);
  for (const weekday of ['5-1', '0-7', '1-5/2', '']) expect(proposeSchedule({ ...args, rule: `30 8 * * ${weekday}` }, now)).toHaveProperty('error');
});

test('without a timezone the zone of this computer is used', () => {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = proposeSchedule({ title: 'Weekly report', action: { kind: 'prompt', text: 'Prepare a report' }, rule: '0 9 * * 1' });
  expect('proposal' in result && result.proposal.timezone).toBe(own);
  expect(proposeSchedule({ title: 'x', action: { kind: 'prompt', text: 'y' }, rule: '0 9 * * 1', timezone: 'Mars/Base' })).toEqual({ error: 'Timezone Mars/Base is not allowed by policy.' });
});
