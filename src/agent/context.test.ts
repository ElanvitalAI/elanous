import { expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createSubagentContext } from './context.js';
import { archivePath } from '../compact/archive.js';
import type { LLMMessage } from '../llm.js';

const state = { plan: 'make two files', decisions: 'keep API', openFiles: 'a.ts,b.ts', tests: 'failing' };
test('archive failure retains original history and checkpoint; retry recovers the previous checkpoint', async () => {
  const id = randomUUID(), path = archivePath(id);
  const messages: LLMMessage[] = [{ role: 'user', content: 'implement' }];
  const context = createSubagentContext(id, messages);
  await context.dispatch(state);
  messages.push({ role: 'assistant', content: 'evidence '.repeat(30000) });
  const before = JSON.stringify(messages);
  mkdirSync(path, { recursive: true });
  try {
    await expect(context.strategy.compact(messages, { model: 'fake-model', config: {} })).rejects.toThrow('history retained');
    expect(JSON.stringify(messages)).toBe(before);
    rmSync(path, { recursive: true });
    const result = await context.strategy.compact(messages, { model: 'fake-model', config: {} });
    expect(result.reduced).toBe(true);
    const checkpoint = JSON.parse(String(result.messages.at(-1)!.content).split('\n')[1]!);
    expect(checkpoint).toMatchObject({ ...state, compactions: 1 });
    const handle = checkpoint.history.match(/Latest archive: ([\w-]+)/)[1];
    const recovered = await context.dispatch({ handle, offset: 0 });
    expect(recovered).toMatchObject({ ok: true });
    expect(JSON.stringify(recovered)).toContain('make two files');
    const other = createSubagentContext(randomUUID(), []);
    expect(await other.dispatch({ handle, offset: 0 })).toMatchObject({ ok: false });
    expect(await context.dispatch({ handle, offset: -1 })).toMatchObject({ ok: false, error: 'invalid_range' });
  } finally { rmSync(path, { recursive: true, force: true }); }
});

test('the last steps stay word for word, whole, and the older ones go to the archive', async () => {
  const id = randomUUID(), path = archivePath(id);
  const messages: LLMMessage[] = [{ role: 'user', content: 'implement' }];
  const context = createSubagentContext(id, messages);
  for (let n = 0; n < 30; n++) messages.push(
    { role: 'assistant', content: [{ type: 'tool_use', id: `t${n}`, name: 'Read', input: { path: `f${n}.ts` } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: `${n} `.repeat(1500) }] });
  try {
    const { messages: kept, reduced, afterTokens } = await context.strategy.compact(messages, { model: 'fake-model', config: {} });
    expect(reduced).toBe(true);
    expect(afterTokens).toBeLessThan(32_000 * 0.4);
    const ids = (type: string, key: string) => kept.flatMap(m => (Array.isArray(m.content) ? m.content : []) as unknown as Record<string, unknown>[]).filter(b => b.type === type).map(b => b[key]);
    expect(ids('tool_use', 'id').at(-1)).toBe('t29');
    expect(ids('tool_use', 'id')).toEqual(ids('tool_result', 'tool_use_id'));
    expect(ids('tool_use', 'id').length).toBeLessThan(30);
    expect(kept[0]!.content).toBe('implement');
  } finally { rmSync(path, { recursive: true, force: true }); }
});

test('one last step larger than its share: it goes to the archive too, and no result stays without its call', async () => {
  const id = randomUUID(), path = archivePath(id);
  const messages: LLMMessage[] = [{ role: 'user', content: 'implement' }];
  const context = createSubagentContext(id, messages);
  messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'big', name: 'Read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'big', content: 'word '.repeat(40_000) }] });
  try {
    const result = await context.strategy.compact(messages, { model: 'fake-model', config: {} });
    expect(result.reduced).toBe(true);
    expect(JSON.stringify(result.messages)).not.toContain('"big"');
  } finally { rmSync(path, { recursive: true, force: true }); }
});
