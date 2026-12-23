import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nameFrom, tarPlace } from './tar-place.js';

const roots: string[] = [];
const box = () => { const dir = mkdtempSync(join(tmpdir(), 'tar-place-')); roots.push(dir); return dir; };
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const ascii = (s: string) => /^[\x20-\x7e]+$/.test(s);

/** Windows tar.exe on an English PC: an argument outside the ANSI page cannot name a file. */
const englishWindowsTar = (args: string[], cwd: string) => args.every(ascii)
  ? spawnSync('tar', args, { cwd, encoding: 'utf8' })
  : { status: 1, stderr: 'Error opening archive: Failed to open' };

function packed(dir: string, name: string) {
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'package.json'), '{"version":"0.4.24"}');
  expect(spawnSync('tar', ['-czf', join(dir, name), '-C', join(dir, 'src'), 'package.json']).status).toBe(0);
  return join(dir, name);
}

describe('tarPlace (WIN-KOREAN-USER-FIRST-SETUP)', () => {
  test('a Korean account folder unpacks although tar.exe cannot read Korean arguments', () => {
    const home = join(box(), '홍길동'); mkdirSync(join(home, 'out'), { recursive: true });
    const archive = packed(home, 'package.tgz');
    // The shape 0.4.24 shipped with, on the same files.
    expect(englishWindowsTar(['-xzf', archive, '-C', join(home, 'out')], home).status).toBe(1);
    const place = tarPlace(archive, join(home, 'out'));
    expect(place.archive).toBe(join('..', 'package.tgz'));
    expect(englishWindowsTar(['-xzf', place.archive], place.cwd).status).toBe(0);
    place.done();
    expect(readFileSync(join(home, 'out', 'package.json'), 'utf8')).toContain('0.4.24');
    expect(existsSync(archive)).toBe(true);
  });

  test('a Korean archive name goes through a short-lived name in the person\'s own target folder, never a shared one', () => {
    const home = join(box(), '홍길동'); const out = join(home, 'out'); mkdirSync(out, { recursive: true });
    const archive = packed(home, '내 파일.tgz');
    const place = tarPlace(archive, out);
    expect(place.cwd).toBe(out);
    expect(ascii(place.archive)).toBe(true);
    expect(readdirSync(out)).toHaveLength(1);
    expect(englishWindowsTar(['-xzf', place.archive], place.cwd).status).toBe(0);
    place.done();
    expect(readdirSync(out)).toEqual(['package.json']);
    expect(existsSync(archive)).toBe(true);
  });

  test('a target folder that does not exist yet is made (a browser extension unpacks into a new one)', () => {
    const home = join(box(), '홍길동'); mkdirSync(home, { recursive: true });
    const place = tarPlace(packed(home, 'ext.tgz'), join(home, 'work', 'x'));
    expect(englishWindowsTar(['-xzf', place.archive], place.cwd).status).toBe(0);
    expect(readdirSync(join(home, 'work', 'x'))).toEqual(['package.json']);
  });

  test('two unpacks of the same archive do not share a name', () => {
    const home = join(box(), '홍길동'); const out = join(home, 'out'); mkdirSync(out, { recursive: true });
    const archive = packed(home, '내 파일.tgz');
    const [a, b] = [tarPlace(archive, out), tarPlace(archive, out)];
    expect(a.archive).not.toBe(b.archive);
    a.done(); b.done();
  });

  test('Windows paths: same account → relative, never a bare option; another drive or a Korean name → none', () => {
    const local = 'C:\\Users\\홍길동\\AppData\\Local';
    expect(nameFrom(`${local}\\Elanous\\stage\\tree`, `${local}\\Elanous\\stage\\pwsh.zip`, 'win32')).toBe('..\\pwsh.zip');
    expect(nameFrom(`${local}\\s`, `${local}\\s\\-x.zip`, 'win32')).toBe('.\\-x.zip');
    expect(nameFrom(`${local}\\s`, 'D:\\x.zip', 'win32')).toBeNull();
    expect(nameFrom(`${local}\\s`, `${local}\\내 파일.zip`, 'win32')).toBeNull();
  });
});
