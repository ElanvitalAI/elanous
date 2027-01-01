import { serverBunPolicy, serverBunShell } from '../server-bun/index.js';
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR, mirrorHome } from '../../secret/codex-cli-mirror.js';
import type { HostFact } from '../resource-facts/types.js';
import { loadReadinessPolicy } from './index.js';
import { sweepReadiness, type SshPort } from './live.js';
import { isCodexMirrorTarget, liveApply } from './normalize.js';

test.each(['expired', 'invalid'] as const)('non-mirror cleanup preserves the valid Codex account and provider when the other account is %s', async (failure) => {
  const home = mkdtempSync(join(tmpdir(), 'readiness-codex-'));
  try {
    const dir = join(home, CODEX_LEASE_REMOTE_DIR), bin = join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const now = Date.now();
    const providers: Record<string, unknown> = { 'other-provider': { marker: 'preserve' } };
    for (const [account, expiresAt] of [['expired', now + (failure === 'expired' ? -60_000 : 3_600_000)], ['valid', now + 3_600_000]] as const) {
      const codexHome = join(dir, 'codex-accounts', account);
      mkdirSync(codexHome, { recursive: true });
      writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: account === 'expired' && failure === 'invalid' ? 'mismatch' : account } }));
      providers[`openai-codex:${account}`] = { source: 'mirror', codexHome, tokens: { accessToken: account, expiresAt } };
    }
    writeFileSync(join(dir, 'auth.json'), JSON.stringify({ providers }));
    const validAuth = readFileSync(join(dir, 'codex-accounts/valid/auth.json'), 'utf8');
    expect(mirrorHome(home, 'valid')).toBe(join(dir, 'codex-accounts/valid'));
    const host: HostFact = { host: 'worker', roles: ['gate'], tags: ['billing:fixed'], state: 'active', source: 'ledger', paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null };
    expect(isCodexMirrorTarget(host)).toBe(false);
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, ELANOUS_CODEX_ACCOUNT: '' };
    const probeOutputs: string[] = [];
    const ssh: SshPort = async (_host, script) => {
      const cleaning = script.includes('const fs=require("node:fs"),path=require');
      if (!cleaning) expect(script).toContain(brainLoginProbe);
      const command = cleaning ? script : brainLoginProbe;
      const r = spawnSync('sh', ['-c', command], { env, encoding: 'utf8' });
      if (command === brainLoginProbe) probeOutputs.push(r.stdout);
      const ready = ['os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'tailnet=ok', 'repo=/srv/w/r', 'modules=/srv/w/r', 'native=ok', `disk_free_kb=${200 * 1048576}`, `mem_total_kb=${32 * 1048576}`, `epoch=${Math.round(now / 1000)}`].join('\n');
      return { status: r.status, stdout: `${ready}\n${r.stdout}`, stderr: r.stderr, startMs: Date.now(), endMs: Date.now() };
    };
    const policy = loadReadinessPolicy();
    const deps = { policy, done: null, hosts: [host], ssh, apply: liveApply(policy, ssh), now: () => new Date(now), writeRows: () => 1 };
    const first = await sweepReadiness(deps);
    expect(probeOutputs[0]).toContain(`brain_mirror=${failure}`);
    expect(first.results[0]?.actions).toContain('clean-codex-mirror:applied');
    expect(existsSync(join(dir, 'codex-accounts/expired'))).toBe(false);
    expect(readFileSync(join(dir, 'codex-accounts/valid/auth.json'), 'utf8')).toBe(validAuth);
    expect(JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')).providers).toEqual({ 'other-provider': providers['other-provider'], 'openai-codex:valid': providers['openai-codex:valid'] });
    expect(mirrorHome(home, 'valid')).toBe(join(dir, 'codex-accounts/valid'));
    const second = await sweepReadiness(deps);
    expect(second.results[0]?.mirrorFailure).toBeUndefined();
    expect(second.results[0]?.passed).toContain('brain_login');
    expect(second.results[0]?.actions ?? []).not.toContain('clean-codex-mirror:applied');
    expect(mirrorHome(home, 'valid')).toBe(join(dir, 'codex-accounts/valid'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('server Bun repair uses the live executable and reports remote failure', async () => {
  let command = '';
  const ssh: SshPort = async (_host, script) => {
    command = script;
    return { status: 1, stdout: '', stderr: 'failed', startMs: 0, endMs: 1 };
  };
  expect(await liveApply(loadReadinessPolicy(), ssh)('server-bun', { host: 'worker' } as HostFact, ['server_bun'])).toBe(false);
  expect(command).toBe(serverBunShell(serverBunPolicy()));
});

// NEW-SPOT-HAS-OUR-BUN: a new spot has a checkout of 12-23, so a repair that asked for a checkout equal to HQ's failed twice and the server was replaced.
test('server Bun repair asks nothing of the checkout of the server', async () => {
  let script = '';
  const ssh: SshPort = async (_host, command) => { script = command; return { status: 0, stdout: '', stderr: '', startMs: 0, endMs: 1 }; };
  expect(await liveApply(loadReadinessPolicy(), ssh)('server-bun', { host: 'spot-new' } as HostFact, ['server_bun'])).toBe(true);
  expect(script).toContain(loadReadinessPolicy().serverBunVersion);
  expect(script).not.toContain('source/elanous-agent');
  expect(script).not.toContain('src/kit/server-bun');
});
