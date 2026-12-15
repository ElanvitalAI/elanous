import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ShellAdapterDeps } from '../platform/default-shell.js';
import { misplacedOptionHint, popupShellCommand, sideShellCommand, withNewDefaults } from './cli-args.js';
import { requestEls } from './client.js';
import { elsSocketPath } from './protocol.js';
import { startElsServer } from './server.js';
import { keyBytes, keysToBytes } from './keys.js';
import { herdrCreated, herdrPanes, herdrTabs, herdrWorkspaces } from './herdr-shape.js';

test('new defaults: no command → $SHELL, no cwd → here, no ws → the folder name; given values win', () => {
  expect(withNewDefaults({ command: [] }, { SHELL: '/bin/zsh' }, '/Users/me/proj')).toEqual({ ws: 'proj', cwd: '/Users/me/proj', command: ['/bin/zsh'] });
  expect(withNewDefaults({ command: [] }, {}, '/work').command).toEqual(['/bin/sh']);
  expect(withNewDefaults({ ws: 'HQ', cwd: '/x', title: 't', command: ['eln', '-c'] }, { SHELL: '/bin/zsh' }, '/work'))
    .toEqual({ ws: 'HQ', cwd: '/x', command: ['eln', '-c'], title: 't' });
});

test('an els option right after the command name is explained; later words, a given option and --raw are left alone', () => {
  expect(misplacedOptionHint({ command: ['sh', '--cwd', '/x'] })).toContain('must come before --');
  expect(misplacedOptionHint({ command: ['sh', '--ws=HQ'] })).toContain('--ws');
  expect(misplacedOptionHint({ cwd: '/y', command: ['bun', '--cwd', '/x'] })).toBeUndefined();   // --cwd was given before --
  expect(misplacedOptionHint({ raw: true, command: ['bun', '--cwd', '/x', 'run', 'dev'] })).toBeUndefined();
  expect(misplacedOptionHint({ command: ['bun', 'run', '--cwd', '/x', 'dev'] })).toBeUndefined();   // not right after the command
  expect(misplacedOptionHint({ command: ['sh', '-c', 'ls'] })).toBeUndefined();
  expect(misplacedOptionHint({ command: [] })).toBeUndefined();
});

test('send-keys: the allowlist is separate from the person path — harmless keys only, whole-validated', () => {
  // #90792 P0 ② — esc, ctrl+<key> (ctrl+c, the interrupt, among them) and alt+<key> are control keys a
  // script must not press; enter and the editing/navigation keys are all it gets.
  expect(keyBytes('Enter')).toBe('\r');
  expect(keyBytes('ctrl+c')).toBeUndefined();
  expect(keyBytes('ctrl+d')).toBeUndefined();
  expect(keyBytes('esc')).toBeUndefined();
  expect(keyBytes('escape')).toBeUndefined();
  expect(keyBytes('alt+x')).toBeUndefined();
  expect(keyBytes('up')).toBe('\x1b[A');
  expect(keyBytes('x')).toBe('x');
  expect(keyBytes('ctrl+1')).toBeUndefined();
  expect(keyBytes('pageup')).toBe('\x1b[5~');
  expect(keyBytes('shift+tab')).toBe('\x1b[Z');
  expect(keysToBytes(['enter', 'up'])).toEqual({ bytes: '\r\x1b[A' });
  expect(keysToBytes(['ctrl+c', 'enter'])).toEqual({ unknown: 'ctrl+c' });      // refused before enter: nothing is sent
  expect(keysToBytes(['esc', 'bogus', 'enter'])).toEqual({ unknown: 'esc' });  // esc is the first refused key now
});

test('herdr-shaped JSON: *_id fields under result, workspace filter, creation shape', () => {
  const listed = { workspaces: [{ id: 'w1', name: 'HQ', rootCwd: '/work', host: 'local' }], tabs: [{ id: 't1', workspaceId: 'w1', label: 'sh', focusPaneId: 'p1' }],
    panes: [{ address: 'mshq:w1/t1/p1', workspace: 'HQ', tab: 't1', pane: 'p1', title: 'sh', cwd: '/work', state: 'idle', host: 'mshq', reach: 'local' },
      { address: 'msb1:w9/t9/p9', workspace: '', tab: 't9', pane: 'p9', title: 'gate', cwd: '/g', state: 'working', host: 'msb1', reach: 'up' }] };
  const panes = (herdrPanes(listed) as { result: { panes: { pane_id: string; workspace_id: string }[] } }).result.panes;
  expect(panes.map((row) => [row.pane_id, row.workspace_id])).toEqual([['p1', 'w1'], ['p9', 'w9']]);
  expect((herdrPanes(listed, 'w1') as { result: { panes: unknown[] } }).result.panes).toHaveLength(1);
  expect(herdrWorkspaces(listed)).toEqual({ result: { workspaces: [{ workspace_id: 'w1', name: 'HQ', cwd: '/work', host: 'local' }] } });
  expect(herdrTabs(listed, 'w2')).toEqual({ result: { tabs: [] } });
  const created = herdrCreated({ address: 'w1/t1/p1', pane: 'p1', ptyId: 'x', cwd: '/work' }) as { result: { pane: { pane_id: string }; root_pane: { pane_id: string }; tab: { tab_id: string } } };
  expect([created.result.pane.pane_id, created.result.root_pane.pane_id, created.result.tab.tab_id]).toEqual(['p1', 'p1', 't1']);
});

