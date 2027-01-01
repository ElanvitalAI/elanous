import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectStaticFolder } from './add-folder.js';

test('inspection refuses private paths and links without reading their contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-inspect-'));
  try {
    expect(() => inspectStaticFolder(root)).toThrow('Missing index.html');
    writeFileSync(join(root, 'index.html'), '<p>hello</p>');
    expect(() => inspectStaticFolder(root)).not.toThrow();
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'nested', 'signing.key'), 'fixture');
    expect(() => inspectStaticFolder(root)).toThrow('nested/signing.key');
    rmSync(join(root, 'nested', 'signing.key'));
    symlinkSync(root, join(root, 'nested', 'loop'));
    expect(() => inspectStaticFolder(root)).toThrow('symbolic link');
    expect(() => inspectStaticFolder(join(root, 'absent'))).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
