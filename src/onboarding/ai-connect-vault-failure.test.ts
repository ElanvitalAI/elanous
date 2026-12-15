import { expect, test } from 'bun:test';
import { connectKey, loadAiConnectPolicy, type KeyConnectDeps } from './ai-connect.js';

const policy = loadAiConnectPolicy();
const provider = policy.providers.find((p) => !p.keyCheck)!;
const key = 'fake-secret-not-a-real-key';

test('empty key and vault failures never report success or overwrite a key', async () => {
  const lines: string[] = [];
  let writes = 0;
  const deps: KeyConnectDeps = {
    promptSecret: async () => key, validate: async () => true,
    vaultIds: async () => [], storeKey: async () => { writes++; }, print: (s) => lines.push(s),
  };
  expect((await connectKey({ ...deps, promptSecret: async () => '  ' }, policy, provider.id)).ok).toBe(false);
  expect((await connectKey({ ...deps, vaultIds: async () => { throw new Error(key); } }, policy, provider.id)).reason).toContain('could not read');
  expect(writes).toBe(0);
  await expect(connectKey({ ...deps, storeKey: async () => { throw new Error(key); } }, policy, provider.id)).rejects.toThrow('could not save');
  expect(lines.join('\n')).not.toContain(key);
  expect(lines.join('\n')).not.toContain('saved');
});
