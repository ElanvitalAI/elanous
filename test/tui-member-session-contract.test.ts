import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, chmodSync, realpathSync, renameSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTuiMemberSession } from '../src/tui/member-session-contract.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('private Nexus app session is the only accepted TUI owner credential source', () => {
  const root = mkdtempSync(join(tmpdir(), 'tui-member-session-'));
  roots.push(root);
  const file = join(root, 'session.json');
  const now = Date.parse('2026-11-14T01:00:00.000Z');
  const valid = { nexusUrl: 'https://nexus.example.test/ignored', sessionToken: 'aps_simulatedIssuerToken',
    expiresAt: '2026-11-14T02:00:00.000Z', appSlug: 'kaist-demo' };
  const put = (value: unknown) => { writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); chmodSync(file, 0o600); };
  put(valid);
  expect(readTuiMemberSession(file, now)).toEqual({ nexusUrl: 'https://nexus.example.test',
    sessionToken: valid.sessionToken, appSlug: 'kaist-demo' });
  expect(readTuiMemberSession(file, Date.parse(valid.expiresAt))).toBeUndefined();
  expect(readTuiMemberSession(undefined, now)).toBeUndefined();
  expect(readTuiMemberSession('session.json', now)).toBeUndefined();
  chmodSync(file, 0o644);
  expect(readTuiMemberSession(file, now)).toBeUndefined();
  chmodSync(file, 0o600);
  const link = join(root, 'link.json');
  symlinkSync(file, link);
  expect(readTuiMemberSession(link, now)).toBeUndefined();
  put({ ...valid, memberId: 'unverified-owner' });
  expect(readTuiMemberSession(file, now)).toBeUndefined();
  put({ ...valid, nexusUrl: 'http://remote.example.test' });
  expect(readTuiMemberSession(file, now)).toBeUndefined();
  put({ ...valid, sessionToken: 'admin-token' });
  expect(readTuiMemberSession(file, now)).toBeUndefined();
  put({ ...valid, nexusUrl: 'http://127.0.0.1:3000' });
  expect(readTuiMemberSession(file, now)?.nexusUrl).toBe('http://127.0.0.1:3000');
});

test('r4 Windows session must resolve under profile or config', () => {
  const root = mkdtempSync(join(tmpdir(), 'session-win-')); roots.push(root);
  const path = join(root, 'session');
  writeFileSync(path, JSON.stringify({ nexusUrl: 'https://example.test', sessionToken: 'aps_fixture',
    expiresAt: '2030-01-01T00:00:00Z' }), { mode: 0o600 });
  const outside = { platform: 'win32', profile: tmpdir() + '/other', configDir: join(root, 'config') } as const;
  expect(!!readTuiMemberSession(path, 0, outside)).toBe(false);
  expect(!!readTuiMemberSession(path, 0, { ...outside, profile: root })).toBe(true);
  expect(!!readTuiMemberSession(path, 0, { ...outside, configDir: root })).toBe(true);
});

test.each(['swap', 'grow'])('r6 session rejects %s after lstat', change => {
  const root = mkdtempSync(join(tmpdir(), 'session-race-')); roots.push(root);
  const path = join(root, 'session');
  const data = JSON.stringify({ nexusUrl: 'https://example.test', sessionToken: 'aps_fixture', expiresAt: '2030-01-01' });
  writeFileSync(path, data, { mode: 0o600 });
  writeFileSync(path + '.next', data, { mode: 0o600 });
  const session = readTuiMemberSession(path, 0, { platform: 'win32', profile: root, configDir: root,
    realpath(file) {
      const canonical = realpathSync(file);
      if (file === path) {
        if (change === 'swap') renameSync(path + '.next', path);
        else appendFileSync(path, ' '.repeat(4096));
      }
      return canonical;
    } });
  expect(!!session).toBe(false);
});
