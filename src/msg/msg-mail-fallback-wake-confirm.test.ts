// SEAT-QUEUE-PRIORITY-LANES ④ (대표 11-30 05:3x «깨움 확인 실패 3회 = 사건 · 주인 = 우편 집사») — temp ledger · instant sleep ·
// fake wake (no herdr). Literal expectations (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from './msg-store.js';
import { runMailFallback } from './msg-mail-fallback.js';
import { readStewardMailPolicy } from '../kit/mail-route/steward-mail.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function ledger(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wake-confirm-'));
  dirs.push(dir);
  return join(dir, 'messages.db');
}
const policy = { failuresToIncident: 3, incidentTo: 'GUARDIAN' };

async function knock(path: string, result: string): Promise<string> {
  const writer = new MsgStore(path);
  const posted = writer.post({ from: 'CLAUDE-OP', to: 'OP', body: 'b' });
  writer.close();
  return runMailFallback({ messageId: posted.id, recipient: 'OP', from: 'CLAUDE-OP' }, {
    openStore: () => new MsgStore(path), sleep: async () => {}, wakeConfirm: policy,
    wake: async () => ({ result, wake: 'els' }),
  });
}
const incidents = (path: string) => {
  const store = new MsgStore(path);
  try { return store.list('GUARDIAN').map((m) => ({ from: m.from, kind: m.kind, intent: m.intent, refs: m.refs })); } finally { store.close(); }
};

test('the shipped policy reads 3 failures → GUARDIAN', () => {
  expect(readStewardMailPolicy().wakeConfirm).toEqual({ failuresToIncident: 3, incidentTo: 'GUARDIAN' });
});

test('three failed knocks in a row make ONE incident from COS (the OP chief of staff); the fourth starts a new count', async () => {
  const path = ledger();
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  expect(incidents(path)).toEqual([]);
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  const rows = incidents(path);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.from).toBe('COS');
  expect(rows[0]!.kind).toBe('incident');
  expect(rows[0]!.intent).toBe('alert');
  expect(rows[0]!.refs?.slice(0, 2)).toEqual(['case:wake-confirm', 'seat:OP']);
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  expect(incidents(path)).toHaveLength(1);
});

test('a busy pane is alive: busy knocks never count, and a landed knock clears the count', async () => {
  const path = ledger();
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  for (let i = 0; i < 5; i += 1) expect(await knock(path, 'busy')).toBe('knock-failed');
  expect(incidents(path)).toEqual([]);
  expect(await knock(path, 'injected')).toBe('knocked');
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  expect(incidents(path)).toEqual([]);
});

test('a mail already seen (steer) clears the count without a knock', async () => {
  const path = ledger();
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  const writer = new MsgStore(path);
  const posted = writer.post({ from: 'CLAUDE-OP', to: 'OP', body: 'crown' });
  writer.recordReceipt({ messageId: posted.id, recipient: 'OP', state: 'seen', source: 'tui-queue', evidence: 'steer:mail-1-1' });
  writer.close();
  expect(await runMailFallback({ messageId: posted.id, recipient: 'OP', from: 'CLAUDE-OP' }, {
    openStore: () => new MsgStore(path), sleep: async () => {}, wakeConfirm: policy, wake: async () => ({ result: 'no-target' }),
  })).toBe('received');
  expect(await knock(path, 'no-target')).toBe('knock-failed');
  expect(incidents(path)).toEqual([]);
});
