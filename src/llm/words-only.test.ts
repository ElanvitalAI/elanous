import { expect, test } from 'bun:test';
import { askForGuest, askModel, plainWhy, type Stream } from '../exec-requests/ask-model.js';
import { streamLLM } from '../llm.js';
import { ACP_LLM_BACKENDS } from './acp-llm/backends.js';
import type { LLMOpts, LLMProvider } from './types.js';
import { mayAnswer, NO_WORDS_ONLY_BRAIN, wordsOnlyBrain } from './words-only.js';

const brain = (name: string, seen: LLMOpts[]): LLMProvider => ({ name, defaultModel: 'made-up', available: () => true,
  async *streamChat(_messages, opts) { seen.push(opts ?? {}); yield { type: 'text', delta: 'words' }; }, async *chat() { yield 'words'; } });
const say = [{ role: 'user' as const, content: 'read the file and run a command' }];

test('a program with hands of its own is never asked for a guest, and a brain nobody knows is not either', async () => {
  for (const name of [...Object.keys(ACP_LLM_BACKENDS).map((id) => `acp:${id}`), 'acp:hq', 'made-up-brain']) {
    const seen: LLMOpts[] = [];
    await expect(streamLLM(say, () => {}, { provider: brain(name, seen), wordsOnly: true })).rejects.toThrow(NO_WORDS_ONLY_BRAIN);
    expect([name, seen.length, wordsOnlyBrain(name)]).toEqual([name, 0, false]);
    expect(await streamLLM(say, () => {}, { provider: brain(name, seen) })).toBe('words'); // the owner's own question goes there as before
  }
  expect(mayAnswer(['acp:agy', 'grok', 'made-up-brain'], { wordsOnly: true })).toEqual(['grok']);
  expect(mayAnswer(['acp:agy', 'grok'], {})).toEqual(['acp:agy', 'grok']);
});

test('a brain of words gets the text and no tool; a call that brings a tool along is not sent', async () => {
  const seen: LLMOpts[] = [], words = brain('openai-codex', seen);
  expect(await streamLLM(say, () => {}, { provider: words, wordsOnly: true })).toBe('words'); expect(seen[0]!.tools).toBeUndefined();
  await expect(streamLLM(say, () => {}, { provider: words, wordsOnly: true, tools: [{ name: 'RunShell', description: '', parameters: {} }] })).rejects.toThrow(NO_WORDS_ONLY_BRAIN);
  await expect(streamLLM(say, () => {}, { provider: words, wordsOnly: true, serverTools: {} })).rejects.toThrow(NO_WORDS_ONLY_BRAIN);
  expect(seen).toHaveLength(1);
});

test('a guest asks that way, the owner does not, and the screen may say why nobody answers', async () => {
  const seen: unknown[] = [], ask = (async (_m: unknown, _c: unknown, o: unknown) => { seen.push(o); return 'ok'; }) as unknown as Stream;
  await askForGuest('x', 'better', undefined, undefined, { stream: ask }); await askModel('x', 'better', undefined, ask);
  expect(seen[0]).toMatchObject({ wordsOnly: true }); expect(seen[1]).not.toHaveProperty('wordsOnly');
  expect(plainWhy(`Error: ${NO_WORDS_ONLY_BRAIN}`)).toBe(NO_WORDS_ONLY_BRAIN);
});
