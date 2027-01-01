import { expect, test } from 'bun:test';
import { hydrateEnvFromVault, withoutInheritedVaultKeys, withoutVaultKeys } from './boot-vault-keys.js';

const deps = { names: () => ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'], vaultGet: async (id: string) => id === 'ANTHROPIC_API_KEY' ? 'fake-vault' : 'fake-second' };

test('a copy made by a login shell loses the vault keys, and a personal export of the same name stays', async () => {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  expect(await hydrateEnvFromVault(deps, env)).toEqual(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
  expect(await hydrateEnvFromVault(deps, env)).toEqual([]);
  // what `$SHELL -l -i -c printenv` hands back: it inherited this environment, vault keys included
  const copy = { PATH: 'p', ANTHROPIC_API_KEY: 'fake-vault', OPENAI_API_KEY: 'fake-second' };
  expect(withoutInheritedVaultKeys(copy, env)).toEqual({ PATH: 'p' });
  // the person's own startup file set the same name to their own value: that one is theirs
  expect(withoutInheritedVaultKeys({ ...copy, ANTHROPIC_API_KEY: 'fake-personal' }, env)).toEqual({ PATH: 'p', ANTHROPIC_API_KEY: 'fake-personal' });
  // nothing about the vault is written into the environment a child gets
  expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'PATH']);
  expect(withoutVaultKeys(env)).toEqual({ PATH: process.env.PATH });
});

test('empty, unreadable and already personal keys are not recorded as vault keys', async () => {
  const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: 'own' };
  expect(await hydrateEnvFromVault({ names: () => ['ANTHROPIC_API_KEY', 'EMPTY', 'BROKEN'], vaultGet: async (id) => { if (id === 'BROKEN') throw Error('locked'); return ''; } }, env)).toEqual([]);
  expect(withoutVaultKeys(env)).toEqual({ ANTHROPIC_API_KEY: 'own' });
});
