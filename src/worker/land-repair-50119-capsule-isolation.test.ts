import { expect, test } from 'bun:test';
import { selectSealedLowerCowBackend } from './capsule-isolation.js';

test('an unprivileged sealed-lower edit selects fuse-overlayfs before privileged overlayfs', () => {
  expect(selectSealedLowerCowBackend({
    platform: 'linux',
    uid: 1000,
    available: ['overlay', 'fuse-overlayfs', 'reflink', 'copy'],
  })).toBe('fuse-overlayfs');
});

test('a sealed-lower edit does not select unusable overlayfs for an unprivileged process', () => {
  expect(selectSealedLowerCowBackend({
    platform: 'linux',
    uid: 1000,
    available: ['overlay', 'copy'],
  })).toBe('copy');
  expect(selectSealedLowerCowBackend({
    platform: 'linux',
    uid: 1000,
    available: ['overlay'],
  })).toBeNull();
});

test('a privileged Linux capsule keeps overlayfs first and unsupported hosts refuse', () => {
  expect(selectSealedLowerCowBackend({
    platform: 'linux',
    uid: 0,
    available: ['overlay', 'fuse-overlayfs', 'reflink', 'copy'],
  })).toBe('overlay');
  expect(selectSealedLowerCowBackend({ platform: 'sunos', available: [] })).toBeNull();
  expect(selectSealedLowerCowBackend({ platform: 'darwin', available: ['clonefile', 'copy'] })).toBe('clonefile');
  expect(selectSealedLowerCowBackend({ platform: 'win32', available: ['copy'] })).toBe('copy');
});
