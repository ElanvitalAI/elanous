// MIRROR-PUSH-CHOOSES: `eln codex mirror push` sends what it was told to and nothing the policy keeps home. A real installer script
// runs against a throwaway HOME; every login here is synthetic.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installRemoteCodexCliMirror, installRemoteProviderAccessMirrors } from '../task-agent/parent-host.js';
import { REMOTE_LEASE_SCRIPT } from '../secret/codex-lease.js';
import { CODEX_LEASE_REMOTE_DIR } from '../secret/codex-cli-mirror.js';
import { pushFreshCodexMirrors } from '../kit/credential-keeper/remote-mirror.js';
import { chooseMirrorPush, collectProviderAccessMirrorsWithReport, formatProviderMirrorKept, formatProviderMirrorSummary, loadProviderAccessMirrorPolicy } from './provider-access-mirror.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'mirror-push-choose-')); roots.push(d); return d; };
const policy = loadProviderAccessMirrorPolicy();
const later = () => Date.now() + policy.claudeMinMirrorLifetimeMs * 2;
const target = { host: 'fixture', cwd: '/tmp' };

function owner(claude: boolean): string {
  const home = temp();
  mkdirSync(join(home, '.grok')); mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({ scope: { key: 'grok-access', expires_at: new Date(later()).toISOString() } }));
  if (claude) writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'claude-access', expiresAt: later() } }));
  return home;
}
function remote() {
  const home = temp(); const sent: string[] = [];
  const ssh = (_host: string, script: string, _timeout: number, stdin?: string) => {
    sent.push(stdin ?? '');
    const r = spawnSync('/bin/sh', ['-c', script], { env: { ...process.env, HOME: home }, input: stdin, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const dir = join(home, '.elanous', 'remote-parent-credentials', 'cli-mirror');
  return { home, sent, ssh, dir, store: () => JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')).providers as Record<string, { aliasOf?: string; tokens: { accessToken: string } }> };
}
const codex = (account: string, access: string, expiresAt = later()) => ({ account,
  elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': { authMode: 'chatgpt', tokens: { accessToken: access, refreshToken: '', refresh_token: '', expiresAt } } } }),
  codexAuth: JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: access, refresh_token: '', refreshToken: '' } }) });

test('a valid Claude login that appears on HQ between two scheduled pushes still does not leave', () => {
  const home = owner(false); const host = remote();
  const push = () => {
    const choice = chooseMirrorPush(['team', 'third'], {}, policy);
    const report = collectProviderAccessMirrorsWithReport({ home, only: choice.providers });
    installRemoteProviderAccessMirrors(target, report.mirrors, host.ssh);
    return report;
  };
  push();
  writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'claude-access', expiresAt: later() } }));
  const report = push();
  expect(report.mirrors.map(m => m.provider)).toEqual(['grok']);
  expect(formatProviderMirrorKept(report)).toBe('Claude 제외(정책)');
  expect(formatProviderMirrorSummary(report)).toBe('providers=grok');
  expect(host.sent).toHaveLength(2);
  expect(host.sent.join('')).not.toContain('claude');
  expect(existsSync(join(host.home, '.claude'))).toBe(false);
  expect(Object.keys(host.store())).toEqual(['grok']);
});

test('the exclusion line does not depend on what is in the Claude file', () => {
  const home = owner(false);
  mkdirSync(join(home, '.claude', '.credentials.json'));
  expect(formatProviderMirrorKept(collectProviderAccessMirrorsWithReport({ home }))).toBe('Claude 제외(정책)');
});

test('the sending door refuses a Claude login somebody hands it, before any connection', () => {
  const host = remote();
  expect(() => installRemoteProviderAccessMirrors(target, [{ provider: 'grok', access: 'g', expiresAt: later() }, { provider: 'claude', access: 'c', expiresAt: later() }], host.ssh)).toThrow('stays on the owner host');
  expect(host.sent).toEqual([]);
});

