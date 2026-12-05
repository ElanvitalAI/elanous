/**
 * SIM — COMPACT-OVERCAP-ARCHIVE-TOOL-RESULT (12-05 prod).
 * (a) compaction-still-over-cap:archive-tool-result — tool results already short stubs, wire still ~4k over.
 * (b) compaction-no-op — every text is under the 8k mixed-text rung, wire still over 400k.
 * Both must leave the request ≤ maxChars. System, the current user turn, and the last two messages stay whole.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUEST_SIZE_MAX_CHARS, shrinkOverCapMessages } from './request-size-guard.js';
import type { LLMMessage } from '../llm/types.js';

const measure = (messages: LLMMessage[]) => JSON.stringify(messages).length;

function tail(): LLMMessage[] {
  return [
    { role: 'assistant', content: 'tail-a' },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tail', content: 'tail-b' }] },
  ];
}

describe('SIM shrink over cap — the two 12-05 shapes', () => {
  test('(b) compaction-no-op: many under-8k in-turn texts fit without touching the current user or the tail', async () => {
    const current = 'investigate the over-cap turn';
    const messages: LLMMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: current },
      ...Array.from({ length: 95 }, (_, i) => ({ role: 'assistant' as const, content: `note ${i}\n${'a'.repeat(4_500)}` })),
      ...tail(),
    ];
    expect(measure(messages) > REQUEST_SIZE_MAX_CHARS).toBe(true);
    expect(messages.every(message => typeof message.content !== 'string' || message.content.length < 8_000)).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'overcap-noop-'));
    const shrunk = await shrinkOverCapMessages(messages, measure, REQUEST_SIZE_MAX_CHARS, { sessionId: 'noop', archiveDir: dir });
    expect(shrunk).not.toBe(null);
    expect(shrunk!.reason).toBe('shrink-over-cap-text');
    expect(measure(shrunk!.messages) <= REQUEST_SIZE_MAX_CHARS).toBe(true);
    expect(shrunk!.messages[1]!.content).toBe(current);
    expect(shrunk!.messages.slice(-2)).toEqual(messages.slice(-2));
    expect(shrunk!.messages[0]!.content).toBe('sys');
  });

  test('(a) archive-tool-result still over: short tool stubs cannot close a 4k gap, in-turn text can', async () => {
    const current = 'keep going';
    const stub = '[Full output (12 chars) saved to: /archive] [tool_use_id: old]';
    const messages: LLMMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: current },
      ...Array.from({ length: 20 }, (_, i) => ({
        role: 'user' as const,
        content: [{ type: 'tool_result' as const, tool_use_id: `t${i}`, content: stub }],
      })),
      ...Array.from({ length: 100 }, (_, i) => ({ role: 'assistant' as const, content: `step ${i}\n${'b'.repeat(4_500)}` })),
      ...tail(),
    ];
    const before = measure(messages);
    expect(before > REQUEST_SIZE_MAX_CHARS).toBe(true);
    expect(before - REQUEST_SIZE_MAX_CHARS).toBeGreaterThan(1_000);
    const dir = mkdtempSync(join(tmpdir(), 'overcap-still-'));
    const shrunk = await shrinkOverCapMessages(messages, measure, REQUEST_SIZE_MAX_CHARS, { sessionId: 'still', archiveDir: dir });
    expect(shrunk).not.toBe(null);
    expect(measure(shrunk!.messages) <= REQUEST_SIZE_MAX_CHARS).toBe(true);
    expect(shrunk!.messages[1]!.content).toBe(current);
    expect(shrunk!.messages.slice(-2)).toEqual(messages.slice(-2));
  });

  test('protected text alone over the cap stays fail-closed', async () => {
    const messages: LLMMessage[] = [
      { role: 'system', content: 's'.repeat(REQUEST_SIZE_MAX_CHARS) },
      { role: 'user', content: 'now' },
      { role: 'assistant', content: 'tail' },
    ];
    const dir = mkdtempSync(join(tmpdir(), 'overcap-closed-'));
    expect(await shrinkOverCapMessages(messages, measure, REQUEST_SIZE_MAX_CHARS, { archiveDir: dir })).toBe(null);
  });
});
