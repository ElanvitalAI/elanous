import { afterEach, expect, test } from 'bun:test';
import { closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_SECRET_HEADER, issueDesktopSecret, tryIssueDesktopSecret, shouldAttachDesktopSecret, verifyDesktopSecretHeader } from './desktop-secret.js';
import { desktopBrowserDiscoveryDir } from '../tool-runtime/desktop-browser-runtimes.js';
import { createWsBridge } from './ws-bridge.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tempHome = () => { const d = mkdtempSync(join(tmpdir(), 'desk-secret-')); dirs.push(d); return d; };

test('issueDesktopSecret creates a verifiable 0600 secret and removes it on cleanup', () => {
  const home = tempHome();
  const handle = issueDesktopSecret(home);
  const goodReq = new Request('http://127.0.0.1:31415/v1/acp', { headers: { [DESKTOP_SECRET_HEADER]: handle.token } });
  const badReq = new Request('http://127.0.0.1:31415/v1/acp', { headers: { [DESKTOP_SECRET_HEADER]: 'wrong' } });
  expect(verifyDesktopSecretHeader(goodReq, home)).toBe(true);
  expect(verifyDesktopSecretHeader(badReq, home)).toBe(false);
  handle.remove();
  expect(verifyDesktopSecretHeader(goodReq, home)).toBe(false);
});

test('shouldAttachDesktopSecret only attaches on loopback /v1/acp for the active daemon origin', () => {
  expect(shouldAttachDesktopSecret('ws://127.0.0.1:31415/v1/acp', 'http://127.0.0.1:31415')).toBe(true);
  expect(shouldAttachDesktopSecret('ws://127.0.0.1:31415/v1/voice/ws', 'http://127.0.0.1:31415')).toBe(false);
  expect(shouldAttachDesktopSecret('https://evil.example/v1/acp', 'http://127.0.0.1:31415')).toBe(false);
});

test('a secret that cannot be written leaves the app running and the door closed', () => {
  const home = join(tempHome(), 'taken');
  writeFileSync(home, 'a file where the folder should be');
  const lines: string[] = [];
  expect(tryIssueDesktopSecret(home, line => lines.push(line))).toBeNull();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('screen control stays closed');
  expect(verifyDesktopSecretHeader(new Request('http://127.0.0.1', { headers: { [DESKTOP_SECRET_HEADER]: 'x'.repeat(48) } }), home)).toBe(false);
});

test('filesystem errors do not expose secret-like path components in logs', () => {
  const marker = 'sensitive-path-component';
  const home = join(tempHome(), marker);
  writeFileSync(home, 'not a directory');
  const logs: string[] = [];
  expect(tryIssueDesktopSecret(home, line => logs.push(line))).toBeNull();
  expect(logs).toHaveLength(1);
  expect(logs[0]).toContain('screen control stays closed');
  expect(logs[0]).not.toContain(marker);
});

test('ws-bridge refuses localDesktop when only Electron User-Agent is sent, and accepts verified secret', () => {
  const home = tempHome();
  const handle = issueDesktopSecret(home);
  let upgradedState: { localDesktop?: boolean } | undefined;
  const bridge = createWsBridge({
    hostname: '127.0.0.1',
    port: 31415,
    acpOnConnection: async () => {},
    acpAudienceForUpgrade: () => 'operator',
    verifyLocalDesktop: (req) => verifyDesktopSecretHeader(req, home),
  });
  const server = {
    upgrade: (_req: Request, opts?: { data?: unknown }) => { upgradedState = (opts?.data as { state?: { localDesktop?: boolean } })?.state; return true; },
    requestIP: () => ({ address: '127.0.0.1' }),
  };

  // Electron UA without secret -> refused
  bridge.tryUpgrade(new Request('http://127.0.0.1:31415/v1/acp', {
    headers: { upgrade: 'websocket', 'user-agent': 'Mozilla/5.0 Electron/31.0.0' },
  }), server);
  expect(upgradedState?.localDesktop).toBe(false);

  // Valid secret + loopback + no proxy -> accepted
  bridge.tryUpgrade(new Request('http://127.0.0.1:31415/v1/acp', {
    headers: { upgrade: 'websocket', [DESKTOP_SECRET_HEADER]: handle.token },
  }), server);
  expect(upgradedState?.localDesktop).toBe(true);

  // Valid secret + proxy header -> refused
  bridge.tryUpgrade(new Request('http://127.0.0.1:31415/v1/acp', {
    headers: { upgrade: 'websocket', [DESKTOP_SECRET_HEADER]: handle.token, 'x-forwarded-for': '1.2.3.4' },
  }), server);
  expect(upgradedState?.localDesktop).toBe(false);

  handle.remove();
});

