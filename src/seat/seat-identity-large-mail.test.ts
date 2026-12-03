// SEAT-IDENTITY-WITHOUT-SEAT-STATE follow-up: cross the watcher page boundary with substantial mail input.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { seatStateRoot } from './seat-identity.js';
import { readSeatMailSnapshot } from '../tui/seat-mail-boot.js';
import { readSeatMailMessages } from '../tui/seat-message-receipts.js';

test('folderless TEST seat reads 1001 large mails across two pages without loss', () => {
  const root = mkdtempSync(join(tmpdir(), 'test-seat-large-mail-'));
  const home = join(root, 'home');
  const cwd = join(home, 'elanous-hq', 'seats', 'TEST-HAND-8');
  const msgPath = join(root, 'messages.db');
  mkdirSync(cwd, { recursive: true });
  const store = new MsgStore(msgPath);
  const ids: number[] = [];
  try {
    for (let i = 0; i < 1001; i++) {
      ids.push(store.post({ from: 'TEST-STEWARD', to: 'TEST-HAND-8', kind: 'coord', body: `test-${i}:` + 'x'.repeat(2048) }).id);
    }
  } finally { store.close(); }
  const deps = { home, env: {}, msgPath };
  expect(readSeatMailSnapshot(cwd, deps)).toEqual({ seat: 'TEST-HAND-8', unread: 1001 });
  const first = readSeatMailMessages(cwd, 0, deps)!;
  expect(first.seat).toBe('TEST-HAND-8');
  expect(first.unreadTotal).toBe(1001);
  expect(first.truncated).toBe(true);
  expect(first.messages.map(m => m.id)).toEqual(ids.slice(0, 1000));
  const second = readSeatMailMessages(cwd, first.messages[999]!.id, deps)!;
  expect(second.messages.map(m => m.id)).toEqual(ids.slice(1000));
  expect([...first.messages, ...second.messages].map(m => ({ id: m.id, body: m.body }))).toEqual(
    ids.map((id, i) => ({ id, body: `test-${i}:` + 'x'.repeat(2048) })),
  );
  expect(second.truncated).toBe(false);
  expect(existsSync(join(seatStateRoot(home), 'TEST-HAND-8'))).toBe(false);
});
