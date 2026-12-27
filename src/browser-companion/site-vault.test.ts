import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../elanous-config-dir.js';
import { currentBackend, getSecretAsync, resetBackendRegistry, selectBackendFromConfig, setSecretAsync } from '../nexus/config/secrets/index.js';
import { parseCompanionPolicy } from './protocol.js';
import { credentialIds } from '../browser-shared/site-credentials.js';
import { liveSiteVault } from './site-vault.js';

describe('liveSiteVault (ELANOUS-BROWSER-EXT-ACCOUNT-1)', () => {
  const prevSource = getElanousConfigDirOverrideSource();
  const prevDir = prevSource ? getElanousConfigDir() : undefined;
  const dirs: string[] = [];

  afterEach(() => {
    resetBackendRegistry();
    if (prevDir && prevSource) setElanousConfigDir(prevDir, prevSource);
    else resetElanousConfigDir();
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  test('reports id presence without reading values and resolves normalized site credentials', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-vault-'));
    dirs.push(dir);
    setElanousConfigDir(dir);
    selectBackendFromConfig();

    await setSecretAsync('site:alpha.example.test:username', 'vault-user-alpha');
    await setSecretAsync('site:alpha.example.test:password', 'vault-pass-alpha!');
    await setSecretAsync('site:beta.example.test:password', 'vault-pass-beta!');
    await setSecretAsync('site:alpha.example.test:password:pending', 'not-a-password-value');
    await setSecretAsync('site:bad:host:password:pending', 'ignored');
    await setSecretAsync('site:beta.example.test:password:revision:pending', 'ignored');

    const vault = liveSiteVault(parseCompanionPolicy().credentials);
    expect(await vault.listPendingRotations!()).toEqual([{ site: 'alpha.example.test', since: '' }]);
    expect(await vault.has('Alpha.Example.Test')).toEqual({ username: true, password: true, pendingRotation: true });
    expect(await vault.has('beta.example.test')).toEqual({ username: false, password: true });
    expect(await vault.has('missing.example.test')).toEqual({ username: false, password: false });

    expect(await vault.read('Alpha.Example.Test')).toEqual({
      username: 'vault-user-alpha',
      password: 'vault-pass-alpha!',
    });
    expect(await vault.read('beta.example.test')).toEqual({ password: 'vault-pass-beta!' });
    expect(await vault.read('missing.example.test')).toEqual({});
  });

  test('account ids keep pairs apart and a legacy pair is used only by its matching account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-vault-account-'));
    dirs.push(dir);
    setElanousConfigDir(dir);
    selectBackendFromConfig();
    const rules = parseCompanionPolicy().credentials;
    const first = credentialIds('accounts.example.test', rules, 'alice');
    const second = credentialIds('accounts.example.test', rules, 'bob');
    await setSecretAsync(first.username, 'alice');
    await setSecretAsync(first.password, 'synthetic-first-password');
    await setSecretAsync(second.username, 'bob');
    await setSecretAsync(second.password, 'synthetic-second-password');
    await setSecretAsync('site:legacy.example.test:username', 'legacy');
    await setSecretAsync('site:legacy.example.test:password', 'synthetic-legacy-password');
    const vault = liveSiteVault(rules);
    expect(await vault.read('accounts.example.test', 'ALICE')).toEqual({ username: 'alice', password: 'synthetic-first-password' });
    expect(await vault.read('accounts.example.test', 'carol')).toEqual({});
    expect(await vault.read('legacy.example.test', 'legacy')).toEqual({ username: 'legacy', password: 'synthetic-legacy-password' });
    expect(await vault.read('legacy.example.test', 'other')).toEqual({});
  });

  test('tagged pending rotations are listed with account metadata only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-vault-pending-account-'));
    dirs.push(dir);
    setElanousConfigDir(dir);
    selectBackendFromConfig();
    const rules = parseCompanionPolicy().credentials;
    const ids = credentialIds('accounts.example.test', rules, 'alice');
    await setSecretAsync(ids.password + ':pending', 'browser-rotation:synthetic-revision');
    await setSecretAsync('browser-rotation:synthetic-revision', JSON.stringify({ previous: 'synthetic-old', next: 'synthetic-new', account: 'alice' }));
    const vault = liveSiteVault(rules);
    expect(await vault.listPendingRotations!()).toEqual([{ site: 'accounts.example.test', since: '', account: 'alice' }]);
  });

  test('rotation chooses the legacy pair for its account, and tagged rotation stays separate byte-for-byte', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'site-vault-rotation-'));
    dirs.push(dir);
    setElanousConfigDir(dir);
    selectBackendFromConfig();
    const rules = parseCompanionPolicy().credentials;
    const tagged = credentialIds('rotate.example.test', rules, 'bob');
    await setSecretAsync('site:rotate.example.test:username', 'alice');
    await setSecretAsync('site:rotate.example.test:password', 'synthetic-alice-old');
    await setSecretAsync(tagged.username, 'bob');
    await setSecretAsync(tagged.password, 'synthetic-bob-old');
    const vault = liveSiteVault(rules);
    await vault.rotate!('rotate.example.test', async () => {}, 'alice');
    const legacyPending = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).secrets as Record<string, string>;
    expect(legacyPending['site:rotate.example.test:password']).toBe('synthetic-alice-old');
    expect(legacyPending[tagged.password]).toBe('synthetic-bob-old');
    await vault.settleRotation!('rotate.example.test', true, 'alice');
    const afterLegacy = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).secrets as Record<string, string>;
    expect(afterLegacy[tagged.password]).toBe('synthetic-bob-old');
    const bobBefore = JSON.stringify(afterLegacy);
    await vault.rotate!('rotate.example.test', async () => {}, 'bob');
    await vault.settleRotation!('rotate.example.test', true, 'bob');
    const afterBob = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).secrets as Record<string, string>;
    expect(JSON.stringify({ ...afterBob, [tagged.password]: 'synthetic-bob-old' })).not.toBe(bobBefore);
    expect(afterBob['site:rotate.example.test:password']).toBe(afterLegacy['site:rotate.example.test:password']);
  });

  test('a failed second password write is completed by the next settleRotation call', async () => {
    selectBackendFromConfig();
    let failLegacyWrite = true;
    const rules = parseCompanionPolicy().credentials;
    const tagged = credentialIds('retry.example.test', rules, 'alice');
    await setSecretAsync('site:retry.example.test:username', 'alice');
    await setSecretAsync('site:retry.example.test:password', 'synthetic-old-legacy');
    await setSecretAsync(tagged.username, 'alice');
    await setSecretAsync(tagged.password, 'synthetic-old-tagged');
    const backend = currentBackend();
    const originalSet = backend.set;
    backend.set = async (id, value) => {
      if (id === 'site:retry.example.test:password' && failLegacyWrite) { failLegacyWrite = false; throw new Error('second write failed'); }
      return originalSet(id, value);
    };
    try {
      const vault = liveSiteVault(rules);
      const revision = await vault.rotate!('retry.example.test', async () => {}, 'alice');
      const pending = JSON.parse((await getSecretAsync(revision))!) as { next: string };
      await expect(vault.settleRotation!('retry.example.test', true, 'alice')).rejects.toThrow('could not be settled');
      expect(await getSecretAsync(tagged.password)).toBe(pending.next);
      expect(await getSecretAsync('site:retry.example.test:password')).toBe('synthetic-old-legacy');
      await vault.settleRotation!('retry.example.test', true, 'alice');
      expect(await getSecretAsync(tagged.password)).toBe(pending.next);
      expect(await getSecretAsync('site:retry.example.test:password')).toBe(pending.next);
    } finally {
      backend.set = originalSet;
    }
  });
});