test('only the policy opens Claude, and a caller can narrow but not widen', () => {
  const home = owner(true); const open = { ...policy, mirrorProviders: ['grok', 'claude'] as const };
  expect(policy.mirrorProviders).toEqual(['grok']);
  expect(collectProviderAccessMirrorsWithReport({ home, only: ['claude'] }).mirrors).toEqual([]);
  const report = collectProviderAccessMirrorsWithReport({ home, policy: open });
  expect(report.mirrors.map(m => m.provider)).toEqual(['grok', 'claude']);
  expect(formatProviderMirrorKept(report)).toBe('');
  expect(collectProviderAccessMirrorsWithReport({ home, policy: open, only: [] }).mirrors).toEqual([]);
});

test('a policy that does not say which logins may leave stops the push', () => {
  const file = join(temp(), 'policy.yaml');
  const body = readFileSync(join(import.meta.dir, '../../graphs/policies/codex-mirror-grok-policy.yaml'), 'utf8');
  for (const value of ['', 'mirrorProviders: grok\n', 'mirrorProviders: [other]\n', 'mirrorProviders:\n']) {
    writeFileSync(file, body.replace('mirrorProviders: [grok]\n', value));
    expect(() => loadProviderAccessMirrorPolicy(file)).toThrow('mirrorProviders');
  }
});

test('the options choose accounts and kinds; a wrong name sends nothing', () => {
  const all = ['default', 'team', 'third'];
  expect(chooseMirrorPush(all, {}, policy)).toEqual({ codex: all, providers: ['grok'], partial: false });
  expect(chooseMirrorPush(all, { account: 'team, third' }, policy)).toEqual({ codex: ['team', 'third'], providers: [], partial: true });
  expect(chooseMirrorPush(all, { only: 'codex' }, policy)).toEqual({ codex: all, providers: [], partial: false });
  expect(chooseMirrorPush(all, { only: 'grok' }, policy)).toEqual({ codex: [], providers: ['grok'], partial: false });
  expect(() => chooseMirrorPush(all, { account: 'team,typo' }, policy)).toThrow('typo');
  expect(() => chooseMirrorPush(all, { account: ' , ' }, policy)).toThrow('--account');
  for (const account of ['', 'team,', ',team', 'team,,third']) expect(() => chooseMirrorPush(all, { account }, policy)).toThrow('--account');
  for (const only of ['', 'codex,', ',grok']) expect(() => chooseMirrorPush(all, { only }, policy)).toThrow('--only');
  expect(() => chooseMirrorPush(all, { only: 'claude' }, policy)).toThrow('정책');
  expect(() => chooseMirrorPush(all, { only: 'other' }, policy)).toThrow('other');
  expect(() => chooseMirrorPush(all, { only: 'grok', account: 'team' }, policy)).toThrow('--account');
});

test('renewing one account leaves the other one on the host; a full push still replaces the set', () => {
  const host = remote();
  installRemoteCodexCliMirror(target, [codex('team', 'team-1'), codex('third', 'third-1')], host.ssh);
  installRemoteCodexCliMirror(target, [codex('team', 'team-2')], host.ssh, { partial: true });
  expect(host.store()['openai-codex:team']!.tokens.accessToken).toBe('team-2');
  expect(host.store()['openai-codex:third']!.tokens.accessToken).toBe('third-1');
  expect(host.store()['openai-codex']!.tokens.accessToken).toBe('team-2');
  expect(existsSync(join(host.dir, 'codex-accounts', 'third', 'auth.json'))).toBe(true);
  installRemoteCodexCliMirror(target, [codex('third', 'third-2')], host.ssh, { partial: true });
  expect(host.store()['openai-codex']).toMatchObject({ aliasOf: 'team', tokens: { accessToken: 'team-2' } });
  installRemoteCodexCliMirror(target, [codex('team', 'team-3')], host.ssh);
  expect(Object.keys(host.store()).sort()).toEqual(['openai-codex', 'openai-codex:team']);
  expect(existsSync(join(host.dir, 'codex-accounts', 'third'))).toBe(false);
});

