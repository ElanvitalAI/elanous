import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEventRulesApi } from './event-rules.js';

test('the rule door accepts a one-off phone reminder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'event-rule-time-'));
  const api = createEventRulesApi({ dir: root, root, hands: {} as never });
  try {
    const response = await api.owner(new Request('http://localhost/v1/event-rules', {
      method: 'POST',
      body: JSON.stringify({ do: 'add', rule: { name: 'Reminder', trigger: 'time', action: 'notify', target: 'phone', time: '09:00', date: '2027-01-01', timezone: 'Asia/Seoul' } }),
    }));
    const body = await response.text();
    expect({ status: response.status, body }).toMatchObject({ status: 200 });
  } finally {
    api.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a scheduled reminder keeps its destination and is recorded once after restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'event-rule-time-open-'));
  let now = Date.parse('2027-01-01T08:55:00+09:00');
  let api = createEventRulesApi({ dir: root, root, now: () => now, hands: {} as never });
  try {
    const response = await api.owner(new Request('http://localhost/v1/event-rules', {
      method: 'POST', body: JSON.stringify({ do: 'add', rule: { name: 'Reminder', trigger: 'time', action: 'notify', target: 'phone', time: '09:00', date: '2027-01-01', timezone: 'Asia/Seoul', more: { open: 'https://example.org/path' } } }),
    }));
    expect(response.status).toBe(200);
    api.stop();
    api = createEventRulesApi({ dir: root, root, now: () => now, hands: {} as never });
    const before = await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as { rules: unknown[] };
    expect(before.rules).toMatchObject([{ trigger: 'time', time: '09:00', date: '2027-01-01', more: { open: 'https://example.org/path' } }]);
    now = Date.parse('2027-01-01T09:00:00+09:00');
    api.wake(); api.wake();
    const after = await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as { records: { at: number }[] };
    expect(after.records).toHaveLength(1);
    expect(after.records[0]!.at).toBe(Date.parse('2027-01-01T09:00:00+09:00'));
  } finally {
    api.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a weekday reminder follows the latest phone zone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'event-rule-zone-'));
  let now = Date.parse('2027-01-04T08:00:00+09:00');
  let zone = 'Asia/Seoul';
  const api = createEventRulesApi({ dir: root, root, now: () => now, phoneZone: () => zone, hands: {} as never });
  try {
    const response = await api.owner(new Request('http://localhost/v1/event-rules', {
      method: 'POST', body: JSON.stringify({ do: 'add', rule: { name: 'Reminder', trigger: 'time', action: 'notify', target: 'phone', time: '09:00', days: [1, 2], timezone: 'Asia/Seoul' } }),
    }));
    expect(response.status).toBe(200);
    now = Date.parse('2027-01-04T09:00:00+09:00'); api.wake();
    zone = 'Australia/Sydney';
    now = Date.parse('2027-01-05T09:00:00+11:00'); api.wake();
    const list = await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as { records: { at: number }[] };
    expect(list.records.map(record => record.at).sort()).toEqual([
      Date.parse('2027-01-04T09:00:00+09:00'), Date.parse('2027-01-05T09:00:00+11:00'),
    ].sort());
  } finally {
    api.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('waking within lateness records the due minute only once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'event-rule-wake-'));
  let now = Date.parse('2027-01-01T08:55:00+09:00');
  const api = createEventRulesApi({ dir: root, root, now: () => now, hands: {} as never });
  try {
    const response = await api.owner(new Request('http://localhost/v1/event-rules', {
      method: 'POST', body: JSON.stringify({ do: 'add', rule: { name: 'Reminder', trigger: 'time', action: 'notify', target: 'phone', time: '09:00', date: '2027-01-01', timezone: 'Asia/Seoul' } }),
    }));
    expect(response.status).toBe(200);
    now = Date.parse('2027-01-01T09:10:00+09:00');
    api.wake();
    api.wake();
    const list = await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as { records: { at: number }[] };
    expect(list.records).toHaveLength(1);
    expect(list.records[0]!.at).toBe(Date.parse('2027-01-01T09:00:00+09:00'));
    now = Date.parse('2027-01-02T09:00:00+09:00');
    api.wake();
    const after = await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as { rules: unknown[] };
    expect(after.rules).toHaveLength(0);
  } finally {
    api.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
