import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_DEFAULTS } from '../user-config/chat.js';
import { resetAutoCompactStateForTest } from '../compact/auto-state.js';
import type { CompactProvider } from '../compact/provider.js';
import { appendMessage, createSession, loadSession, type SerializedMessage } from './index.js';
import { compactSessionHistory } from './compact-session.js';

test('compaction retains interleaved human, tool and displayed reply order after reload', async () => {
  const root = mkdtempSync(join(tmpdir(), 'compact-audit-order-'));
  try {
    const session = createSession({ source: 'tui', model: 'test' }, root);
    const rows: SerializedMessage[] = [
      { role: 'user', content: 'question', ts: '1' },
      { role: 'tool', content: 'tool-before', ts: '2' },
      { role: 'user', content: 'steer', ts: '3' },
      { role: 'tool', content: 'tool-after', ts: '4' },
      { role: 'assistant', content: 'answer', ts: '5', replyFinal: true },
      { role: 'user', content: 'tail question', ts: '6' },
      { role: 'assistant', content: 'tail answer', ts: '7', replyFinal: true },
    ];
    for (const row of rows) appendMessage(session.id, row, root);
    const provider: CompactProvider = {
      async summarize(args) { return { summary: 'summary', sourceMessageCount: args.messages.length }; },
      getContextWindow: () => 32000,
      getAutoCompactThreshold: () => 0.8,
    };
    const result = await compactSessionHistory(session.id, {
      root, config: { ...CHAT_DEFAULTS.autoCompact, preserveLastN: 2 }, force: true, provider,
    });
    expect(result.fired).toBe(true);
    const after = loadSession(session.id, root)!.messages;
    expect(after.filter(row => rows.some(original => original.content === row.content)).map(row => row.content))
      .toEqual(rows.map(row => row.content));
    expect(after.find(row => row.content === 'answer')?.compactedReply).toBe(true);
  } finally {
    resetAutoCompactStateForTest();
    rmSync(root, { recursive: true, force: true });
  }
});
