import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../../../src/elanous-config-dir.js';
import { handleSessionsStoreList } from '../../../../../src/nexus/api/sessions-store.js';
import { appendMessage, createSession } from '../../../../../src/session/index.js';
import { conversationTitle } from './conversation-list-labels';

let root: string;
let before: string | undefined;
let sessionRootBefore: string | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attached-chat-title-'));
  before = getElanousConfigDirOverride();
  sessionRootBefore = process.env.ELANOUS_SESSION_ROOT;
  delete process.env.ELANOUS_SESSION_ROOT;
  setElanousConfigDir(root);
});
afterEach(() => {
  if (before === undefined) resetElanousConfigDir(); else setElanousConfigDir(before);
  if (sessionRootBefore === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = sessionRootBefore;
  rmSync(root, { recursive: true, force: true });
});

async function listTitle(path: string, message: string) {
  const chat = createSession({ origin: 'pwa', source: 'pwa', title: `[attached] ${path}` });
  appendMessage(chat.id, { role: 'user', content: message, ts: '2026-12-25T00:00:00.000Z' });
  const response = handleSessionsStoreList(new Request('http://localhost/v1/sessions/store', { headers: { authorization: 'Bearer test' } }), { bearerToken: 'test' } as never);
  expect(response.status).toBe(200);
  const body = await response.json() as { sessions: Array<{ id: string; title: string; preview: string }> };
  const card = body.sessions.find((item) => item.id === chat.id);
  expect(card).toBeDefined();
  return { card: card!, shown: conversationTitle({ id: chat.id, msgCount: 1, lastTurnAt: '', lastMsgPreview: card!.preview }, card!.title) };
}

test('a new file chat shows the person’s words in the list', async () => {
  const { card, shown } = await listTitle('C:\\tmp\\report.pdf', '[attached] C:\\tmp\\report.pdf\nSummarize this report');
  expect(card.title).toBe('Summarize this report');
  expect(shown).toBe('Summarize this report');
});

test('a file without words has no invented stored list title', async () => {
  const { card, shown } = await listTitle('/tmp/report.pdf', '[attached] /tmp/report.pdf');
  expect(card.title).toBe('');
  // With no title the current list falls back to the last message preview.
  expect(shown).toBe('[attached] /tmp/report.pdf');
});
