import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupCase } from '../../src/ux-sim/sim-world/release/desktop-win-sign-rail.js';
import type { ResourceFacts } from '../../src/kit/resource-facts/types.js';
import { runDesktopWinSign, windowsSignPolicy, type WinSignCommandRunner } from './desktop-win-sign-node.js';

async function archiveCase(mode: 'retry' | 'failure') {
  const root = mkdtempSync(join(tmpdir(), 'source-archive-retry-'));
  try {
    const fixture = setupCase(root, mode, '0.4.28', 'release-loop', 'desktop-win-sign');
    fixture.context.outputs['version-release'] = { commit: 'c'.repeat(40) };
    const policy = windowsSignPolicy();
    const facts = { hosts: [{ host: 'fake-win', roles: [], tags: [policy.host_role, 'os:windows'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' }] } as unknown as ResourceFacts;
    const calls: string[] = [];
    let firstAttempt = true;
    const run: WinSignCommandRunner = (program, args) => {
      calls.push(program);
      if (program === 'eln') return { status: 0, stdout: policy.secret_names.map(name => `export ${name}='fixture'`).join('\n'), stderr: '' };
      if (program === 'git') {
        const archive = args[args.indexOf('-o') + 1]!;
        if (firstAttempt) {
          firstAttempt = false;
          writeFileSync(archive, 'partial');
          return { status: mode === 'retry' ? 124 : 1, stdout: '', stderr: mode === 'retry' ? 'ETIMEDOUT' : 'failed' };
        }
        expect(existsSync(archive)).toBe(false);
        writeFileSync(archive, 'complete');
        return { status: 0, stdout: '', stderr: '' };
      }
      if (program === 'ssh') return { status: 1, stdout: '', stderr: 'fake prep failure' };
      throw new Error(`unexpected command ${program}`);
    };
    const result = await runDesktopWinSign(fixture.context, { run, facts, policy });
    return { result, calls };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('timed-out source archive is removed and retried before remote preparation', async () => {
  const { result, calls } = await archiveCase('retry');
  expect(calls).toEqual(['eln', 'git', 'git', 'ssh']);
  expect(result.fallbackReason).toBe('remote-prep-failed');
});

test('non-timeout source archive failure is reported without retry or remote preparation', async () => {
  const { result, calls } = await archiveCase('failure');
  expect(calls).toEqual(['eln', 'git']);
  expect(result.fallbackReason).toBe('source-archive-failed');
  expect(result.summary).toContain('git archive exited 1');
});

test('prepared archive is reused once the leased signer becomes active', async () => {
  const root = mkdtempSync(join(tmpdir(), 'source-archive-active-'));
  try {
    const fx = setupCase(root, 'active', '0.4.28', 'release-loop', 'desktop-win-sign');
    fx.context.outputs['version-release'] = { commit: 'c'.repeat(40) };
    const policy = windowsSignPolicy();
    let archives = 0;
    const run: WinSignCommandRunner = (program, args) => {
      if (program === 'git') { archives++; writeFileSync(args[args.indexOf('-o') + 1]!, 'archive'); return { status: 0, stdout: '', stderr: '' }; }
      if (args.includes('request')) return { status: 0, stdout: '{"ok":true,"lease":{"id":"V1"}}', stderr: '' };
      if (args.includes('list')) return { status: 0, stdout: JSON.stringify({ vms: [args.includes('--all') ? { id: 'V1', state: 'stopped' } : {
        id: 'V1', state: 'active', provider: 'azure', os: 'windows11', reason: 'desktop-win-sign', adminUser: 'signer',
        adminSources: ['192.0.2.0/24'], subscription: 'test', resourceGroup: 'test', resources: { ip: '192.0.2.1', vm: 'vm', nsg: 'nsg' },
      }] }), stderr: '' };
      if (program === 'ssh-keygen') writeFileSync(args[args.indexOf('-f') + 1]! + '.pub', 'ssh-ed25519 QUJD');
      if (program === 'az' && args.includes('invoke')) return { status: 0, stdout: 'SIGN_READY ssh-ed25519 QUJD', stderr: '' };
      if (program === 'eln' && args.includes('secret')) return { status: 0, stdout: policy.secret_names.map(name => `export ${name}='fixture'`).join('\n'), stderr: '' };
      if (program === 'ssh' && !args.includes('Get-Command bun,node -ErrorAction Stop')) return { status: 1, stdout: '', stderr: 'fake prep failure' };
      return { status: 0, stdout: '', stderr: '' };
    };
    const result = await runDesktopWinSign(fx.context, { run, policy, facts: { hosts: [] } as unknown as ResourceFacts,
      startLeaseTick: async () => {}, leaseWait: { now: () => 0, sleep: async () => {}, log: () => {} } });
    expect(archives).toBe(1);
    expect(result.fallbackReason).toBe('remote-prep-failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('archive failure is returned while leased signer startup is still pending', async () => {
  const root = mkdtempSync(join(tmpdir(), 'source-archive-startup-'));
  try {
    const fx = setupCase(root, 'pending', '0.4.28', 'release-loop', 'desktop-win-sign');
    fx.context.outputs['version-release'] = { commit: 'c'.repeat(40) };
    const calls: string[] = [];
    const run: WinSignCommandRunner = (program, args) => {
      if (program === 'git') { calls.push('archive'); return { status: 1, stdout: '', stderr: 'failed' }; }
      if (args.includes('request')) { calls.push('request'); return { status: 0, stdout: '{"ok":true,"lease":{"id":"V1"}}', stderr: '' }; }
      if (args.includes('stop')) { calls.push(args.includes('--no-apply') ? 'stop-request' : 'stop-wait'); return { status: 0, stdout: '', stderr: '' }; }
      throw new Error(`unexpected command ${program} ${args.join(' ')}`);
    };
    const result = await runDesktopWinSign(fx.context, {
      run, facts: { hosts: [] } as unknown as ResourceFacts,
      startLeaseTick: () => { calls.push('startup'); return new Promise<void>(() => {}); },
      leaseWait: { now: () => 0, sleep: async () => { throw new Error('readiness was awaited'); }, log: () => {} },
    });
    expect(calls).toEqual(['request', 'startup', 'archive', 'stop-request']);
    expect(result.fallbackReason).toBe('source-archive-failed');
    expect(result.summary).toContain('git archive exited 1');
    expect(result.signed).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
