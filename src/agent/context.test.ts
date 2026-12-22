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
