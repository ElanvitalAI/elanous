import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setCodeRevisionRootForTesting } from './code-revision.js';
import { installedRevision } from './live-build-facts.js';
import { liveBuildFacts } from './live-build-facts.js';

test('installed revision follows current rather than the running version directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'build-current-'));
  try {
    const oldPackage = join(root, 'versions', 'old', 'node_modules', 'elanous');
    const newVersion = join(root, 'versions', 'new');
    mkdirSync(oldPackage, { recursive: true });
    mkdirSync(newVersion, { recursive: true });
    writeFileSync(join(root, 'versions', 'old', 'install.json'), JSON.stringify({ commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }));
    writeFileSync(join(newVersion, 'install.json'), JSON.stringify({ commit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }));
    symlinkSync(join('versions', 'old'), join(root, 'current'), 'dir');
    expect(installedRevision(oldPackage)).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    unlinkSync(join(root, 'current'));
    expect(installedRevision(oldPackage)).toBeNull();
    symlinkSync(join('versions', 'new'), join(root, 'current'), 'dir');
    expect(installedRevision(oldPackage)).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing or malformed current metadata is unknown, not the running revision', () => {
  const root = mkdtempSync(join(tmpdir(), 'build-current-unknown-'));
  try {
    const oldPackage = join(root, 'versions', 'old', 'node_modules', 'elanous');
    const nextVersion = join(root, 'versions', 'new');
    mkdirSync(oldPackage, { recursive: true });
    mkdirSync(nextVersion, { recursive: true });
    writeFileSync(join(root, 'versions', 'old', 'install.json'), JSON.stringify({ commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }));
    symlinkSync(join('versions', 'new'), join(root, 'current'), 'dir');
    expect(installedRevision(oldPackage)).toBeNull();
    writeFileSync(join(nextVersion, 'install.json'), '{broken');
    expect(installedRevision(oldPackage)).toBeNull();
    writeFileSync(join(nextVersion, 'install.json'), JSON.stringify({ commit: 'unknown' }));
    expect(installedRevision(oldPackage)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unavailable installed revision remains unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'build-facts-'));
  try {
    setCodeRevisionRootForTesting(root);
    expect(liveBuildFacts().deployedSha).toBeNull();
  } finally {
    setCodeRevisionRootForTesting(undefined);
    rmSync(root, { recursive: true, force: true });
  }
});
