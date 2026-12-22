import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountPoints, mountedUnder, parseBsdMount, parseMountinfo } from './capsule-mounts.js';
import { openWorkspaceStore } from './capsule-workspace-store.js';

test('parseMountinfo decodes the fifth field and handles empty input', () => {
  expect(parseMountinfo([
    '36 35 98:0 /mnt1 /mnt2 rw - ext3 /dev/root rw',
    '37 36 98:1 / /private/tmp\\040with\\040space rw - apfs /dev/disk rw',
    '38 36 98:1 / /tmp/tab\\011and\\134slash rw - ext4 /dev/sda1 rw',
    '',
  ].join('\n'))).toEqual(['/mnt2', '/private/tmp with space', '/tmp/tab\tand\\slash']);
  expect(parseMountinfo('')).toEqual([]);
});

test('parseBsdMount preserves spaces, on, and parentheses in mount points', () => {
  expect(parseBsdMount([
    '/dev/disk on / (apfs, local)',
    '/dev/disk on /System/Volumes/Data (apfs, local, journaled)',
    '/dev/disk on /Volumes/Backup on Mac (disk (image)) (apfs, local)',
    '',
  ].join('\n'))).toEqual(['/', '/System/Volumes/Data', '/Volumes/Backup on Mac (disk (image))']);
  expect(parseBsdMount('')).toEqual([]);
  expect(parseBsdMount('invalid line')).toEqual([]);
});

test('mountedUnder checks path boundaries and the root', () => {
  expect(mountedUnder('/a/b', ['/a/b'])).toBe(true);
  expect(mountedUnder('/a/b', ['/a/b/c'])).toBe(true);
  expect(mountedUnder('/a/b', ['/a/bc'])).toBe(false);
  expect(mountedUnder('/a/b/c', ['/a/b'])).toBe(false);
  expect(mountedUnder('/', ['/a'])).toBe(true);
  expect(mountedUnder('/a/b', [])).toBe(false);
});

test('mountPoints selects the platform and propagates listing errors', () => {
  expect(mountPoints({ platform: 'linux', readFile: path => {
    expect(path).toBe('/proc/self/mountinfo');
    return '1 1 8:1 / / rw - ext4 /dev/sda1 rw\n';
  } })).toEqual(['/']);
  expect(mountPoints({ platform: 'darwin', run: (command, args) => {
    expect(command).toBe('/sbin/mount');
    expect(args).toEqual([]);
    return '/dev/disk on /System/Volumes/Data (apfs, local)\n';
  } })).toEqual(['/System/Volumes/Data']);
  expect(() => mountPoints({ platform: 'sunos' })).toThrow('sunos');
  expect(() => mountPoints({ platform: 'linux', readFile: () => { throw Error('ENOENT'); } })).toThrow('ENOENT');
  expect(() => mountPoints({ platform: 'darwin', run: () => { throw Error('command failed'); } })).toThrow('command failed');
});

test('remove retains busy folders and folders with unreadable mount lists', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'capsule-mounts-'));
  const root = realpathSync(temporary);
  try {
    const pads = join(root, 'pads');
    mkdirSync(pads);
    const path = join(pads, 'workspace');
    mkdirSync(path);
    let listing = `/dev/disk on ${path}/nested (apfs, local)`;
    const store = openWorkspaceStore(join(root, 'state'), { platform: 'darwin', run: () => {
      if (listing === 'error') throw Error('mount unavailable');
      return listing;
    } });
    try {
      store.register(path, root, 'mission-pad');
      const row = store.port.rows()[0];
      expect(() => store.port.remove(row)).toThrow('Unrecorded or busy mount; retained');
      expect(existsSync(path)).toBe(true);
      expect(store.port.rows()).toHaveLength(1);
      listing = 'error';
      expect(() => store.port.remove(row)).toThrow('mount unavailable');
      expect(existsSync(path)).toBe(true);
      expect(store.port.rows()).toHaveLength(1);
      listing = '';
      store.port.remove({ ...row, upper: path } as typeof row);
      expect(existsSync(path)).toBe(false);
      expect(store.port.rows()).toHaveLength(0);
    } finally { store.close(); }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});
