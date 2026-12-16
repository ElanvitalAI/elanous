// MAC-SIGN-NOTARIZE-DESKTOP — the Mac signing configuration round-trips through the real `eln secret env` output
// (isolated --config-dir test universe): single quotes and spaces in values survive parseSecretExports.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopReleasePolicy } from './desktop-build-node.js';
import { simCli } from '../../src/ux-sim/in-process-cli.js';
import { macBuildEnv, macSignSecretNames, parseSecretExports, resolveMacSigning } from './desktop-mac-sign.js';

test('real eln secret env output → resolveMacSigning (quotes · spaces) → build env names the keychain', async () => {
  const policy = desktopReleasePolicy().mac_sign;
  const dir = mkdtempSync(join(tmpdir(), 'mac-sign-secret-'));
  const values: Record<string, string> = {
    [policy.identity_secret]: `${policy.identity_prefix} O'Brien Studio (ABC1234567)`,
    [policy.keychain_secret]: join(dir, 'signing keychain.keychain-db'),
    [policy.notary_profile_secret]: "scene notary 'profile'",
    [policy.keychain_password_secret]: "pa ss'word \"x\"",
  };
  try {
    for (const [name, value] of Object.entries(values)) {
      const saved = await simCli(['--test-state-dir', dir, '--config-dir', dir, 'secret', 'set', name, '--stdin'],
        { mode: 'spawn', stateRoot: dir, configRoot: dir, stdinText: value, allowPaths: [['secret', 'set']] });
      expect(saved.exitCode).toBe(0);
    }
    const exported = await simCli(['--test-state-dir', dir, '--config-dir', dir, 'secret', 'env', '--names', macSignSecretNames(policy).join(',')],
      { mode: 'spawn', stateRoot: dir, configRoot: dir, allowPaths: [['secret', 'env']] });
    expect(exported.exitCode).toBe(0);
    const run = (command: string, args: string[]) => {
      expect([command, ...args]).toEqual(['eln', 'secret', 'env', '--names', macSignSecretNames(policy).join(',')]);
      return { status: 0, stdout: exported.stdout, stderr: '' };
    };
    const signing = resolveMacSigning(policy, run, 'eln', 60_000);
    expect(signing).toEqual({
      identity: values[policy.identity_secret], keychainPath: values[policy.keychain_secret],
      notaryProfile: values[policy.notary_profile_secret], keychainPassword: values[policy.keychain_password_secret],
    });
    const env = macBuildEnv(signing, policy);
    expect(env).toContain(`CSC_KEYCHAIN=${values[policy.keychain_secret]}`);
    expect(env).toContain("CSC_NAME=O'Brien Studio (ABC1234567)");
    expect(env.join('\n')).not.toContain(values[policy.keychain_password_secret]!);
    expect(Object.keys(parseSecretExports(exported.stdout)).sort())
      .toEqual(macSignSecretNames(policy).sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
