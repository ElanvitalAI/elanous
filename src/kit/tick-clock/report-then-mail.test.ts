import { expect, test } from 'bun:test';
import { reportThenMail } from './report-then-mail.js';
import type { OwnInboxPassReport } from '../../loop-agent/own-inbox-pass.js';

test('guardian pulse records the empty inbox result instead of omitting it', async () => {
  const writes: object[] = [];
  const inbox: OwnInboxPassReport = { read: 0, answered: 0, seen: 0, bus: [], failed: [],
    hands: { open: 0, resolved: [], escalated: [], failed: [] },
    fold: { run: '', scanned: 0, info: 0, answered: 0, questions: 0, notes: [], seen: 0, handsClosed: 0 },
    busRead: 0, busAcked: [] };
  await reportThenMail({}, { startedMs: 0, endPolicy: 'end', policies: { end: 10 }, clock: () => 0,
    write: async r => { writes.push(structuredClone(r)); }, mail: async () => inbox });
  expect(writes).toHaveLength(2);
  expect(writes[0]).toMatchObject({ inbox: { pending: true } });
  expect(writes[1]).toMatchObject({ inbox: { read: 0, answered: 0, failed: [] } });
});

test('guardian pulse reports unavailable inbox without treating it as empty', async () => {
  const writes: object[] = [];
  await reportThenMail({}, { startedMs: 0, endPolicy: 'end', policies: { end: 10 }, clock: () => 0,
    write: async r => { writes.push(structuredClone(r)); }, mail: async () => null });
  expect(writes[1]).toMatchObject({ inbox: { skipped: 'unavailable' } });
});
