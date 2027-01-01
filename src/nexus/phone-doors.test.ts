import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPhoneDoorInventory, findPhoneWords, phoneRouteReferences } from './phone-doors.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function trial(): string {
  const root = mkdtempSync(join(tmpdir(), 'phone-doors-')); roots.push(root);
  mkdirSync(join(root, 'apps/ios'), { recursive: true });
  mkdirSync(join(root, 'graphs/policies'), { recursive: true });
  return root;
}

test('detects unlisted interpolated and query routes with their source file', () => {
  const root = trial();
  writeFileSync(join(root, 'graphs/policies/phone-doors.yaml'), 'routes:\n  - /v1/share\n');
  writeFileSync(join(root, 'apps/ios/Phone.swift'), 'let a = "/v1/share"\nlet b = "/v1/new/\\(id)/send?token=x"');
  expect(checkPhoneDoorInventory(root)).toEqual({ routes: ['/v1/share'], missing: [{ route: '/v1/new/:value/send', file: 'apps/ios/Phone.swift' }] });
  expect(phoneRouteReferences('let path = "/v1/share?x=1"', 'a.swift')).toEqual([{ route: '/v1/share', file: 'a.swift' }]);
});

test('fails closed for absent or empty sources and invalid inventory', () => {
  const root = trial();
  writeFileSync(join(root, 'graphs/policies/phone-doors.yaml'), 'routes: []\n');
  expect(() => checkPhoneDoorInventory(root)).toThrow('nonempty');
  writeFileSync(join(root, 'graphs/policies/phone-doors.yaml'), 'routes:\n  - /v1/share\n');
  expect(() => checkPhoneDoorInventory(root)).toThrow('no Swift');
  writeFileSync(join(root, 'apps/ios/Phone.swift'), 'let path = "/v1/share"');
  expect(checkPhoneDoorInventory(root).missing).toEqual([]);
  writeFileSync(join(root, 'graphs/policies/phone-doors.yaml'), 'routes:\n  - /v1/share\n  - /v1/share\n');
  expect(() => checkPhoneDoorInventory(root)).toThrow('duplicate');
});

test('finds marker bytes in WAL and filenames while allowing only the accepted marker in its exact store', () => {
  const root = trial();
  mkdirSync(join(root, 'nexus/saved'), { recursive: true });
  mkdirSync(join(root, 'nexus/event-rules'), { recursive: true });
  writeFileSync(join(root, 'nexus/saved/saved.sqlite'), 'accepted refused');
  writeFileSync(join(root, 'nexus/event-rules/event-rules.sqlite-wal'), Buffer.from('\u0000accepted\u0000refused'));
  writeFileSync(join(root, 'refused.log'), 'no content');
  expect(findPhoneWords(root, [
    { door: 'saved', word: 'accepted', allowedFiles: ['nexus/saved/saved.sqlite'] },
    { door: 'refusal', word: 'refused' },
  ])).toEqual([
    { door: 'saved', file: 'nexus/event-rules/event-rules.sqlite-wal' },
    { door: 'refusal', file: 'nexus/event-rules/event-rules.sqlite-wal' },
    { door: 'refusal', file: 'nexus/saved/saved.sqlite' },
    { door: 'refusal', file: 'refused.log' },
  ]);
});

test('finds UTF-16 markers in trial files', () => {
  const root = mkdtempSync(join(tmpdir(), 'phone-words-utf16-'));
  try {
    writeFileSync(join(root, 'le.log'), Buffer.from('phone secret', 'utf16le'));
    writeFileSync(join(root, 'be.log'), Buffer.from('phone secret', 'utf16le').swap16());
    expect(findPhoneWords(root, [{ door: 'share', word: 'phone secret' }])).toEqual([
      { door: 'share', file: 'be.log' }, { door: 'share', file: 'le.log' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('fails closed on symlinks and empty markers in the trial home', () => {
  const root = trial();
  expect(() => findPhoneWords(root, [])).toThrow('must not be empty');
  symlinkSync('/tmp', join(root, 'outside'));
  expect(() => findPhoneWords(root, [{ door: 'share', word: 'marker' }])).toThrow('symlink');
});

test('refuses symlinked phone sources instead of following them outside the checkout', () => {
  const root = trial();
  writeFileSync(join(root, 'graphs/policies/phone-doors.yaml'), 'routes:\n  - /v1/share\n');
  const outside = join(root, 'outside.swift');
  writeFileSync(outside, 'let path = "/v1/external"');
  symlinkSync(outside, join(root, 'apps/ios/external.swift'));
  expect(() => checkPhoneDoorInventory(root)).toThrow('symlink');
});
