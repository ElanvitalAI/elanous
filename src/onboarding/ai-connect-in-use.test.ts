import { expect, test } from 'bun:test';
import { connectKey, type KeyConnectDeps } from './ai-connect.js';

test('unknown active key stays unknown and saving beside does not reconnect', async () => {
  const messages: string[] = [];
  const wired: string[] = [];
  const deps: KeyConnectDeps = {
    promptSecret: async () => 'sk-ant-synthetic', validate: async () => true,
    vaultIds: async () => ['ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY_2'],
    storeKey: async () => {}, wireTool: async (_p, _key, id) => { wired.push(id); return null; },
    print: (line) => messages.push(line),
  };
  const question = await connectKey(deps, undefined, 'claude');
  expect(question.reason).toContain('unknown');
  const saved = await connectKey(deps, undefined, 'claude', 'beside');
  expect(saved.storedAs).toBe('ANTHROPIC_API_KEY_3');
  expect(messages.join('\n')).toContain('unknown');
  expect(wired).toEqual([]);
});
