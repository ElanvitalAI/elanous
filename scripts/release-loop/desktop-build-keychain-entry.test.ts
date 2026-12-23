// Synthetic release entrypoint only: all external commands and secrets are fakes.
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopCommand, desktopReleasePolicy, runDesktopBuild } from './desktop-build-node.js';
import type { CommandRunner, GraphContext } from './node-verdict.js';
import type { InputRunner } from './desktop-mac-sign.js';

async function visit(fail: 'unlock' | 'partition' | 'none') {
  const root = mkdtempSync(join(tmpdir(), 'release-keychain-sim-'));
  const policy = desktopReleasePolicy();
  const commit = 'a'.repeat(40), version = '1.2.3';
  const events: string[] = [];
  const secret = 'synthetic-password';
  mkdirSync(join(root, policy.cli_dir), { recursive: true });
  writeFileSync(join(root, policy.cli_dir, policy.cli_package), 'fixture');
  writeFileSync(join(root, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit,
    distDir: join(root, policy.cli_dir), publicRepo: 'test/release' }));
  const context: GraphContext = { graphId: 'release-loop', nodeId: 'desktop-build', input: { version, previousVersion: '1.2.2' },
    outputs: { verify: { outcome: 'ok' }, prepare: { out: root, commit }, 'version-release': { commit } } };
  const sign = policy.mac_sign;
  const exports = [[sign.identity_secret, 'Developer ID Application: Fixture'], [sign.keychain_secret, '/tmp/release-only.keychain-db'],
    [sign.notary_profile_secret, 'fixture'], [sign.keychain_password_secret, secret]]
    .map(([key, value]) => `export ${key}='${value}'`).join('\n');
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'clone') mkdirSync(args.at(-1)!, { recursive: true });
    if (command === 'eln') { events.push('vault'); return { status: 0, stdout: exports, stderr: '' }; }
    // probeMacSigning lists the identity in the named keychain before the build. The fixture identity is valid.
    if (command === 'security' && args[0] === 'find-identity') {
      return { status: 0, stdout: '  1) DEADBEEF "Developer ID Application: Fixture"\n', stderr: '' };
    }
    if (command === 'codesign') return { status: 0, stdout: '', stderr: '' };
    if (command === 'env' && args.includes('dist:mac')) {
      events.push('build');
      expect(args).toContain('CSC_KEYCHAIN=/tmp/release-only.keychain-db');
      expect(args.join(' ')).not.toContain(secret);
      throw new Error('synthetic build boundary');
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  const runInput: InputRunner = (command, args, input) => {
    expect(command).toBe('security'); expect(args).toEqual(['-i']);
    const step = input.startsWith('unlock-keychain ') ? 'unlock' : 'partition';
    events.push(step);
    expect(input).toContain(secret);
    expect(input).toContain('/tmp/release-only.keychain-db');
    return { status: fail === step ? 1 : 0 };
  };
  try {
    await expect(runDesktopBuild(context, run, { runInput })).rejects.toThrow(
      fail === 'unlock' ? 'Mac signing keychain unlock failed' : fail === 'partition' ? 'Mac signing keychain key access setup failed' : 'synthetic build boundary');
    return events;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('release entrypoint performs both setup steps on every fresh visit before building', async () => {
  for (let visitNumber = 0; visitNumber < 2; visitNumber++)
    expect(await visit('none')).toEqual(['vault', 'unlock', 'partition', 'build']);
});

test('release entrypoint fails closed before build on either setup failure', async () => {
  expect(await visit('unlock')).toEqual(['vault', 'unlock']);
  expect(await visit('partition')).toEqual(['vault', 'unlock', 'partition']);
});

test('a build a gate refused names the gate line, not only the signing output', () => {
  const run: CommandRunner = () => ({ status: 1, stderr: 'codesign line\n'.repeat(400),
    stdout: '[boot-smoke] ok\n[packed-data] FAIL · mac · not in the source: graphs/gone.yaml\n' });
  expect(() => desktopCommand(run, 'env', ['bun', 'run', 'dist:mac'], undefined, 1)).toThrow('[packed-data] FAIL · mac · not in the source: graphs/gone.yaml');
});
