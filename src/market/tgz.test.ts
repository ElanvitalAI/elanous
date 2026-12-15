import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { packDirDeterministic, readMarketTgz } from './tgz';

function fixture(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'market-tgz-'));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function entries(archive: Uint8Array) {
  const tar = gunzipSync(archive);
  const result: Array<{ name: string; mode: number; uid: number; gid: number; mtime: number; type: string; data: string }> = [];
  const value = (part: Buffer) => part.toString('utf8').replace(/\0.*$/, '');
  const octal = (part: Buffer) => parseInt(value(part).trim(), 8);
  let offset = 0;
  while (tar.subarray(offset, offset + 512).some(byte => byte !== 0)) {
    const h = tar.subarray(offset, offset + 512);
    expect(h.subarray(257, 263).toString()).toBe('ustar\0');
    const size = octal(h.subarray(124, 136));
    const prefix = value(h.subarray(345, 500));
    const name = value(h.subarray(0, 100));
    result.push({ name: prefix ? `${prefix}/${name}` : name, mode: octal(h.subarray(100, 108)),
      uid: octal(h.subarray(108, 116)), gid: octal(h.subarray(116, 124)), mtime: octal(h.subarray(136, 148)),
      type: value(h.subarray(156, 157)), data: tar.subarray(offset + 512, offset + 512 + size).toString() });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  expect(tar.subarray(offset).every(byte => byte === 0)).toBe(true);
  return result;
}

describe('packDirDeterministic', () => {
  test('packs sorted files only with normalized headers and reads with system tar', () => fixture(dir => {
    mkdirSync(join(dir, 'nested'));
    writeFileSync(join(dir, 'z'), 'last');
    writeFileSync(join(dir, 'nested', 'run'), 'run');
    chmodSync(join(dir, 'nested', 'run'), 0o751);
    writeFileSync(join(dir, 'A'), 'first');
    const archive = packDirDeterministic(dir);
    expect(entries(archive)).toEqual([
      { name: 'A', mode: 0o644, uid: 0, gid: 0, mtime: 0, type: '0', data: 'first' },
      { name: 'nested/run', mode: 0o755, uid: 0, gid: 0, mtime: 0, type: '0', data: 'run' },
      { name: 'z', mode: 0o644, uid: 0, gid: 0, mtime: 0, type: '0', data: 'last' },
    ]);
    expect(Buffer.from(archive).readUInt32LE(4)).toBe(0);
    const tar = spawnSync('tar', ['-tzf', '-'], { input: archive, encoding: 'utf8' });
    expect(tar.status).toBe(0);
    expect(tar.stdout.trim().split('\n')).toEqual(['A', 'nested/run', 'z']);
  }));

  test('same bytes after mtime change, different sha after content change', () => fixture(dir => {
    writeFileSync(join(dir, 'a'), 'a');
    const before = packDirDeterministic(dir);
    expect(packDirDeterministic(dir)).toEqual(before);
    utimesSync(join(dir, 'a'), new Date('2001-01-01'), new Date('2030-01-01'));
    expect(packDirDeterministic(dir)).toEqual(before);
    writeFileSync(join(dir, 'a'), 'b');
    expect(createHash('sha256').update(packDirDeterministic(dir)).digest('hex'))
      .not.toBe(createHash('sha256').update(before).digest('hex'));
  }));

  test('excludes .git, node_modules, .DS_Store and custom exclusion', () => fixture(dir => {
    mkdirSync(join(dir, '.git'));
    mkdirSync(join(dir, 'node_modules'));
    writeFileSync(join(dir, '.git', 'config'), 'secret');
    writeFileSync(join(dir, 'node_modules', 'dep'), 'dep');
    writeFileSync(join(dir, '.DS_Store'), 'metadata');
    writeFileSync(join(dir, 'keep'), 'keep');
    writeFileSync(join(dir, 'omit'), 'omit');
    expect(entries(packDirDeterministic(dir)).map(e => e.name)).toEqual(['keep', 'omit']);
    expect(entries(packDirDeterministic(dir, { exclude: /omit/g })).map(e => e.name)).toEqual(['keep']);
  }));

  test('bundles external directories deterministically, excluding .env files and conflicting paths', () => fixture(dir => {
    const pack = join(dir, 'pack');
    const skill = join(dir, 'source');
    mkdirSync(pack);
    mkdirSync(skill);
    writeFileSync(join(pack, 'plugin.json'), '{}');
    writeFileSync(join(pack, '.env'), 'secret');
    writeFileSync(join(pack, '.environment'), 'secret');
    writeFileSync(join(skill, '.env.local'), 'secret');
    writeFileSync(join(skill, 'skill.md'), 'lowercase');
    const second = join(dir, 'second');
    mkdirSync(second);
    writeFileSync(join(second, 'SKILL.md'), 'second');
    const opts = { extraDirs: [{ from: second, as: 'skills/zeta' }, { from: skill, as: 'skills/demo' }] };
    const first = packDirDeterministic(pack, opts);
    expect(packDirDeterministic(pack, opts)).toEqual(first);
    expect(entries(first).map(entry => entry.name)).toEqual(['plugin.json', 'skills/demo/SKILL.md', 'skills/zeta/SKILL.md']);
    expect(entries(first)[1]?.data).toBe('lowercase');
    expect(entries(first)[2]?.data).toBe('second');
    mkdirSync(join(pack, 'skills', 'demo'), { recursive: true });
    expect(() => packDirDeterministic(pack, opts)).toThrow('bundle-conflict');
  }));

  test('rejects symlinks and unrepresentable ustar paths', () => fixture(dir => {
    symlinkSync(dir, join(dir, 'link'));
    expect(() => packDirDeterministic(dir)).toThrow('symbolic link');
    rmSync(join(dir, 'link'));
    writeFileSync(join(dir, 'x'.repeat(101)), 'x');
    expect(() => packDirDeterministic(dir)).toThrow('ustar limits');
  }));
});

test('Windows bundle paths use portable separators before validation and collision checks', () => fixture(dir => {
  const from = join(dir, 'note');
  writeFileSync(from, 'hello');
  const pack = (...names: string[]) => packDirDeterministic(dir, { extraDirs: names.map(as => ({ from, as })) });
  expect(entries(pack('docs\\한글 파일.txt')).map(entry => entry.name)).toEqual(['docs/한글 파일.txt', 'note']);
  expect(() => pack('docs\\note', 'docs/note')).toThrow('bundle-conflict');
  for (const unsafe of ['..\\file', 'docs/..\\file', 'C:\\file', 'C:file', '\\\\share\\file', '\\file', 'docs\\.env', 'docs\\file:stream', 'a\0b']) {
    expect(() => pack(unsafe)).toThrow('invalid destination');
  }
}));

test('Windows market reader validates checksums, paths and types before extraction', () => fixture(dir => {
  writeFileSync(join(dir, 'note'), Buffer.from([0, 255]));
  const tar = gunzipSync(packDirDeterministic(dir));
  function archive(name: string, type = '0') {
    const copy = Buffer.from(tar);
    copy.fill(0, 0, 100);
    copy.write(name);
    copy.write(type, 156);
    copy.fill(0x20, 148, 156);
    const sum = copy.subarray(0, 512).reduce((a, b) => a + b, 0);
    copy.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return gzipSync(copy);
  }
  expect(readMarketTgz(archive('docs/한글 파일.txt'), tar.length)).toEqual([
    { path: 'docs/한글 파일.txt', directory: false, data: Buffer.from([0, 255]) },
  ]);
  for (const name of ['../outside', '/root', 'C:/root', 'a\\..\\b', 'a/.. /b', 'x:stream', 'COM1.txt', '//server/share']) {
    expect(() => readMarketTgz(archive(name), tar.length)).toThrow('unsafe plugin path');
  }
  for (const type of ['1', '2', '3', '4', '6', 'K', 'g']) {
    expect(() => readMarketTgz(archive('note', type), tar.length)).toThrow('links or special files');
  }
  expect(() => readMarketTgz(gzipSync(tar.subarray(0, 512)), tar.length)).toThrow('truncated');
  tar[0] ^= 1;
  expect(() => readMarketTgz(gzipSync(tar), tar.length)).toThrow('invalid ustar header');
}));

function member(type: string, name: string, body: string, gnu = false) {
  const data = Buffer.from(body);
  const header = Buffer.alloc(512);
  Buffer.from(name).copy(header, 0, 0, 100);
  header.write(data.length.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write(gnu ? 'ustar  \0' : 'ustar\0' + '00', 257);
  header.write(header.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

function readMembers(...members: Buffer[]) {
  const tar = Buffer.concat([...members, Buffer.alloc(1024)]);
  return readMarketTgz(gzipSync(tar), tar.length);
}

function paxRecord(key: string, value: string) {
  const record = ' ' + key + '=' + value + '\n';
  let length = Buffer.byteLength(record);
  while (length !== Buffer.byteLength(length + record)) length = Buffer.byteLength(length + record);
  return length + record;
}

function paxPath(path: string) {
  return member('x', 'PaxHeader', paxRecord('path', path));
}

const longName = 'docs/' + '한글'.repeat(18) + '.txt';
test('GNU long name replaces a truncated UTF-8 header once', () => {
  expect(readMembers(member('L', '././@LongLink', longName + '\0', true),
    member('0', longName, '내용', true), member('\0', 'next', 'ok', true))).toEqual([
    { path: longName, directory: false, data: Buffer.from('내용') },
    { path: 'next', directory: false, data: Buffer.from('ok') },
  ]);
});

test('PAX path uses byte lengths and applies to one file', () => {
  expect(readMembers(paxPath(longName), member('0', 'fallback', '내용'), member('0', 'next', 'ok'))).toEqual([
    { path: longName, directory: false, data: Buffer.from('내용') },
    { path: 'next', directory: false, data: Buffer.from('ok') },
  ]);
});

test('extended names use the same Windows checks and cannot change entry types', () => {
  const file = member('0', 'safe', '');
  for (const path of ['', '../file', '/root', 'a\\b', 'a:b', 'a\nb', 'a\0b', 'a//b', 'a.', 'a ', 'NUL.txt']) {
    for (const ext of [paxPath(path), member('L', 'long', path + '\0', true)]) {
      expect(() => readMembers(ext, file)).toThrow('unsafe plugin path');
    }
  }
  for (const type of ['K', '1', '2', '3', '4', '6']) {
    expect(() => readMembers(paxPath('safe'), member(type, 'safe', '', true))).toThrow('links or special files');
  }
  expect(() => readMembers(paxPath('unused'))).toThrow('malformed');
  expect(() => readMembers(member('L', 'long', 'missing terminator'), file)).toThrow('GNU');
  for (const record of ['0 path=x\n', '99 path=x\n', '9 path=x!', '9 path=x\n9 path=y\n']) {
    expect(() => readMembers(member('x', 'meta', record), file)).toThrow('PAX');
  }
});

// Captured once with npm 11.11.1 pack and GNU tar 1.35 (--format=pax and default).
// macOS bsdtar 3.5.3 (--no-mac-metadata --xattrs --format=pax) wrote both xattr prefixes.
for (const format of ['npm', 'pax', 'gnu', 'bsdtar']) {
  test(`fixed ${format} archive preserves the package tree and Korean file bytes`, () => {
    const encoded = readFileSync(join(import.meta.dir, '__fixtures__', format + '.tgz.b64'), 'ascii');
    expect(readMarketTgz(Buffer.from(encoded, 'base64'), 10240)).toEqual([
      { path: 'package/package.json', directory: false, data: Buffer.from('{"name":"pax-example","version":"1.0.0"}\n') },
      { path: 'package/' + '한글'.repeat(18) + '.txt', directory: false, data: Buffer.from('내용\n') },
    ]);
  });
}

test('PAX ignores known metadata and accepts matching decimal byte size once', () => {
  const metadata = ['mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'comment', 'charset']
    .map(key => paxRecord(key, '1')).join('');
  const meta = member('x', 'meta', metadata + paxRecord('size', '10') + paxRecord('path', 'note'));
  expect(readMembers(meta, member('0', 'fallback', '0123456789'), member('0', 'next', ''))).toEqual([
    { path: 'note', directory: false, data: Buffer.from('0123456789') },
    { path: 'next', directory: false, data: Buffer.alloc(0) },
  ]);
});

test('PAX rejects BINARY hdrcharset', () => {
  const meta = member('x', 'meta', paxRecord('hdrcharset', 'BINARY'));
  expect(() => readMembers(meta, member('0', 'safe', ''))).toThrow('unsupported PAX hdrcharset');
});

test('PAX accepts ISO-IR 10646 2000 UTF-8 hdrcharset', () => {
  const meta = member('x', 'meta', paxRecord('hdrcharset', 'ISO-IR 10646 2000 UTF-8') + paxRecord('path', '한글'));
  expect(readMembers(meta, member('0', 'fallback', ''))[0].path).toBe('한글');
});

for (const value of ['00010', '9007199254740992', '']) {
  test(`PAX rejects size="${value}"`, () => {
    const meta = member('x', 'meta', paxRecord('size', value));
    expect(() => readMembers(meta, member('0', 'safe', '0123456789'))).toThrow('invalid PAX size');
  });
}

for (const key of ['LIBARCHIVE.xattr.', 'SCHILY.xattr.']) {
  test(`PAX rejects empty attribute name in ${key}`, () => {
    const meta = member('x', 'meta', paxRecord(key, '1'));
    expect(() => readMembers(meta, member('0', 'safe', ''))).toThrow('unsupported PAX key');
  });
}

test('PAX rejects invalid or duplicate sizes', () => {
  for (const record of ['-1', '0x0', '0.0', ' 0', '0\n'].map(value => paxRecord('size', value))
    .concat(paxRecord('size', '0').repeat(2))) {
    expect(() => readMembers(member('x', 'meta', record), member('0', 'safe', ''))).toThrow('invalid PAX size');
  }
});

test('PAX size cannot turn a data block into a second file header', () => {
  // PAX counts the next 512 bytes as data, while the ustar header declares zero.
  const meta = member('x', 'meta', '13 path=note\n12 size=512\n');
  expect(() => readMembers(meta, member('0', 'note', ''), member('0', 'hidden', ''))).toThrow('PAX size mismatch');
});

test('PAX rejects linkpath, sparse and unknown keys', () => {
  for (const key of ['linkpath', 'GNU.sparse.map', 'GNU.sparse.size', 'SCHILY.realsize', 'other']) {
    const record = paxRecord(key, '1');
    expect(() => readMembers(member('x', 'meta', record), member('0', 'safe', ''))).toThrow('unsupported PAX key');
  }
});

test('GNU and PAX extension bodies are limited to 64 KiB including framing', () => {
  const file = member('0', 'safe', '');
  for (const size of [65536, 65537]) {
    const long = member('L', 'long', 'a'.repeat(size - 1) + '\0', true);
    const pax = paxPath('a'.repeat(size - '65536 path=\n'.length));
    for (const ext of [long, pax]) {
      if (size === 65536) expect(readMembers(ext, file)).toHaveLength(1);
      else expect(() => readMembers(ext, file)).toThrow('invalid tar extension');
    }
  }
});
