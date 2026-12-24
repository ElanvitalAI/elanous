import { expect, test } from 'bun:test';
import { settleActs } from './doors.js';

test('a stopped saturated door stays open without a confirming attempt', () => {
  const door = { act: 'wait-notice', cause: 'receiver-saturated GATE-DESK', times: 2, tried_at: '2026-12-23T11:27:00.000Z', all: true, prs: ['49512@7457f67d8a51', '51113@7e439ed9e329'] };
  expect(settleActs([door], [], Date.parse('2026-12-24T00:00:00Z'), { after: 2, probe_hours: 6, owner: 'TC', severity: 'P1' })).toEqual([door]);
});
