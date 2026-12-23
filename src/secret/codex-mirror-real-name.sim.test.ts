// MIRROR-REAL-ACCOUNT-NAME scene: HQ pushes `team` and `third` while `default` is banned. The real installer writes a server's folder;
// every reader there must see two accounts, never a third one called `default` (12-23: nine servers looked as if they held its login).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRemoteProbe, REMOTE_MIRROR_PROBE_PY } from '../kit/credential-keeper/remote-mirror.js';
import { listCodexAccountsInStore } from '../oauth/codex-account-store.js';
import { installRemoteCodexCliMirror, preflightScript } from '../task-agent/parent-host.js';
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR, codexMirrorHomes, mirrorHome } from './codex-cli-mirror.js';

const HOUR = 3_600_000, NAMES = ['default', 'team', 'third'];
let home = '', dir = '';
const env = () => ({ ...process.env, HOME: home, ELANOUS_CODEX_ACCOUNT: '', PATH: `${join(process.execPath, '..')}:${process.env.PATH}` });
const mirror = (account: string) => ({
  account,
  elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': { authMode: 'chatgpt', tokens: { accessToken: `a-${account}`, refreshToken: '', refresh_token: '', expiresAt: Date.now() + 5 * HOUR, tokenType: 'Bearer' } } } }),
  codexAuth: JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: `a-${account}`, refresh_token: '', refreshToken: '' } }),
});
const push = (...accounts: string[]): void => installRemoteCodexCliMirror({ host: 'server', cwd: '/repo' }, accounts.map(mirror), (_host, command, _timeout, input) => {
  const r = spawnSync('bash', ['-c', command], { env: env(), input, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
});
const probed = () => parseRemoteProbe(spawnSync('python3', ['-'], { env: env(), input: REMOTE_MIRROR_PROBE_PY, encoding: 'utf8' }).stdout)!.accounts.map(a => a.account);
// the line of the real preflight that counts codex accounts
const counted = () => spawnSync('bash', ['-c', preflightScript({ host: 'server', cwd: '/repo' })], { env: env(), encoding: 'utf8' }).stdout.split('\n').find(l => l.startsWith('codexAccounts='));
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'mirror-name-')); dir = join(home, CODEX_LEASE_REMOTE_DIR); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

const twoAccounts = (): void => {
  expect(listCodexAccountsInStore(join(dir, 'auth.json')).map(a => a.name).sort()).toEqual(['team', 'third']);
  expect(probed()).toEqual(['team', 'third']);
  expect(counted()).toBe('codexAccounts=2');
  const known = codexMirrorHomes(home, NAMES)!;
  expect(known.status).toEqual({ default: 'absent', team: 'ready', third: 'ready' });
  expect(mirrorHome(home, 'default')).toBeUndefined();
  expect(mirrorHome(home, 'third')).toBe(join(dir, 'codex-accounts', 'third'));
  expect(mirrorHome(home)).toBe(join(dir, 'codex-accounts', 'team')); // nobody named: the first account that was sent, under its own name
  expect(spawnSync('sh', ['-c', brainLoginProbe], { env: env(), encoding: 'utf8' }).stdout).toContain('brain_mirror=ready');
};

test('a push without default: the bare name says whose login it repeats, and no reader counts a third account', () => {
  push('team', 'third');
  expect(JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')).providers['openai-codex'].aliasOf).toBe('team');
  twoAccounts();
});

test('a server whose store has no bare entry works the same: the next version can stop writing it', () => {
  push('team', 'third');
  const file = join(dir, 'auth.json'), store = JSON.parse(readFileSync(file, 'utf8'));
  delete store.providers['openai-codex']; rmSync(file); writeFileSync(file, JSON.stringify(store)); rmSync(join(dir, 'codex-default'), { recursive: true });
  twoAccounts();
});

test('the bare entry is gone and its folder is left: still two accounts', () => {
  push('team', 'third');
  const file = join(dir, 'auth.json'), store = JSON.parse(readFileSync(file, 'utf8'));
  delete store.providers['openai-codex']; rmSync(file); writeFileSync(file, JSON.stringify(store));
  expect(existsSync(join(dir, 'codex-default'))).toBe(true);
  twoAccounts();
});

test('default is sent, but not first: a run that names nobody goes to the first account', () => {
  push('team', 'default');
  expect(mirrorHome(home)).toBe(join(dir, 'codex-accounts', 'team'));
  expect(mirrorHome(home, 'default')).toBe(join(dir, 'codex-default'));
  expect(probed()).toEqual(['default', 'team']);
});

test('a push with default is default', () => {
  push('default', 'team');
  expect(JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')).providers['openai-codex'].aliasOf).toBeUndefined();
  expect(probed()).toEqual(['default', 'team']);
  expect(codexMirrorHomes(home, NAMES)!.status).toEqual({ default: 'ready', team: 'ready', third: 'absent' });
  expect(mirrorHome(home)).toBe(join(dir, 'codex-default'));
});
