import { expect, test } from 'bun:test';
import { win32 } from 'node:path';
import { loadShellProfilesPolicy } from '../platform/default-shell.js';
import { EventEmitter } from 'node:events';
import type { spawn } from 'node:child_process';
import { checkNodeLts, nodeInstallCommand, runNodeInstall } from './doctor-node-lts.js';

const ltsIndex = [
  { version: 'v25.0.0', lts: false },
  { version: 'v24.11.0', lts: 'Krypton' },
];

function fakeSpawn(calls: string[][]) {
  return ((file: string, args: string[]) => {
    calls.push([file, ...args]);
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('close', 0));
    return child;
  }) as unknown as typeof spawn;
}

test('doctor checkNodeLts + runNodeInstall produces literal install argv on win32 (Git Bash only, needs-sh)', async () => {
  const check = await checkNodeLts({
    platform: 'win32',
    fetchIndex: async () => ltsIndex,
    nodeVersion: () => null,
    distro: () => 'unknown',
    hasBrew: () => false,
  });
  expect(check.outdated).toBe(true);
  expect(check.install).toBe('winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements');
  expect(nodeInstallCommand(24, 'win32', 'unknown', false, 'v24.11.0', true)).toBe(
    'winget upgrade --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements',
  );

  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const calls: string[][] = [];
  expect(await runNodeInstall(check.install!, {
    platform: 'win32',
    env: { ...process.env, NODE_ENV: 'test', ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Program Files\\Git\\bin' },
    existsSync: file => file === gitBash,
    gitExecPath: () => undefined,
    spawn: fakeSpawn(calls),
  })).toBe(0);
  expect(calls).toEqual([
    [gitBash, '-c', 'winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements'],
  ]);

  const bundledSh = 'C:\\App\\resources\\mingit\\usr\\bin\\sh.exe';
  const bundledCalls: string[][] = [];
  expect(await runNodeInstall(check.install!, {
    platform: 'win32',
    env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Windows', ELANOUS_BUNDLED_GIT_DIR: 'C:\\App\\resources\\mingit' },
    existsSync: file => file === bundledSh,
    gitExecPath: () => undefined,
    spawn: fakeSpawn(bundledCalls),
  })).toMatchObject({ reason: 'needs-sh' });
  expect(bundledCalls).toEqual([]);

  const missingCalls: string[][] = [];
  expect(await runNodeInstall(check.install!, {
    platform: 'win32',
    env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Windows', ELANOUS_LANG: 'en' },
    existsSync: () => false,
    gitExecPath: () => undefined,
    spawn: fakeSpawn(missingCalls),
  })).toEqual({
    exit: 127,
    reason: 'needs-sh',
    error: 'needs-sh: Git Bash from Git for Windows is required.',
  });
  expect(missingCalls).toEqual([]);
});

test('doctor checkNodeLts + runNodeInstall produces literal install argv on darwin and linux', async () => {
  const darwinCheck = await checkNodeLts({
    platform: 'darwin',
    fetchIndex: async () => ltsIndex,
    nodeVersion: () => null,
    distro: () => 'darwin',
    hasBrew: () => true,
  });
  expect(darwinCheck.install).toBe('brew install node');
  const darwinCalls: string[][] = [];
  expect(await runNodeInstall(darwinCheck.install!, {
    platform: 'darwin',
    env: { ...process.env, NODE_ENV: 'test', PATH: '/bin' },
    existsSync: file => ['/bin/sh', '/bin/bash'].includes(file),
    spawn: fakeSpawn(darwinCalls),
  })).toBe(0);
  expect(darwinCalls).toEqual([['bash', '-c', 'brew install node']]);

  const linuxCheck = await checkNodeLts({
    platform: 'linux',
    fetchIndex: async () => ltsIndex,
    nodeVersion: () => 'v20.1.0',
    distro: () => 'debian',
    hasBrew: () => false,
  });
  expect(linuxCheck.install).toBe('curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs');
  const linuxCalls: string[][] = [];
  expect(await runNodeInstall(linuxCheck.install!, {
    platform: 'linux',
    env: { ...process.env, NODE_ENV: 'test', PATH: '/bin' },
    existsSync: file => ['/bin/sh', '/bin/bash'].includes(file),
    spawn: fakeSpawn(linuxCalls),
  })).toBe(0);
  expect(linuxCalls).toEqual([
    ['bash', '-c', 'curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs'],
  ]);
});

test('doctor rejects an unrelated PATH bash even when explicitly named', async () => {
  const calls: string[][] = [];
  const other = win32.join(win32.sep, loadShellProfilesPolicy().gitBash.executable);
  const result = await runNodeInstall('install', {
    platform: 'win32', env: { PATH: win32.dirname(other), ELANOUS_GIT_BASH_PATH: other },
    gitExecPath: () => undefined, existsSync: path => path === other, spawn: fakeSpawn(calls),
  });
  expect(calls).toEqual([]);
  expect(result).toMatchObject({ reason: 'needs-sh' });
});
