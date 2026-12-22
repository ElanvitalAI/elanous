import assert from 'node:assert/strict';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkNodeLts, nodeInstallCommand, runNodeInstall } from '../../../cli/doctor-node-lts.js';
import { requestEls } from '../../../els/client.js';
import { elsSocketPath } from '../../../els/protocol.js';
import { startElsServer } from '../../../els/server.js';
import type { ShellAdapterDeps } from '../../../platform/default-shell.js';
import { shortSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

const ltsIndex = [
  { version: 'v25.0.0', lts: false },
  { version: 'v24.11.0', lts: 'Krypton' },
];

function recordSpawn(calls: string[][]) {
  return ((file: string, args: string[]) => {
    calls.push([file, ...args]);
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('close', 0));
    return child;
  }) as unknown as typeof spawn;
}

async function observeElsSpawn(universeRoot: string, shellDeps: ShellAdapterDeps) {
  const priorTmp = process.env.TMPDIR;
  if (process.platform === 'darwin') {
    if (priorTmp?.includes('/simkit/')) process.env.TMPDIR = priorTmp.slice(0, priorTmp.indexOf('/simkit/'));
    else if (!universeRoot && tmpdir().length > 40) process.env.TMPDIR = '/tmp';
  }
  const sockDir = shortSocketDir(universeRoot || tmpdir(), 'e2');
  if (priorTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = priorTmp;
  const stateRoot = join(sockDir.dir, 'e');
  rmSync(stateRoot, { recursive: true, force: true });
  mkdirSync(stateRoot, { recursive: true });
  const spawned: Array<{ title: string; command: string[] }> = [];
  let seq = 0;
  const prevOwner = process.env.ELANOUS_ELS_OWNER_TOKEN;
  const prevPane = process.env.ELANOUS_ELS_PANE_TOKEN;
  delete process.env.ELANOUS_ELS_PANE_TOKEN;
  const server = await startElsServer({
    stateRoot,
    stall: false,
    mailWake: false,
    shellDeps,
    spawn: (command, _cwd, title) => {
      spawned.push({ title, command: [...command] });
      return {
        id: `pty-${++seq}`,
        isAlive: () => true,
        write() {},
        renderScreen: async () => '',
        onExit() {},
        kill() {},
      };
    },
  });
  try {
    if ('exitCode' in server) throw new Error(server.message);
    const socketPath = elsSocketPath(stateRoot);
    const base = server.core.newPane({ ws: 'work', cwd: stateRoot, command: ['echo', 'tab'], title: 'chat' });
    assert.equal(base.exitCode, 0, `base: ${base.message}`);
    const { pane } = JSON.parse(base.message) as { pane: string };
    const side = await requestEls(socketPath, { op: 'side-shell', action: 'ensure', pane });
    assert.equal(side.exitCode, 0, `side: ${side.message}`);
    const popup = await requestEls(socketPath, { op: 'overlay', action: 'open', kind: 'term', props: {} });
    assert.equal(popup.exitCode, 0, `popup: ${popup.message}`);
    return spawned;
  } finally {
    if (!('exitCode' in server)) await server.close();
    if (prevPane !== undefined) process.env.ELANOUS_ELS_PANE_TOKEN = prevPane;
    if (prevOwner === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
    else process.env.ELANOUS_ELS_OWNER_TOKEN = prevOwner;
    rmSync(sockDir.dir, { recursive: true, force: true });
    sockDir.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-EDGES-1215-CLI',
    title: 'Doctor Node LTS emits literal install argv and els side-shell/popup spawn userShell on win32 with unchanged POSIX literals',
    async run(ctx) {
      // 1) Doctor Node LTS real install command argv on win32, darwin, and linux.
      const winCheck = await checkNodeLts({
        platform: 'win32',
        fetchIndex: async () => ltsIndex,
        nodeVersion: () => null,
        distro: () => 'unknown',
        hasBrew: () => false,
      });
      assert.equal(winCheck.install, 'winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements');
      assert.equal(
        nodeInstallCommand(24, 'win32', 'unknown', false, 'v24.11.0', true),
        'winget upgrade --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements',
      );

      const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
      const winCalls: string[][] = [];
      assert.equal(await runNodeInstall(winCheck.install!, {
        platform: 'win32',
        env: { ...process.env, NODE_ENV: 'test', ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Program Files\\Git\\bin' },
        existsSync: file => file === gitBash,
        gitExecPath: () => undefined,
        spawn: recordSpawn(winCalls),
      }), 0);
      assert.deepEqual(winCalls, [
        [gitBash, '-c', 'winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements'],
      ]);

      const bundledSh = 'C:\\App\\resources\\mingit\\usr\\bin\\sh.exe';
      const winBundledCalls: string[][] = [];
      const blocked = await runNodeInstall(winCheck.install!, {
        platform: 'win32',
        env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Windows', ELANOUS_BUNDLED_GIT_DIR: 'C:\\App\\resources\\mingit' },
        existsSync: file => file === bundledSh,
        gitExecPath: () => undefined,
        spawn: recordSpawn(winBundledCalls),
      });
      assert.ok(blocked && typeof blocked === 'object' && blocked.reason === 'needs-sh');
      assert.deepEqual(winBundledCalls, []);

      const darwinCheck = await checkNodeLts({
        platform: 'darwin',
        fetchIndex: async () => ltsIndex,
        nodeVersion: () => null,
        distro: () => 'darwin',
        hasBrew: () => true,
      });
      const darwinCalls: string[][] = [];
      assert.equal(await runNodeInstall(darwinCheck.install!, {
        platform: 'darwin',
        env: { ...process.env, NODE_ENV: 'test', PATH: '/bin' },
        existsSync: file => ['/bin/sh', '/bin/bash'].includes(file),
        spawn: recordSpawn(darwinCalls),
      }), 0);
      assert.deepEqual(darwinCalls, [['bash', '-c', 'brew install node']]);

      const linuxCheck = await checkNodeLts({
        platform: 'linux',
        fetchIndex: async () => ltsIndex,
        nodeVersion: () => 'v20.1.0',
        distro: () => 'debian',
        hasBrew: () => false,
      });
      const linuxCalls: string[][] = [];
      assert.equal(await runNodeInstall(linuxCheck.install!, {
        platform: 'linux',
        env: { ...process.env, NODE_ENV: 'test', PATH: '/bin' },
        existsSync: file => ['/bin/sh', '/bin/bash'].includes(file),
        spawn: recordSpawn(linuxCalls),
      }), 0);
      assert.deepEqual(linuxCalls, [
        ['bash', '-c', 'curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs'],
      ]);

      // 2) els side-shell and popup paths observed directly at the startElsServer spawn boundary.
      const winSpawned = await observeElsSpawn(ctx.universeRoot, {
        platform: 'win32',
        env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Tools' },
        existsSync: file => file === 'C:\\Tools\\pwsh.exe',
      });
      assert.deepEqual(winSpawned, [
        { title: 'chat', command: ['echo', 'tab'] },
        { title: 'side-shell', command: ['C:\\Tools\\pwsh.exe', '-NoLogo'] },
        { title: 'popup', command: ['C:\\Tools\\pwsh.exe', '-NoLogo'] },
      ]);

      const darwinEnvSpawned = await observeElsSpawn(ctx.universeRoot, {
        platform: 'darwin',
        env: { ...process.env, NODE_ENV: 'test', PATH: '/bin', SHELL: '/bin/zsh' },
        existsSync: () => true,
      });
      assert.deepEqual(darwinEnvSpawned, [
        { title: 'chat', command: ['echo', 'tab'] },
        { title: 'side-shell', command: ['/bin/zsh'] },
        { title: 'popup', command: ['/bin/zsh'] },
      ]);

      const darwinUnsetSpawned = await observeElsSpawn(ctx.universeRoot, {
        platform: 'darwin',
        env: { ...process.env, NODE_ENV: 'test', PATH: '/bin', SHELL: undefined },
        existsSync: () => true,
      });
      assert.deepEqual(darwinUnsetSpawned, [
        { title: 'chat', command: ['echo', 'tab'] },
        { title: 'side-shell', command: ['/bin/zsh'] },
        { title: 'popup', command: ['/bin/sh'] },
      ]);

      const linuxUnsetSpawned = await observeElsSpawn(ctx.universeRoot, {
        platform: 'linux',
        env: { ...process.env, NODE_ENV: 'test', PATH: '/bin', SHELL: undefined },
        existsSync: () => true,
      });
      assert.deepEqual(linuxUnsetSpawned, [
        { title: 'chat', command: ['echo', 'tab'] },
        { title: 'side-shell', command: ['/bin/sh'] },
        { title: 'popup', command: ['/bin/sh'] },
      ]);

      ctx.recorder.event('win-native-edges.cli', {
        doctorPlatforms: ['win32', 'darwin', 'linux'],
        elsWinSide: ['C:\\Tools\\pwsh.exe', '-NoLogo'],
        elsPosixPopupFallback: ['/bin/sh'],
      });
      return { ok: true };
    },
  },
];
