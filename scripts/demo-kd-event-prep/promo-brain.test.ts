// KD-ELAN-DEMO-SCENARIO: the promo selftest brain goes through the Elanous brain layer (streamLLM model refs), never a
// prompt-mode LLM CLI — the llm-cli-direct ratchet (#42357) counts 0 in the demo scripts; a blocked route moves to the next.
// Expectations are literals (independent of the module's own constants).
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countSource, loadPolicy } from '../ratchets/llm-cli-direct.js';
import { elanousBrain } from './promo.js';

test('no prompt-mode LLM CLI call in the KD demo scripts', () => {
  const policy = loadPolicy();
  const dir = import.meta.dir;
  const counts = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => [f, countSource(readFileSync(join(dir, f), 'utf8'), policy)] as const);
  expect(counts.filter(([, n]) => n > 0)).toEqual([]);
});

test('brain: first route answers → its text; the call carries the model ref and a usage site', async () => {
  const calls: Array<{ model: string; usageSite: string; content: string }> = [];
  const text = await elanousBrain('make a storyboard', { models: ['claude:claude-sonnet-5', 'agy:gemini-4-neon-high'],
    streamLLM: async (messages, _chunk, opts) => { calls.push({ model: opts.model, usageSite: opts.usageSite, content: messages[0]!.content }); return '{"hook":"x"}'; } });
  expect(text).toBe('{"hook":"x"}');
  expect(calls).toEqual([{ model: 'claude:claude-sonnet-5', usageSite: 'kd-event-prep:promo-selftest', content: 'make a storyboard' }]);
});

test('brain: a blocked route (subscription limit marker) or a thrown error moves to the next; all out = error', async () => {
  const seen: string[] = [];
  const text = await elanousBrain('p', { models: ['claude:a', 'agy:b'], streamLLM: async (_m, _c, opts) => {
    seen.push(opts.model);
    return opts.model === 'claude:a' ? 'OK\n\n[LLM PROVIDER BLOCKED] fallback candidates exhausted' : 'answer from agy';
  } });
  expect(text).toBe('answer from agy');
  expect(seen).toEqual(['claude:a', 'agy:b']);
  await expect(elanousBrain('p', { models: ['claude:a'], streamLLM: async () => { throw new Error('429'); } })).rejects.toThrow('no brain answered');
});