test('dead-owner secret file (including reused current PID) is removed and recreated with wx', () => {
  const home = tempHome();
  const dir = desktopBrowserDiscoveryDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const secretPath = join(dir, `desktop-secret-${process.pid}.json`);
  writeFileSync(secretPath, JSON.stringify({ token: 'crashed-token', pid: process.pid }), { mode: 0o600 });
  const oldFd = openSync(secretPath, 'r');
  const oldStat = fstatSync(oldFd, { bigint: true });

  const logs: string[] = [];
  const handle = tryIssueDesktopSecret(home, line => logs.push(line));
  const oldAfterStat = fstatSync(oldFd, { bigint: true });
  closeSync(oldFd);
  expect(handle).not.toBeNull();
  expect(oldAfterStat.nlink).toBe(0n);
  expect(lstatSync(secretPath, { bigint: true }).ino).not.toBe(oldStat.ino);
  expect(logs).toEqual([]);
  expect(handle!.token).not.toBe('crashed-token');
  expect(verifyDesktopSecretHeader(new Request('http://127.0.0.1:31415/v1/acp', { headers: { [DESKTOP_SECRET_HEADER]: handle!.token } }), home)).toBe(true);
  expect(verifyDesktopSecretHeader(new Request('http://127.0.0.1:31415/v1/acp', { headers: { [DESKTOP_SECRET_HEADER]: 'crashed-token' } }), home)).toBe(false);
  handle!.remove();

  writeFileSync(secretPath, JSON.stringify({ token: 'dead-other-token', pid: 2147483647 }), { mode: 0o600 });
  const second = tryIssueDesktopSecret(home, line => logs.push(line));
  expect(second).not.toBeNull();
  expect(logs).toEqual([]);
  second!.remove();
});

test('symlink at secret path is refused without modifying or removing the target', () => {
  const home = tempHome();
  const dir = desktopBrowserDiscoveryDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(home, 'target.txt');
  writeFileSync(target, 'keep-me', 'utf8');
  const secretPath = join(dir, `desktop-secret-${process.pid}.json`);
  symlinkSync(target, secretPath);
  const beforeLinkStat = lstatSync(secretPath, { bigint: true });

  const logs: string[] = [];
  expect(tryIssueDesktopSecret(home, line => logs.push(line))).toBeNull();
  const afterLinkStat = lstatSync(secretPath, { bigint: true });
  expect(readFileSync(target, 'utf8')).toBe('keep-me');
  expect(afterLinkStat.isSymbolicLink()).toBe(true);
  expect(afterLinkStat.ino).toBe(beforeLinkStat.ino);
  expect(afterLinkStat.ctimeNs).toBe(beforeLinkStat.ctimeNs);
  expect(logs).toHaveLength(1);
  expect(logs[0]).toContain('EEXIST');
  expect(logs[0]).toContain('symlink');
  expect(logs[0]).toContain('screen control stays closed');
  expect(logs[0]).not.toContain('keep-me');
});

test('live-owner secret file is refused without overwriting or leaking its secret', () => {
  const home = tempHome();
  const dir = desktopBrowserDiscoveryDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const secretPath = join(dir, `desktop-secret-${process.pid}.json`);
  const liveToken = 'live-process-secret-token';
  writeFileSync(secretPath, JSON.stringify({ token: liveToken, pid: process.ppid }), { mode: 0o600 });
  const liveFd = openSync(secretPath, 'r');
  const beforeStat = fstatSync(liveFd, { bigint: true });

  const logs: string[] = [];
  expect(tryIssueDesktopSecret(home, line => logs.push(line))).toBeNull();
  const afterFdStat = fstatSync(liveFd, { bigint: true });
  closeSync(liveFd);
  const afterPathStat = lstatSync(secretPath, { bigint: true });
  expect(afterFdStat.nlink).toBe(1n);
  expect(afterPathStat.ino).toBe(beforeStat.ino);
  expect(afterPathStat.ctimeNs).toBe(beforeStat.ctimeNs);
  expect(JSON.parse(readFileSync(secretPath, 'utf8'))).toEqual({ token: liveToken, pid: process.ppid });
  expect(logs).toHaveLength(1);
  expect(logs[0]).toContain('EEXIST');
  expect(logs[0]).toContain('live process');
  expect(logs[0]).toContain('screen control stays closed');
  expect(logs[0]).not.toContain(liveToken);
});