test('a Claude entry an older push left in the shared file is gone after the next push, and nothing else is touched', () => {
  for (const grokToo of [true, false]) {
    const host = remote(); const open = { mirrorProviders: ['grok', 'claude'] as const };
    installRemoteCodexCliMirror(target, [codex('team', 'team-1')], host.ssh);
    installRemoteProviderAccessMirrors(target, [{ provider: 'grok', access: 'g1', expiresAt: later() }, { provider: 'claude', access: 'c1', expiresAt: later() }], host.ssh, open);
    expect(Object.keys(host.store()).sort()).toEqual(['anthropic', 'grok', 'openai-codex', 'openai-codex:team']);
    const own = join(host.home, '.claude', '.credentials.json'); const before = readFileSync(own, 'utf8');
    installRemoteProviderAccessMirrors(target, grokToo ? [{ provider: 'grok', access: 'g2', expiresAt: later() }] : [], host.ssh);
    expect(Object.keys(host.store()).sort()).toEqual(['grok', 'openai-codex', 'openai-codex:team']);
    expect(host.store().grok!.tokens.accessToken).toBe(grokToo ? 'g2' : 'g1');
    expect(host.store()['openai-codex:team']!.tokens.accessToken).toBe('team-1');
    expect(readFileSync(own, 'utf8')).toBe(before);
  }
});

test('an entry that is not our copy stays', () => {
  const host = remote();
  mkdirSync(host.dir, { recursive: true });
  writeFileSync(join(host.dir, 'auth.json'), JSON.stringify({ version: 1, providers: { anthropic: { source: 'login', tokens: { accessToken: 'own' } } } }));
  installRemoteProviderAccessMirrors(target, [], host.ssh);
  expect(host.store().anthropic!.tokens.accessToken).toBe('own');
});

test('renewing several accounts keeps the one the unnamed entry stood for, in whatever order they are named', () => {
  const host = remote();
  installRemoteCodexCliMirror(target, [codex('team', 'team-1'), codex('third', 'third-1')], host.ssh);
  expect(host.store()['openai-codex']!.aliasOf).toBe('team');
  installRemoteCodexCliMirror(target, [codex('third', 'third-2'), codex('team', 'team-2')], host.ssh, { partial: true });
  expect(host.store()['openai-codex']).toMatchObject({ aliasOf: 'team', tokens: { accessToken: 'team-2' } });
  expect(JSON.parse(readFileSync(join(host.dir, 'codex-default', 'auth.json'), 'utf8')).tokens.access_token).toBe('team-2');
});

test('sending only Grok leaves every Codex entry as it was', async () => {
  const host = remote();
  installRemoteCodexCliMirror(target, [codex('team', 'team-1'), codex('third', 'third-1')], host.ssh);
  const choice = chooseMirrorPush(['team', 'third'], { only: 'grok' }, policy), before = host.store();
  // the CLI's own steps: an empty Codex list reaches the door, then the Grok copy
  const codexPart = await pushFreshCodexMirrors(choice.codex, { allowEmpty: true, minLeftH: policy.claudeMinMirrorLifetimeMs / 3_600_000, isLeaseHolder: () => true, read: () => { throw new Error('a Codex login was read'); }, refresh: () => { throw new Error('a Codex login was renewed'); },
    deliver: mirrors => installRemoteCodexCliMirror(target, mirrors, host.ssh, { partial: choice.partial }) });
  expect(codexPart.delivered).toEqual([]);
  installRemoteProviderAccessMirrors(target, [{ provider: 'grok', access: 'g1', expiresAt: later() }], host.ssh);
  const { grok, ...rest } = host.store();
  expect(grok!.tokens.accessToken).toBe('g1');
  expect(rest as unknown).toEqual(before);
});

