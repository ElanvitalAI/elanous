import { expect, test } from 'bun:test';
import { isAbsoluteSshPath, missingSshMessage, resolveSshExecutable, sshNullDevice } from './ssh-command.js';

test('POSIX retains bare ssh/scp, /dev/null, and /-rooted absolute paths', () => {
  expect(resolveSshExecutable('ssh', { platform: 'linux' })).toBe('ssh');
  expect(resolveSshExecutable('scp', { platform: 'darwin' })).toBe('scp');
  expect(sshNullDevice('linux')).toBe('/dev/null');
  expect(isAbsoluteSshPath('/etc/ssh/known_hosts', 'linux')).toBe(true);
  expect(isAbsoluteSshPath('C:\\Users\\alice\\.ssh\\known_hosts', 'linux')).toBe(false);
});

const GIT_BIN = 'C:\\Program Files\\Git\\usr\\bin';
const SYSTEM_SSH = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
const SYSTEM_SCP = 'C:\\Windows\\System32\\OpenSSH\\scp.exe';
const GIT_SSH = `${GIT_BIN}\\ssh.exe`;
const GIT_SCP = `${GIT_BIN}\\scp.exe`;

test('a) Windows prefers System32\\OpenSSH over leading Git usr\\bin on PATH', () => {
  expect(resolveSshExecutable('ssh', {
    platform: 'win32',
    env: { PATH: `${GIT_BIN};C:\\Windows\\System32`, SystemRoot: 'C:\\Windows' },
    existsSync: (p) => p === GIT_SSH || p === SYSTEM_SSH,
  })).toBe(SYSTEM_SSH);
});

test('b) Windows falls back to drive-rooted PATH entry when System32\\OpenSSH is absent', () => {
  expect(resolveSshExecutable('ssh', {
    platform: 'win32',
    env: { Path: `.;bin;"${GIT_BIN}"`, SystemRoot: 'C:\\Windows' },
    existsSync: (p) => p === GIT_SSH,
  })).toBe(GIT_SSH);
});

test('c) Windows ignores drive-less \\tools, UNC \\\\srv\\share, and relative PATH entries', () => {
  expect(resolveSshExecutable('ssh', {
    platform: 'win32',
    env: { PATH: '\\tools;\\\\srv\\share;relative\\bin', SystemRoot: 'C:\\Windows' },
    existsSync: (p) => p === '\\tools\\ssh.exe' || p === '\\\\srv\\share\\ssh.exe' || p === 'relative\\bin\\ssh.exe',
  })).toBeNull();
});

test('d) Windows skips System32 when SystemRoot lacks a drive letter (\\Windows)', () => {
  expect(resolveSshExecutable('ssh', {
    platform: 'win32',
    env: { PATH: '', SystemRoot: '\\Windows' },
    existsSync: (p) => p === '\\Windows\\System32\\OpenSSH\\ssh.exe',
  })).toBeNull();
});

test('e) Windows resolves scp.exe with the same System32-first then drive-rooted PATH order', () => {
  expect(resolveSshExecutable('scp', {
    platform: 'win32',
    env: { PATH: `${GIT_BIN};C:\\Windows\\System32`, SystemRoot: 'C:\\Windows' },
    existsSync: (p) => p === GIT_SCP || p === SYSTEM_SCP,
  })).toBe(SYSTEM_SCP);
  expect(resolveSshExecutable('scp', {
    platform: 'win32',
    env: { PATH: `${GIT_BIN};\\tools;\\\\srv\\share`, SystemRoot: 'C:\\Windows' },
    existsSync: (p) => p === GIT_SCP || p === '\\tools\\scp.exe' || p === '\\\\srv\\share\\scp.exe',
  })).toBe(GIT_SCP);
});

test('f) Windows resolves lowercase systemroot and windir env keys case-insensitively', () => {
  expect(resolveSshExecutable('ssh', {
    platform: 'win32',
    env: { PATH: GIT_BIN, systemroot: 'C:\\Windows' },
    existsSync: (p) => p === GIT_SSH || p === SYSTEM_SSH,
  })).toBe(SYSTEM_SSH);
  expect(resolveSshExecutable('ssh', {
    platform: 'win32',
    env: { PATH: GIT_BIN, windir: 'C:\\Windows' },
    existsSync: (p) => p === GIT_SSH || p === SYSTEM_SSH,
  })).toBe(SYSTEM_SSH);
});

test('Windows returns null with install guidance when ssh.exe is absent, and uses NUL + drive paths', () => {
  expect(resolveSshExecutable('ssh', {
    platform: 'win32',
    env: { PATH: '.;bin', SystemRoot: 'C:\\Windows' },
    existsSync: () => false,
  })).toBeNull();
  expect(missingSshMessage('ssh')).toContain('OpenSSH.Client');
  expect(missingSshMessage('ssh')).toContain('eln doctor');
  expect(sshNullDevice('win32')).toBe('NUL');
  expect(isAbsoluteSshPath('C:\\Users\\alice\\.ssh\\known_hosts', 'win32')).toBe(true);
  expect(isAbsoluteSshPath('known_hosts', 'win32')).toBe(false);
  expect(isAbsoluteSshPath('/etc/ssh/known_hosts', 'win32')).toBe(false);
});

test.each(['', ' '])('Windows falls back to WINDIR for SystemRoot=%j', (SystemRoot) => {
  expect(resolveSshExecutable('ssh', {
    platform: 'win32', env: { SystemRoot, WINDIR: 'C:\\Windows', PATH: GIT_BIN },
    existsSync: (p) => p === SYSTEM_SSH || p === GIT_SSH,
  })).toBe(SYSTEM_SSH);
});
