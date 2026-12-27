import { expect, test } from 'bun:test';
import { connectKey, type KeyConnectDeps } from './ai-connect.js';

test('a second key requires a choice, and beside does not change the key in use', async () => {
  const vault = new Map([['ANTHROPIC_API_KEY', 'sk-ant-old']]);
  const wired: string[] = [];
  const deps: KeyConnectDeps = {
    promptSecret: async () => 'sk-ant-new', validate: async () => true,
    vaultIds: async () => [...vault.keys()], activeVaultId: () => 'ANTHROPIC_API_KEY', storeKey: async (id, value) => { vault.set(id, value); },
    wireTool: async (_provider, _value, id) => { wired.push(id); return null; }, print: () => {},
  };
  const refused = await connectKey(deps, undefined, 'claude');
  expect(refused.choiceNeeded).toBe(true);
  expect([...vault.values()]).toEqual(['sk-ant-old']);
  const beside = await connectKey(deps, undefined, 'claude', 'beside');
  expect(beside.storedAs).toBe('ANTHROPIC_API_KEY_2');
  expect(vault.get('ANTHROPIC_API_KEY')).toBe('sk-ant-old');
  expect(wired).toEqual([]);
  await connectKey(deps, undefined, 'claude', 'replace');
  expect(vault.get('ANTHROPIC_API_KEY')).toBe('sk-ant-new');
  expect(wired).toEqual([]);
});
