import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seatBellPath } from '../../msg/seat-bell.js';
import { MsgStore } from '../../msg/msg-store.js';
import { AUTO_REPLY_OFF, autoReplyPolicyFrom, readAutoReplyPolicy } from './auto-reply.js';
import { readerRegistryFrom } from './readers.js';

describe('auto-reply policy (MAIL-AUTO-REPLY-INVARIANT)', () => {
  test('the shipped table parses · kinds live in YAML', () => {
    const p = readAutoReplyPolicy();
    expect(p.problems).toEqual([]);
    expect([...p.replyKinds].sort()).toEqual(['receipt', 'reply', 'template']);
    expect(p.wakeKinds.has('wake')).toBe(true);
    expect(p.selfWake).toBe(true);
    expect(autoReplyPolicyFrom({ schema: 'x' }).problems).toEqual(['schema must be mail-auto-reply/1']);
  });

  test('a door self mail that is not an ask is a bell, not a row · an ask still arrives', () => {
    const s = new MsgStore(':memory:');
    expect(s.post({ from: 'TC', to: 'TC', kind: 'event', body: 'tick', door: 'graph:tc-super-agent' }, { outcome: true })).toEqual({ consumed: 'wake', from: 'TC', to: 'TC' });
    expect(s.post({ from: 'TC', to: 'TC', kind: 'request', body: 'run the validation', door: 'graph:tc-super-agent' }).id).not.toBe(0);
    expect(s.list('TC', 0, 10, { includeAcked: true }).map((m) => m.body)).toEqual(['run the validation']);
  });

  test('an urgent prefix (🚨) or a first-class mail is never consumed', () => {
    const reg = readerRegistryFrom({ policy: { schema: 'mail-readers/1', urgent_body_prefixes: ['🚨'] }, dormantRoutes: {}, actors: new Map() });
    const s = new MsgStore(':memory:', { readers: reg, readerProbe: () => false });
    expect(s.post({ from: 'TC', to: 'TC', kind: 'event', body: '🚨 tick failed', door: 'graph:tc-super-agent' }).id).not.toBe(0);
    expect(s.post({ from: 'TC', to: 'TC', kind: 'event', body: 'p0 tick', priority: 1, door: 'graph:tc-super-agent' }).id).not.toBe(0);
  });

  test('the policy decides — an empty table consumes nothing', () => {
    const s = new MsgStore(':memory:', { autoReply: AUTO_REPLY_OFF });
    const req = s.post({ from: 'UX', to: 'MK', kind: 'request', body: 'Figma 시안', door: 'graph:ux-super-agent' });
    expect(s.post({ from: 'MK', to: 'UX', kind: 'reply', body: '[MK 기관 접수]', door: 'graph:mk-super-agent', replyTo: req.id }).id).not.toBe(0);
    expect(s.post({ from: 'TC', to: 'TC', kind: 'event', body: 'tick', door: 'graph:tc-super-agent' }).id).not.toBe(0);
  });

  test('a single self-wake post on a file ledger rings the seat bell with no later write', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-reply-bell-'));
    try {
      const db = join(dir, 'messages.db');
      const s = new MsgStore(db, { readers: null, addressBook: null, cosDoor: null });
      expect(s.post({ from: 'TC', to: 'TC', kind: 'event', body: 'tick', door: 'graph:tc-super-agent' }, { outcome: true })).toEqual({ consumed: 'wake', from: 'TC', to: 'TC' });
      expect(existsSync(seatBellPath(db, 'TC'))).toBe(true);
      s.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('answer-of-answer follows the policy kinds: «reply» in the table = no receipt for the answer · dropped = a receipt row', () => {
    const base = autoReplyPolicyFrom({ schema: 'mail-auto-reply/1', reply_kinds: ['reply', 'receipt', 'template'], rejection_kinds: ['rejection'], wake_kinds: ['wake'], self_wake: true });
    const narrow = autoReplyPolicyFrom({ schema: 'mail-auto-reply/1', reply_kinds: ['receipt'], rejection_kinds: ['rejection'], wake_kinds: ['wake'], self_wake: true });
    for (const [policy, receipts] of [[base, 0], [narrow, 1]] as const) {
      const s = new MsgStore(':memory:', { autoReply: policy });
      const req = s.post({ from: 'MK', to: 'UX', kind: 'request', body: 'Inspect', door: 'graph:mk-super-agent' });
      const old = s.post({ from: 'UX', to: 'MK', kind: 'reply', body: 'on it', replyTo: req.id });   // an older answer row
      s.db.query('UPDATE msg_messages SET door = ? WHERE id = ?').run('graph:ux-super-agent', old.id);
      expect(s.post({ from: 'MK', to: 'UX', kind: 'reply', body: 'thanks', door: 'graph:mk-super-agent', replyTo: old.id }, { outcome: true })).toMatchObject({ consumed: receipts === 0 ? 'reply-loop' : 'receipt', originalId: old.id });
      expect((s.db.query("SELECT COUNT(*) AS n FROM msg_receipts WHERE message_id = ? AND state = 'accepted'").get(old.id) as { n: number }).n).toBe(receipts);
      expect((s.db.query('SELECT COUNT(*) AS n FROM msg_messages').get() as { n: number }).n).toBe(2);   // the answer-of-answer is never a row
    }
  });

});
