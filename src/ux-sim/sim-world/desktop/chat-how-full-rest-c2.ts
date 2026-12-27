// CHAT-HOW-FULL-REST-C2 — exercise the real manual TUI compaction door with a fake summarizer.
import { deepStrictEqual, equal } from 'node:assert/strict';
import { join } from 'node:path';
import { appendMessage, createSession, loadSession } from '../../../session/index.js';
import { toLLM } from '../../../session/chat.js';
import { compactNextTuiSession } from '../../../tui/slash/compact.js';
import { CHAT_DEFAULTS } from '../../../user-config/chat.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-HOW-FULL-REST-C2',
  title: 'Manual compaction keeps ten recent messages',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'sessions');
    const saved = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = root;
    try {
      const id = createSession({ source: 'tui' }, root).id;
      const taskAndFiles = 'Task: Build the small bridge\nFiles: src/bridge.ts, docs/bridge.md';
      appendMessage(id, { role: 'user', content: taskAndFiles, ts: '0' }, root);
      for (let i = 0; i < 16; i++) appendMessage(id, { role: 'assistant', content: `message ${i}`, ts: String(i + 1) }, root);
      const result = await compactNextTuiSession(id, { force: true }, {
        config: CHAT_DEFAULTS.autoCompact,
        modelId: 'fake',
        provider: {
          async summarize(args) { return { summary: 'older discussion', sourceMessageCount: args.messages.length }; },
          getContextWindow: () => 32000,
          getAutoCompactThreshold: () => 0.8,
        },
      });
      equal(result.fired, true);
      const rows = loadSession(id, root);
      if (!rows) throw new Error('session missing after compaction');
      const messages = toLLM(rows.messages);
      deepStrictEqual(messages.slice(-10).map(m => m.content), [
        'message 6', 'message 7', 'message 8', 'message 9', 'message 10',
        'message 11', 'message 12', 'message 13', 'message 14', 'message 15',
      ]);
      const preservedTaskFiles = messages.some(m => m.role === 'user' && m.content === taskAndFiles);
      equal(preservedTaskFiles, true, 'shorten must preserve the task and file list');
      ctx.recorder.event('manual-compact.recent-ten', {
        fired: result.fired,
        count: messages.slice(-10).length,
        preservedTaskFiles,
        task: 'Build the small bridge',
        files: ['src/bridge.ts', 'docs/bridge.md'],
      });

      const c2 = createSession({ source: 'tui' }, root).id;
      appendMessage(c2, { role: 'user', content: 'Build the customer ledger migration', ts: '0' }, root);
      for (let i = 0; i < 5; i++) appendMessage(c2, { role: 'assistant', content: `earlier context ${i}`, ts: String(i + 1) }, root);
      appendMessage(c2, {
        role: 'user',
        content: '[file customer-records.csv]\ncustomer_id,account_email\nC-417,alice@example.test',
        ts: '6',
      }, root);
      appendMessage(c2, {
        role: 'assistant',
        content: 'CHAT-HOW-FULL already delivered: preserve the customer ledger totals',
        ts: '7',
      }, root);
      for (let i = 0; i < 7; i++) {
        appendMessage(c2, { role: 'assistant', content: `CHAT-HOW-FULL remaining piece ${i}`, ts: String(i + 8) }, root);
      }
      appendMessage(c2, {
        role: 'user',
        content: 'CHAT-HOW-FULL C2: Pressing shorten keeps the task, the files and the last ten messages',
        ts: '15',
      }, root);

      const beforeC2 = loadSession(c2, root);
      if (!beforeC2) throw new Error('U1 expected the synthetic CHAT-HOW-FULL C2 session before shortening');
      const pinnedBefore = beforeC2.messages.find(m =>
        m.content === 'CHAT-HOW-FULL already delivered: preserve the customer ledger totals'
      );
      if (!pinnedBefore) throw new Error('E1 expected the previously delivered CHAT-HOW-FULL piece before C2');

      const c2Result = await compactNextTuiSession(c2, { force: true }, {
        config: CHAT_DEFAULTS.autoCompact,
        modelId: 'fake',
        provider: {
          async summarize(args) { return { summary: 'older discussion', sourceMessageCount: args.messages.length }; },
          getContextWindow: () => 32000,
          getAutoCompactThreshold: () => 0.8,
        },
      });
      equal(c2Result.fired, true, `U1 expected shortening to fire; observed ${JSON.stringify(c2Result)}`);

      const afterC2 = loadSession(c2, root);
      if (!afterC2) throw new Error('U1 expected the synthetic CHAT-HOW-FULL C2 session after shortening');
      const c2Messages = toLLM(afterC2.messages);
      equal(
        c2Messages.some(m => m.role === 'user' && m.content === 'Build the customer ledger migration'),
        true,
        `C1 expected the task to survive shortening; observed ${JSON.stringify(c2Messages.map(m => m.content))}`,
      );
      equal(
        c2Messages.some(m => m.role === 'user' && m.content === '[file customer-records.csv]\ncustomer_id,account_email\nC-417,alice@example.test'),
        true,
        `C1 expected the customer file to survive shortening; observed ${JSON.stringify(c2Messages.map(m => m.content))}`,
      );

      const pinnedAfter = afterC2.messages.find(m =>
        m.content === 'CHAT-HOW-FULL already delivered: preserve the customer ledger totals'
      );
      deepStrictEqual(
        pinnedAfter,
        pinnedBefore,
        `E1 expected the previously delivered piece unchanged; expected ${JSON.stringify(pinnedBefore)}, observed ${JSON.stringify(pinnedAfter)}`,
      );

      const expectedC2Recent = [
        '[file customer-records.csv]\ncustomer_id,account_email\nC-417,alice@example.test',
        'CHAT-HOW-FULL already delivered: preserve the customer ledger totals',
        'CHAT-HOW-FULL remaining piece 0',
        'CHAT-HOW-FULL remaining piece 1',
        'CHAT-HOW-FULL remaining piece 2',
        'CHAT-HOW-FULL remaining piece 3',
        'CHAT-HOW-FULL remaining piece 4',
        'CHAT-HOW-FULL remaining piece 5',
        'CHAT-HOW-FULL remaining piece 6',
        'CHAT-HOW-FULL C2: Pressing shorten keeps the task, the files and the last ten messages',
      ];
      const observedC2Recent = c2Messages.slice(-10).map(m => m.content);
      deepStrictEqual(
        observedC2Recent,
        expectedC2Recent,
        `U1 expected the C2 entry to retain the exact last ten messages; expected ${JSON.stringify(expectedC2Recent)}, observed ${JSON.stringify(observedC2Recent)}`,
      );
      ctx.recorder.event('manual-compact.c2.task-files-pinned', {
        fired: c2Result.fired,
        task: c2Messages.some(m => m.content === 'Build the customer ledger migration'),
        file: c2Messages.some(m => m.content === '[file customer-records.csv]\ncustomer_id,account_email\nC-417,alice@example.test'),
        recentTen: observedC2Recent.length,
      });
      return { ok: true };
    } finally {
      if (saved === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = saved;
    }
  },
}];
