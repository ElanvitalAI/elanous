import { expect, test } from 'bun:test';
import { checkMacSigning } from './desktop-mac-sign-check.js';
import { desktopReleasePolicy } from './desktop-build-node.js';
import type { CommandRunner } from './node-verdict.js';

const policy = desktopReleasePolicy().mac_sign;
const identity = `${policy.identity_prefix} Scene (SIM0000001)`;
const secret = 'scene-password';

function session(valid: boolean, codesign = 0) {
  const calls: string[] = [];
  const run: CommandRunner = (command, args) => {
    calls.push(`${command} ${args[0]}`);
    if (command === 'eln') return { status: 0, stderr: '', stdout: [
      [policy.identity_secret, identity], [policy.keychain_secret, '/scene/release.keychain-db'],
      [policy.notary_profile_secret, 'scene'], [policy.keychain_password_secret, secret],
    ].map(([name, value]) => `export ${name}='${value}'`).join('\n') };
    if (command === 'security') return { status: 0, stderr: '', stdout: valid ? `  1) ABCD "${identity}"` : `  1) ABCD "${identity}" (CSSMERR_TP_NOT_TRUSTED)`.replace(/.*/, line => args.includes('-v') ? '0 valid identities found' : line) };
    return { status: codesign, stdout: '', stderr: '' };
  };
  return { calls, refusal: checkMacSigning(run, () => ({ status: 0 })) };
}

test('a session that can sign passes after one test signature, and nothing is built or notarized', () => {
  const { calls, refusal } = session(true);
  expect(refusal).toBeNull();
  expect(calls).toEqual(['eln secret', 'security find-identity', 'codesign --force']);
});

test('an identity this session rejects, or a key it cannot use, is named without the password', () => {
  const rejected = session(false).refusal!;
  expect(rejected).toContain('identity present but not valid for codesigning (CSSMERR_TP_NOT_TRUSTED)');
  const unusable = session(true, 1).refusal!;
  expect(unusable).toContain('not usable from the signing keychain');
  expect(rejected + unusable).not.toContain(secret);
});
