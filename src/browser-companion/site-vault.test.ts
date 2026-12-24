import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../elanous-config-dir.js';
import { resetBackendRegistry, selectBackendFromConfig, setSecretAsync } from '../nexus/config/secrets/index.js';
import { parseCompanionPolicy } from './protocol.js';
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
});
