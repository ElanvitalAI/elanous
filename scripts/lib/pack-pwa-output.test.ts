import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { packPwaOutput } from './pack-pwa-output.js';

test('rejects a cached root prerender error without replacing the release archive', () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-pwa-error-'));
  try {
    const out = join(root, 'apps/pwa/out');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'index.html'), '<html id="__next_error__"></html>');
    const archive = join(root, 'elanous.tgz');
    mkdirSync(join(root, 'package'));
    writeFileSync(join(root, 'package/package.json'), '{"name":"elanous"}');
    expect(spawnSync('tar', ['-czf', archive, '-C', root, 'package']).status).toBe(0);
    const original = readFileSync(archive);

    expect(() => packPwaOutput(root, archive)).toThrow('__next_error__');
    expect(readFileSync(archive)).toEqual(original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// bsdtar `-t` hides AppleDouble members (it folds them back into xattrs), so read the raw tar headers.
function rawMemberNames(archive: string): string[] {
  const tar = gunzipSync(readFileSync(archive));
  const names: string[] = [];
  const field = (block: Buffer, start: number, length: number): string => block.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
  for (let offset = 0; offset + 512 <= tar.length;) {
    const block = tar.subarray(offset, offset + 512);
    if (block.every((byte) => byte === 0)) break;
    const size = Number.parseInt(field(block, 124, 12).trim() || '0', 8);
    const type = field(block, 156, 1);
    const prefix = field(block, 345, 155);
    if (type !== 'x' && type !== 'g') names.push(prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

// OP 0.3.29: v0.3.28 tgz carried 10,365 AppleDouble `._*` members from the macOS tar repack.
test('packPwaOutput repacks without AppleDouble members even when PWA files carry xattrs', () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-pwa-appledouble-'));
  try {
    const out = join(root, 'apps/pwa/out');
    mkdirSync(join(out, 'assets'), { recursive: true });
    writeFileSync(join(out, 'index.html'), '<!doctype html><title>pwa</title>\n');
    writeFileSync(join(out, 'assets/app.js'), 'console.log(1);\n');
    mkdirSync(join(root, 'pkg/package'), { recursive: true });
    writeFileSync(join(root, 'pkg/package/package.json'), '{"name":"elanous","version":"0.0.0"}\n');
    if (process.platform === 'darwin') {
      for (const file of ['index.html', 'assets/app.js']) {
        expect(spawnSync('xattr', ['-w', 'com.elanous.test', 'x', join(out, file)]).status).toBe(0);
      }
    }
    const archive = join(root, 'elanous.tgz');
    expect(spawnSync('tar', ['-czf', archive, '-C', join(root, 'pkg'), 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } }).status).toBe(0);
    packPwaOutput(root, archive);
    const entries = rawMemberNames(archive);
    expect(entries).toContain('package/apps/pwa/out/index.html');
    expect(entries).toContain('package/apps/pwa/out/assets/app.js');
    expect(entries.filter((entry) => entry.split('/').some((part) => part.startsWith('._')))).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('streams package entries without extracting them and replaces old screens deterministically', () => {
  const root = mkdtempSync(join(tmpdir(), 'pack-pwa-stream-'));
  const oldPath = process.env.PATH;
  try {
    const out = join(root, 'apps/pwa/out');
    const pkg = join(root, 'input/package');
    mkdirSync(join(pkg, 'apps/pwa/out'), { recursive: true });
    mkdirSync(join(pkg, 'apps/pwa/.pwa-generations/old'), { recursive: true });
    mkdirSync(join(pkg, 'other'), { recursive: true });
    mkdirSync(join(out, 'x'.repeat(90)), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{"name":"test-pwa","version":"1.0.0"}');
    writeFileSync(join(pkg, 'other/keep'), 'preserved');
    writeFileSync(join(pkg, 'apps/pwa/out/old'), 'old');
    writeFileSync(join(pkg, 'apps/pwa/.pwa-generations/old/file'), 'old');
    writeFileSync(join(out, 'index.html'), '<html>new</html>');
    writeFileSync(join(out, 'x'.repeat(90), 'long.txt'), 'long path');
    const first = join(root, 'one.tgz');
    const second = join(root, 'two.tgz');
    expect(spawnSync('tar', ['-czf', first, '-C', join(root, 'input'), 'package']).status).toBe(0);
    copyFileSync(first, second);
    // The former implementation calls tar -xzf to unpack the entire package.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'tar'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    process.env.PATH = bin + ':' + oldPath;
    packPwaOutput(root, first);
    packPwaOutput(root, second);
    process.env.PATH = oldPath;
    expect(readFileSync(first)).toEqual(readFileSync(second));
    const listing = spawnSync('tar', ['-tzf', first], { encoding: 'utf8' });
    expect(listing.status).toBe(0);
    expect(listing.stdout).toContain('package/apps/pwa/out/index.html');
    expect(listing.stdout).not.toContain('.pwa-generations');
    expect(listing.stdout).not.toContain('/out/old');
    const unpack = join(root, 'unpack');
    mkdirSync(unpack);
    expect(spawnSync('tar', ['-xzf', first, '-C', unpack]).status).toBe(0);
    expect(readFileSync(join(unpack, 'package/other/keep'), 'utf8')).toBe('preserved');
    const project = join(root, 'project');
    mkdirSync(project);
    writeFileSync(join(project, 'package.json'), '{"name":"consumer","version":"1.0.0"}');
    const install = spawnSync(process.execPath, ['add', first, '--ignore-scripts'], { cwd: project, encoding: 'utf8', env: { ...process.env, HOME: root, BUN_INSTALL_CACHE_DIR: join(root, 'cache') } });
    expect(install.status).toBe(0);
    expect(readFileSync(join(project, 'node_modules/test-pwa/other/keep'), 'utf8')).toBe('preserved');
    expect(readFileSync(join(unpack, 'package/apps/pwa/out', 'x'.repeat(90), 'long.txt'), 'utf8')).toBe('long path');
    const original = readFileSync(first);
    symlinkSync('index.html', join(out, 'link'));
    expect(() => packPwaOutput(root, first)).toThrow('non-regular');
    expect(readFileSync(first)).toEqual(original);
    rmSync(join(out, 'link'));
    writeFileSync(first, original.subarray(0, Math.floor(original.length / 2)));
    const broken = readFileSync(first);
    expect(() => packPwaOutput(root, first)).toThrow('PWA archive operation failed');
    expect(readFileSync(first)).toEqual(broken);
  } finally {
    process.env.PATH = oldPath;
    rmSync(root, { recursive: true, force: true });
  }
});
