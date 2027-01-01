import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { getSecretAsync, resetBackendRegistry, setSecretAsync } from '../nexus/config/secrets/index.js';
import { parseCompanionPolicy } from './protocol.js';
import { liveSiteVault } from './site-vault.js';

test('a conflicting saved password keeps the pending recovery visible after restart', async () => {
  const source = getElanousConfigDirOverrideSource();
  const previousDir = source ? getElanousConfigDir() : undefined;
  const dir = mkdtempSync(join(process.env.TMPDIR!, 'rotation-recovery-'));
  try {
    setElanousConfigDir(dir);
    const rules = parseCompanionPolicy().credentials;
    await setSecretAsync('site:recovery.invalid:username', 'synthetic-user');
    await setSecretAsync('site:recovery.invalid:password', 'synthetic-old');
    const vault = liveSiteVault(rules);
    const revision = await vault.rotate!('recovery.invalid', async () => {});
    await setSecretAsync('site:recovery.invalid:password', 'synthetic-other');
    expect((await vault.settleRotation!('recovery.invalid', true)).outcome).toBe('kept-other');
    resetBackendRegistry();
    const restarted = liveSiteVault(rules);
    expect(await restarted.read('recovery.invalid')).toEqual({ username: 'synthetic-user', password: 'synthetic-other' });
    expect(await restarted.listPendingRotations!()).toEqual([{ site: 'recovery.invalid', since: '' }]);
    expect(JSON.parse((await getSecretAsync(revision))!).previous).toBe('synthetic-old');
  } finally {
    resetBackendRegistry();
    if (source && previousDir) setElanousConfigDir(previousDir, source); else resetElanousConfigDir();
    rmSync(dir, { recursive: true, force: true });
  }
});
