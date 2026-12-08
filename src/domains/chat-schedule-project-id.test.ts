// DESKTOP-CHAT-SCHEDULE-WIDGET FU (12-08 demo): a bound project id is a UUID that may start with a digit.
import { expect, test } from 'bun:test';
import { proposeSchedule } from './chat-schedule.js';

const base = { title: 'Weekly R&D rollup', rule: '0 8 * * 1', timezone: 'Asia/Seoul' };

test('an organ action bound to a UUID project that starts with a digit is proposed', () => {
  const r = proposeSchedule({ ...base, action: { kind: 'organ', organ: 'weekly-rnd-rollup', mission: 'Prepare the weekly package.', project: '45e79f2a-9db3-4f7a-9100-ec3712fb391d' } }, new Date('2026-12-07T15:00:00Z'));
  expect('proposal' in r).toBe(true);
});

test('a project id with spaces or path characters is still refused', () => {
  for (const project of ['../etc', 'a b', '']) {
    const r = proposeSchedule({ ...base, action: { kind: 'organ', organ: 'weekly-rnd-rollup', mission: 'x', project } }, new Date('2026-12-07T15:00:00Z'));
    expect('error' in r).toBe(true);
  }
});
