// GUARDIAN-INBOX-BACKLOG — the agent's own informational rows (12-17 GUARDIAN unread 1,524: self events 1,225 · alias-routed replies
// 149) are marked seen per tick, bounded and oldest first · a self-sent request / decision / needs-ack row stays · another sender's
// info is not this step's. Literal expectations.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { ackSelfInformational, answerOwnInbox, parseOwnInboxPolicy } from './own-inbox.js';

const root = mkdtempSync(join(tmpdir(), 'own-inbox-self-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const acked = (s: MsgStore, id: number): boolean => !!s.db.query('SELECT 1 FROM msg_message_acks WHERE message_id = ? AND recipient = ?').get(id, 'GUARDIAN');

test('REPLAY 12-17: self events · alias-routed replies → seen (oldest first, capped) · self asks and other senders stay', () => {
  const store = new MsgStore(join(root, 'a', 'messages.db'));
  try {
    const ev = [1, 2, 3].map(i => store.post({ from: 'GUARDIAN', to: 'GUARDIAN', kind: 'event', intent: 'info', body: `[사건 land-lane-host-dropped:${i}]` }, { dedupe: false }).id);
    const rep = store.post({ from: 'GUARDIAN', to: 'GUARDIAN', kind: 'reply', body: '[forwarded from RES] 경로 갱신', refs: ['forwarded-from:RES'] }, { dedupe: false }).id;
    const ask = store.post({ from: 'GUARDIAN', to: 'GUARDIAN', kind: 'request', intent: 'decision', body: '[HQ CPU] daemons 6139 > 3600' }, { dedupe: false }).id;
    const other = store.post({ from: 'RES', to: 'GUARDIAN', kind: 'report', intent: 'info', body: 'host-ready red 3' }, { dedupe: false }).id;
    expect(ackSelfInformational(store, 'GUARDIAN', 2)).toBe(2);
    expect([ev[0], ev[1], ev[2]].map(id => acked(store, id!))).toEqual([true, true, false]);
    expect(ackSelfInformational(store, 'GUARDIAN', 200)).toBe(2);
    expect(acked(store, ev[2]!)).toBe(true);
    expect(acked(store, rep)).toBe(true);
    expect(acked(store, ask)).toBe(false);
    expect(acked(store, other)).toBe(false);
    expect(ackSelfInformational(store, 'GUARDIAN', 200)).toBe(0);
  } finally { store.close(); }
});

test('the tick door runs it: one answerOwnInbox pass marks the self rows seen without a voice turn on them', async () => {
  const store = new MsgStore(join(root, 'b', 'messages.db'));
  try {
    const ev = store.post({ from: 'GUARDIAN', to: 'GUARDIAN', kind: 'event', intent: 'info', body: '[사건 hq-standby-not-ready]' }, { dedupe: false }).id;
    const voiced: string[] = [];
    const rep = await answerOwnInbox({ address: 'GUARDIAN', store, l0: 'OP', now: new Date(), voice: async m => { voiced.push(String(m.id)); return { reply: 'x', refs: [], folded: false }; } });
    expect(voiced).toEqual([]);
    expect(rep.seen).toBe(1);
    expect(acked(store, ev)).toBe(true);
  } finally { store.close(); }
});

test('policy knob: absent = 200 (fail-closed row) · present must be a positive integer', () => {
  expect(parseOwnInboxPolicy('version: 1\nmax_bundled_replies_per_tick: 12\npending_fetch_max: 40\n').selfInfoAckPerTick).toBe(200);
  expect(parseOwnInboxPolicy('version: 1\nmax_bundled_replies_per_tick: 12\npending_fetch_max: 40\nself_info_ack_per_tick: 50\n').selfInfoAckPerTick).toBe(50);
  expect(() => parseOwnInboxPolicy('version: 1\nmax_bundled_replies_per_tick: 12\npending_fetch_max: 40\nself_info_ack_per_tick: 0\n')).toThrow();
});