test('POSIX shell argv stays unchanged across $SHELL set/unset for new, side-shell, and popup; win32 uses userShell', () => {
  const posixFiles = () => true;
  expect(withNewDefaults({ command: [] }, { PATH: '/bin', SHELL: '/bin/zsh' }, '/work', { platform: 'darwin', existsSync: posixFiles }).command).toEqual(['/bin/zsh']);
  expect(withNewDefaults({ command: [] }, { PATH: '/bin' }, '/work', { platform: 'darwin', existsSync: posixFiles }).command).toEqual(['/bin/sh']);
  expect(withNewDefaults({ command: [] }, { PATH: '/bin', SHELL: '/bin/zsh' }, '/work', { platform: 'linux', existsSync: posixFiles }).command).toEqual(['/bin/zsh']);
  expect(withNewDefaults({ command: [] }, { PATH: '/bin' }, '/work', { platform: 'linux', existsSync: posixFiles }).command).toEqual(['/bin/sh']);

  expect(sideShellCommand({ platform: 'darwin', env: { PATH: '/bin', SHELL: '/bin/bash' }, existsSync: posixFiles })).toEqual(['/bin/bash']);
  expect(sideShellCommand({ platform: 'darwin', env: { PATH: '/bin' }, existsSync: posixFiles })).toEqual(['/bin/zsh']);
  expect(sideShellCommand({ platform: 'linux', env: { PATH: '/bin', SHELL: '/bin/zsh' }, existsSync: posixFiles })).toEqual(['/bin/zsh']);
  expect(sideShellCommand({ platform: 'linux', env: { PATH: '/bin' }, existsSync: posixFiles })).toEqual(['/bin/sh']);

  expect(popupShellCommand({ platform: 'darwin', env: { PATH: '/bin', SHELL: '/bin/zsh' }, existsSync: posixFiles })).toEqual(['/bin/zsh']);
  expect(popupShellCommand({ platform: 'darwin', env: { PATH: '/bin' }, existsSync: posixFiles })).toEqual(['/bin/sh']);
  expect(popupShellCommand({ platform: 'linux', env: { PATH: '/bin', SHELL: '/bin/zsh' }, existsSync: posixFiles })).toEqual(['/bin/zsh']);
  expect(popupShellCommand({ platform: 'linux', env: { PATH: '/bin' }, existsSync: posixFiles })).toEqual(['/bin/sh']);

  const winDeps = { platform: 'win32' as const, env: { PATH: 'C:\\tools' }, existsSync: (path: string) => path === 'C:\\tools\\pwsh.exe' };
  expect(withNewDefaults({ command: [] }, { PATH: 'C:\\tools' }, 'C:\\work', winDeps).command).toEqual(['C:\\tools\\pwsh.exe', '-NoLogo']);
  expect(sideShellCommand(winDeps)).toEqual(['C:\\tools\\pwsh.exe', '-NoLogo']);
  expect(popupShellCommand(winDeps)).toEqual(['C:\\tools\\pwsh.exe', '-NoLogo']);
});

test('startElsServer side-shell and popup paths pass userShell on win32 and unchanged POSIX literals to spawn', async () => {
  const cases: Array<{
    shellDeps: ShellAdapterDeps;
    expectedSide: string[];
    expectedPopup: string[];
  }> = [
    {
      shellDeps: { platform: 'win32', env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\tools' }, existsSync: p => p === 'C:\\tools\\pwsh.exe' },
      expectedSide: ['C:\\tools\\pwsh.exe', '-NoLogo'],
      expectedPopup: ['C:\\tools\\pwsh.exe', '-NoLogo'],
    },
    {
      shellDeps: { platform: 'darwin', env: { ...process.env, NODE_ENV: 'test', PATH: '/bin', SHELL: '/bin/zsh' }, existsSync: () => true },
      expectedSide: ['/bin/zsh'],
      expectedPopup: ['/bin/zsh'],
    },
    {
      shellDeps: { platform: 'linux', env: { ...process.env, NODE_ENV: 'test', PATH: '/bin', SHELL: undefined }, existsSync: () => true },
      expectedSide: ['/bin/sh'],
      expectedPopup: ['/bin/sh'],
    },
  ];

  const socketSafeTmp = tmpdir().length > 40 ? '/tmp' : tmpdir();
  const prevOwner = process.env.ELANOUS_ELS_OWNER_TOKEN;
  const prevPane = process.env.ELANOUS_ELS_PANE_TOKEN;
  delete process.env.ELANOUS_ELS_PANE_TOKEN;
  try {
    for (const c of cases) {
      const stateRoot = mkdtempSync(join(socketSafeTmp, 'els-sh-'));
      const spawned: Array<{ title: string; command: string[] }> = [];
      let nextId = 0;
      const server = await startElsServer({
        stateRoot,
        shellDeps: c.shellDeps,
        spawn: (command, _cwd, title) => {
          spawned.push({ title, command: [...command] });
          return {
            id: `pty-${++nextId}`,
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
        expect(base.exitCode).toBe(0);
        const { pane } = JSON.parse(base.message) as { pane: string };

        const side = await requestEls(socketPath, { op: 'side-shell', action: 'ensure', pane });
        expect(side.exitCode).toBe(0);
        const popup = await requestEls(socketPath, { op: 'overlay', action: 'open', kind: 'term', props: {} });
        expect(popup.exitCode).toBe(0);

        expect(spawned).toEqual([
          { title: 'chat', command: ['echo', 'tab'] },
          { title: 'side-shell', command: c.expectedSide },
          { title: 'popup', command: c.expectedPopup },
        ]);
      } finally {
        if (!('exitCode' in server)) await server.close();
        rmSync(stateRoot, { recursive: true, force: true });
      }
    }
  } finally {
    if (prevPane !== undefined) process.env.ELANOUS_ELS_PANE_TOKEN = prevPane;
    if (prevOwner === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
    else process.env.ELANOUS_ELS_OWNER_TOKEN = prevOwner;
  }
});