test('a program that writes straight into the shared login list fails, and the next push still replaces it', () => {
  const host = remote(), list = join(host.dir, 'auth.json');
  const mode = () => (statSync(list).mode & 0o777).toString(8);
  installRemoteCodexCliMirror(target, [codex('team', 'team-1')], host.ssh);
  expect(mode()).toBe('400');
  if (process.getuid?.() !== 0) expect(() => writeFileSync(list, '{"providers":{}}')).toThrow(); // root writes anyway
  installRemoteCodexCliMirror(target, [codex('team', 'team-2')], host.ssh);
  expect(host.store()['openai-codex:team']!.tokens.accessToken).toBe('team-2');
  installRemoteProviderAccessMirrors(target, [{ provider: 'grok', access: 'g', expiresAt: later() }], host.ssh);
  expect(Object.keys(host.store())).toContain('grok');
  expect(mode()).toBe('400');
});

test('pushes that failed leave an expired read-only list behind: a lease and the next push both still repair it', () => {
  const host = remote(), list = join(host.dir, 'auth.json');
  const mode = () => (statSync(list).mode & 0o777).toString(8);
  const old = () => installRemoteCodexCliMirror(target, [codex('team', 'team-expired', Date.now() - 1)], host.ssh);
  old();
  // the connection drops while the logins are on their way
  expect(() => installRemoteCodexCliMirror(target, [codex('team', 'team-lost')], (h, script, timeout, stdin) => host.ssh(h, script, timeout, stdin?.slice(0, 40)))).toThrow('batch failed');
  expect(host.store()['openai-codex:team']!.tokens.accessToken).toBe('team-expired');
  expect(mode()).toBe('400');

  const entry = { authMode: 'chatgpt', tokens: { accessToken: 'leased', refreshToken: '', refresh_token: '', expiresAt: later() }, lease: { leaseId: 'l1', expiresAt: later() } };
  const lease = spawnSync('bun', ['-e', REMOTE_LEASE_SCRIPT], { env: { ...process.env, HOME: host.home }, encoding: 'utf8',
    input: JSON.stringify({ dir: CODEX_LEASE_REMOTE_DIR, mode: 'install', entry }) });
  expect(lease.status).toBe(0);
  expect(host.store()['openai-codex']!.tokens.accessToken).toBe('leased');

  old(); // expired and read-only again
  expect(mode()).toBe('400');
  installRemoteCodexCliMirror(target, [codex('team', 'team-new')], host.ssh);
  expect(host.store()['openai-codex:team']!.tokens.accessToken).toBe('team-new');
  expect(mode()).toBe('400');
});

test('there is no moment between two versions of the list when a direct write gets through', () => {
  if (process.getuid?.() === 0) return; // root writes anyway
  const host = remote(), bin = temp(), seen = join(bin, 'seen');
  // the installer's own rename, with a careless writer right behind it
  writeFileSync(join(bin, 'behind.ts'), `const fs = require('node:fs'), rename = fs.renameSync;
fs.renameSync = (a, b) => { rename(a, b); if (!/cli-mirror\\/auth\\.json$/.test(b)) return;
  let r = 'lost'; try { fs.writeFileSync(b, '{}'); } catch { r = 'kept'; } fs.appendFileSync(${JSON.stringify(seen)}, r + ' '); };`);
  writeFileSync(join(bin, 'bun'), `#!/bin/sh\nexec '${process.execPath}' --preload '${join(bin, 'behind.ts')}' "$@"\n`); chmodSync(join(bin, 'bun'), 0o755);
  const ssh = (h: string, script: string, timeout: number, stdin?: string) => host.ssh(h, `PATH='${bin}':"$PATH"; ${script}`, timeout, stdin);
  installRemoteCodexCliMirror(target, [codex('team', 'team-1')], ssh);
  installRemoteProviderAccessMirrors(target, [{ provider: 'grok', access: 'g', expiresAt: later() }], ssh);
  expect(readFileSync(seen, 'utf8').trim()).toBe('kept kept');
  expect(Object.keys(host.store()).sort()).toEqual(['grok', 'openai-codex', 'openai-codex:team']);
});
