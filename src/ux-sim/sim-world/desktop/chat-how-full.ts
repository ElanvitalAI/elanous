// CHAT-HOW-FULL — context room and manual shortening through the real session bridge.
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { join } from 'node:path';
import { appendMessage, createSession, loadSession } from '../../../session/index.js';
import { toLLM } from '../../../session/chat.js';
import { compactNextTuiSession } from '../../../tui/slash/compact.js';
import { CHAT_DEFAULTS } from '../../../user-config/chat.js';
import { runContextRoomUsageScenario } from './chat-how-full-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-HOW-FULL',
  title: 'Context panel shows room usage and what consumes it',
  async run(ctx) {
    const room = await runContextRoomUsageScenario(ctx);
    if (!room.ok) return room;

    const root = join(ctx.universeRoot, 'chat-how-full-sessions');
    const previousRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = root;
    try {
      const id = createSession({ source: 'tui' }, root).id;
      const task = 'Build the customer ledger migration';
      const file = '[file customer-records.csv]\ncustomer_id,account_email\nC-417,alice@example.test';
      appendMessage(id, { role: 'user', content: task, ts: '0' }, root);
      appendMessage(id, { role: 'assistant', content: 'I will inspect the file.', ts: '1' }, root);
      appendMessage(id, { role: 'user', content: file, ts: '2' }, root);
      for (let i = 0; i < 16; i++) {
        appendMessage(id, { role: i % 2 ? 'assistant' : 'user', content: `ledger message ${i}`, ts: String(i + 3) }, root);
      }
      const before = loadSession(id, root);
      ok(before, 'session exists before shortening');
      const recent = toLLM(before.messages).slice(-10);
      equal(recent.length, 10);
      ok(!recent.some(m => m.content === task || m.content === file), 'task and file are outside the recent tail');

      const result = await compactNextTuiSession(id, { force: true }, {
        config: CHAT_DEFAULTS.autoCompact,
        modelId: 'fake',
        provider: {
          async summarize(args) { return { summary: 'older discussion', sourceMessageCount: args.messages.length }; },
          getContextWindow: () => 32000,
          getAutoCompactThreshold: () => 0.8,
        },
      });
      equal(result.fired, true, `manual shortening must fire: ${result.reason}`);
      const after = loadSession(id, root);
      ok(after, 'session exists after shortening');
      const messages = toLLM(after.messages);
      ok(messages.some(m => m.role === 'user' && m.content === task), 'task survives shortening');
      ok(messages.some(m => m.role === 'user' && m.content === file), 'file survives shortening');
      deepStrictEqual(messages.slice(-10), recent, 'the last ten messages survive unchanged and in order');
      ctx.recorder.event('chat-how-full.manual-shortening', { fired: result.fired, taskKept: true, fileKept: true, recentKept: recent.length });
      return { ok: true };
    } finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = previousRoot;
    }
  },
}];
