import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { appendMessage, createSession, loadSession } from '../../../session/index.js';
import { createInputLagRepair, repairInputLag } from '../../../tui/input-lag-repair.js';
import { LOOP_STALL_MS } from '../../../tui/loop-watchdog.js';
import { CHAT_DEFAULTS } from '../../../user-config/chat.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseStall(stateRoot: string, failure: 'null' | 'throw' | 'probe' | 'unavailable') {
  const previous = process.env.ELANOUS_SESSION_ROOT;
  const root = join(stateRoot, 'sessions');
  process.env.ELANOUS_SESSION_ROOT = root;
  try {
    const sessionId = createSession({ source: 'tui' }, root).id;
    const config = CHAT_DEFAULTS.autoCompact;
    const ts = new Date().toISOString();
    const request = 'Retain the original instruction';
    appendMessage(sessionId, { role: 'user', content: request, ts }, root);
    const capacity = config.preserveLastN ** 2;
    for (let i = 0; i < capacity * config.preserveLastN; i++) {
      appendMessage(sessionId, { role: 'assistant', content: `step ${i} ${'detail '.repeat(capacity)}`, ts }, root);
    }
    const read = () => loadSession(sessionId, root)!.messages;
    const before = read();
    const repair = createInputLagRepair();
    repair.noteStall(sessionId, LOOP_STALL_MS);
    equal(repair.claim(sessionId), null);
    repair.noteStall(sessionId, LOOP_STALL_MS + config.preserveLastN);
    const trigger = repair.claim(sessionId);
    ok(trigger);
    const mailPath = join(stateRoot, 'alerts.db');
    const attempts: number[] = [];
    const result = await repairInputLag({ stateRoot, sessionId, ...trigger }, {
      mailPath, config,
      provider: {
        getContextWindow: () => capacity,
        getAutoCompactThreshold: () => config.triggerRatio,
        async summarize({ messages, preserveLastN }) {
          const count = messages.length - preserveLastN!;
          attempts.push(count);
          if (failure === 'unavailable') return null;
          if (failure !== 'probe' && count > capacity) {
            if (failure === 'throw') throw new Error('oversize transcript');
            return null;
          }
          return { summary: 'Completed earlier steps', sourceMessageCount: count };
        },
      },
    });
    const after = read();
    if (failure === 'unavailable') {
      equal(result.fired, false);
      equal(result.reason, 'no-op');
      deepStrictEqual(after, before);
      equal(result.receiptWritten, true);
      ok(existsSync(mailPath));
      return { failure, attempts, before: before.length, after: after.length };
    }
    equal(result.fired, true, JSON.stringify({ attempts, reason: result.reason }));
    if (failure !== 'probe') ok(attempts[0]! > capacity && attempts.at(-1)! <= capacity);
    ok(after.length < before.length);
    ok(after.some(row => row.role === 'system' && row.content.includes('Completed earlier steps')));
    deepStrictEqual(after.find(row => row.role === 'user'), before[0]);
    const tail = before.slice(attempts.at(-1)!);
    deepStrictEqual(after.slice(-tail.length), tail);
    equal(result.receiptWritten, true);
    equal(existsSync(mailPath), false);
    return { failure, attempts, before: before.length, after: after.length };
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SESSION_ROOT;
    else process.env.ELANOUS_SESSION_ROOT = previous;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-STALL-COMPACTION-NOOP',
  title: 'Loop stall compacts a smaller prefix when a long transcript exceeds provider capacity',
  async run(ctx) {
    for (const mode of ['null', 'throw'] as const) {
      ctx.recorder.event('stall.compaction', await exerciseStall(ctx.universeRoot, mode));
    }
    return { ok: true };
  },
}];
