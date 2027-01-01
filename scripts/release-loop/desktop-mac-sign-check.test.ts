import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkMacSigning, runMacSignCheckCli } from './desktop-mac-sign-check.js';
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

test('runMacSignCheckCli writes a sanitized failure receipt when signing is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mac-sign-receipt-'));
  try {
    const receiptPath = join(dir, 'mac-sign-check.receipt.json');
    const run: CommandRunner = (command, args) => {
      if (command === 'eln') return { status: 0, stderr: '', stdout: [
        [policy.identity_secret, identity], [policy.keychain_secret, '/scene/release.keychain-db'],
        [policy.notary_profile_secret, 'scene'], [policy.keychain_password_secret, secret],
      ].map(([name, value]) => `export ${name}='${value}'`).join('\n') };
      if (command === 'security') return { status: 0, stderr: '', stdout: args.includes('-v') ? '0 valid identities found' : `  1) ABCD "${identity}" (CSSMERR_TP_NOT_TRUSTED)` };
      return { status: 0, stdout: '', stderr: '' };
    };
    const errors: string[] = [];
    const code = await runMacSignCheckCli(receiptPath, {
      run,
      runInput: () => ({ status: 0 }),
      runInSession: async () => null,
      logError: line => errors.push(line),
      secrets: { APPLE_SIGN_KEYCHAIN_PASSWORD: secret },
    });
    expect(code).toBe(1);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { nodeId: string; outcome: string; causeKind: string; cause: string };
    expect(receipt.nodeId).toBe('mac-sign-check');
    expect(receipt.outcome).toBe('fail');
    expect(receipt.causeKind).toBe('mac-signing');
    expect(receipt.cause).toContain('CSSMERR_TP_NOT_TRUSTED');
    expect(receipt.cause).not.toContain(secret);
    expect(errors.join('\n')).toContain('CSSMERR_TP_NOT_TRUSTED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a malformed delegated receipt is refused without logging its contents', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mac-sign-broken-receipt-'));
  try {
    const receiptPath = join(dir, 'receipt.json');
    const errors: string[] = [];
    const code = await runMacSignCheckCli(receiptPath, {
      runInSession: async () => { writeFileSync(receiptPath, 'broken-private-receipt'); return 0; },
      logError: line => errors.push(line),
    });
    expect(code).toBe(1);
    expect(JSON.parse(readFileSync(receiptPath, 'utf8')).outcome).toBe('fail');
    expect(errors.join('\n')).not.toContain('broken-private-receipt');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a delegated zero exit without a successful receipt is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mac-sign-empty-receipt-'));
  try {
    const receiptPath = join(dir, 'mac-sign-check.receipt.json');
    const errors: string[] = [];
    const code = await runMacSignCheckCli(receiptPath, {
      runInSession: async () => 0,
      log: () => {},
      logError: line => errors.push(line),
    });
    expect(code).toBe(1);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { outcome: string; cause: string };
    expect(receipt.outcome).toBe('fail');
    expect(receipt.cause).toContain('without a successful receipt');
    expect(errors.join('\\n')).toContain('without a successful receipt');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
