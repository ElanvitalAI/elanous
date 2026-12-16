import { afterEach, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { chmodSync, linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRelayMemberKeyId, writeRelayMemberKeyBinding } from './member-key-binding.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const id = '11111111-1111-4111-8111-111111111111';
const key = 'emk_SyntheticPrivateOnly';
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'member-key-binding-'))); roots.push(root);
  const keyPath = join(root, 'relay-member.key');
  writeFileSync(keyPath, key + '\n', { flag: 'wx', mode: 0o600 });
  const configPath = join(root, 'config.json');
  writeFileSync(configPath, JSON.stringify({ nexus: { relay: {
    memberNexusUrl: 'https://api.elanous.ai', memberKeyFile: keyPath,
  } } }), { flag: 'wx', mode: 0o600 });
  const options = { configDir: root, profile: root };
  const issue = () => writeRelayMemberKeyBinding(keyPath, id, key, options);
  const read = () => readRelayMemberKeyId(root, options);
  return { root, keyPath, configPath, issue, read, bindingPath: keyPath + '.binding.json' };
}

test('official issue key ID binds only to the current private key and issuer', () => {
  const f = fixture();
  expect(f.read()).toBeUndefined();
  f.issue();
  expect(f.read()).toBe(id);
  const binding = JSON.parse(readFileSync(f.bindingPath, 'utf8'));
  expect(binding).toEqual({ schemaVersion: 1, keyId: id, issuerOrigin: 'https://api.elanous.ai',
    keySha256: createHash('sha256').update(key).digest('hex') });
  expect(readFileSync(f.bindingPath, 'utf8')).not.toContain(key);
  expect(() => f.issue()).toThrow();
  writeFileSync(f.keyPath, 'emk_ReplacedPrivateOnly\n');
  expect(f.read()).toBeUndefined();
});

test('stale, foreign or hard-linked binding metadata cannot supply a relay key ID', () => {
  const f = fixture();
  f.issue();
  const original = readFileSync(f.bindingPath, 'utf8');
  const replaced = (body: unknown) => writeFileSync(f.bindingPath, JSON.stringify(body) + '\n');
  const value = JSON.parse(original);
  replaced({ ...value, issuerOrigin: 'https://foreign.invalid' });
  expect(f.read()).toBeUndefined();
  replaced({ ...value, ownerId: 'forged' });
  expect(f.read()).toBeUndefined();
  replaced(value);
  expect(f.read()).toBe(id);
  linkSync(f.bindingPath, join(f.root, 'other-link'));
  expect(f.read()).toBeUndefined();
});

test.skipIf(process.platform === 'win32')('POSIX refuses permissive binding metadata', () => {
  const f = fixture();
  f.issue();
  chmodSync(f.bindingPath, 0o644);
  expect(f.read()).toBeUndefined();
  chmodSync(f.bindingPath, 0o600);
  expect(f.read()).toBe(id);
});

test('a nonofficial configured origin is refused without discovery', () => {
  const f = fixture();
  f.issue();
  writeFileSync(f.configPath, JSON.stringify({ nexus: { relay: {
    memberNexusUrl: 'https://foreign.invalid', memberKeyFile: f.keyPath,
  } } }));
  expect(f.read()).toBeUndefined();
});

test.skipIf(process.platform === 'win32')('POSIX refuses a symlinked key', () => {
  const f = fixture();
  f.issue();
  const other = join(f.root, 'other.key');
  writeFileSync(other, key + '\n', { mode: 0o600 });
  rmSync(f.keyPath); symlinkSync(other, f.keyPath);
  expect(f.read()).toBeUndefined();
});

test('Windows accepts a trusted config or profile without POSIX flags, never an arbitrary key directory', () => {
  const f = fixture();
  const other = fixture();
  const options = { platform: 'win32' as const, constants: { O_RDONLY: 0 }, profile: other.root, configDir: other.root };
  expect(() => writeRelayMemberKeyBinding(f.keyPath, id, key, options)).toThrow();
  writeRelayMemberKeyBinding(f.keyPath, id, key, { ...options, configDir: f.root });
  expect(readRelayMemberKeyId(f.root, options)).toBeUndefined();
  expect(readRelayMemberKeyId(f.root, { ...options, profile: f.root })).toBe(id);
  expect(readRelayMemberKeyId(f.root, { ...options, platform: 'linux', configDir: f.root })).toBeUndefined();
});

test('Windows refuses a key or binding reported as a link by lstat', () => {
  const f = fixture();
  const options = { platform: 'win32' as const, configDir: f.root, profile: f.root };
  writeRelayMemberKeyBinding(f.keyPath, id, key, options);
  expect(readRelayMemberKeyId(f.root, options)).toBe(id);
  const lstat = fs.lstatSync;
  for (const path of [f.keyPath, f.bindingPath]) {
    const stat = spyOn(fs, 'lstatSync');
    try {
      stat.mockImplementation(((name: string) => {
        const result = lstat(name);
        if (name === path) result.isSymbolicLink = () => true;
        return result;
      }) as typeof lstat);
      expect(readRelayMemberKeyId(f.root, options)).toBeUndefined();
      expect(stat).toHaveBeenCalledWith(path);
    } finally { stat.mockRestore(); }
  }
});
