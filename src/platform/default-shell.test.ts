import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';

import policy from '../../graphs/policies/shell-profiles.yaml';
import { posixShellHint, requirePosixShell, requirePosixShellCommand, resolvePosixShell, quoteFor, scriptShell, shellArgsFor, userShell } from './default-shell.js';

describe('resolvePosixShell', () => {
  test('chooses Git for Windows instead of the System32 WSL launcher', () => {
    const path = 'C:\\Program Files\\Git\\bin\\bash.exe';
    const result = resolvePosixShell({
      platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' }, gitExecPath: () => undefined,
      existsSync: (candidate) => candidate === path || candidate === 'C:\\Windows\\System32\\bash.exe',
    });
    expect(result).toEqual({ found: true, path });
    expect(requirePosixShellCommand('/bin/sh', { platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' }, gitExecPath: () => undefined,
      existsSync: (candidate) => candidate === path || candidate === 'C:\\Windows\\System32\\bash.exe' })).toBe(path);
    expect(result.found && result.path).not.toContain('System32');
  });

  test('honors explicit Git Bash first but never accepts a System32 override', () => {
    const path = 'D:\\Git\\bin\\bash.exe';
    const deps = { platform: 'win32' as const, env: { ELANOUS_GIT_BASH_PATH: path, ProgramFiles: 'C:\\Program Files' },
      gitExecPath: () => { throw new Error('git lookup must not run for an explicit path'); }, existsSync: () => true };
    expect(resolvePosixShell(deps)).toEqual({ found: true, path });
    expect(resolvePosixShell({ ...deps, gitExecPath: () => undefined, env: { ...deps.env, ELANOUS_GIT_BASH_PATH: 'C:\\Windows\\System32\\bash.exe' } })).toEqual({ found: true, path: 'C:\\Program Files\\Git\\bin\\bash.exe' });
    const absent = resolvePosixShell({ ...deps, gitExecPath: () => undefined, env: { ELANOUS_GIT_BASH_PATH: 'C:\\Windows\\System32\\bash.exe' } });
    expect(absent.found).toBe(false);
    expect(resolvePosixShell({ ...deps, gitExecPath: () => undefined, env: { ELANOUS_GIT_BASH_PATH: 'C:\\Windows\\System32\\cmd.exe' } }).found).toBe(false);
    expect(resolvePosixShell({ ...deps, gitExecPath: () => undefined, env: { ELANOUS_GIT_BASH_PATH: 'C:\\Windows\\System32\\..\\System32\\bash.exe' } }).found).toBe(false);
    expect(resolvePosixShell({ ...deps, gitExecPath: () => undefined, env: { ELANOUS_GIT_BASH_PATH: 'D:\\Tools\\other.exe' } }).found).toBe(false);
  });

  test('uses git --exec-path then LOCALAPPDATA before failing', () => {
    const fromGit = 'C:\\Program Files\\Git\\bin\\bash.exe';
    const env = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
    expect(resolvePosixShell({ platform: 'win32', env, gitExecPath: () => 'C:\\Program Files\\Git\\mingw64\\libexec\\git-core', existsSync: (p) => p === fromGit })).toEqual({ found: true, path: fromGit });
    expect(resolvePosixShell({ platform: 'win32', env, gitExecPath: () => 'D:\\PortableGit\\usr\\libexec\\git-core', existsSync: (p) => p === 'D:\\PortableGit\\bin\\bash.exe' })).toEqual({ found: true, path: 'D:\\PortableGit\\bin\\bash.exe' });
    const local = 'C:\\Users\\me\\AppData\\Local\\Programs\\Git\\bin\\bash.exe';
    expect(resolvePosixShell({ platform: 'win32', env, gitExecPath: () => undefined, existsSync: (p) => p === local })).toEqual({ found: true, path: local });
    expect(resolvePosixShell({ platform: 'win32', env, gitExecPath: () => { throw new Error('git unavailable'); }, existsSync: (p) => p === local })).toEqual({ found: true, path: local });
    expect(resolvePosixShell({ platform: 'win32', env, gitExecPath: () => 'C:\\Windows\\System32', existsSync: (p) => p === local || p === 'C:\\Windows\\bin\\bash.exe' })).toEqual({ found: true, path: local });
  });

  test('returns an actionable failure instead of a guessed path', () => {
    const deps = { platform: 'win32' as const, env: {}, gitExecPath: () => undefined, existsSync: () => false };
    const result = resolvePosixShell(deps);
    expect(result.found).toBe(false);
    if (!result.found) expect(result.reason).toContain('ELANOUS_GIT_BASH_PATH');
    expect(() => requirePosixShell('/bin/sh', deps)).toThrow('set ELANOUS_GIT_BASH_PATH or install Git for Windows');
    expect(() => requirePosixShellCommand('bash', deps)).toThrow('set ELANOUS_GIT_BASH_PATH or install Git for Windows');
    try { requirePosixShell('/bin/sh', deps); } catch (error) {
      expect((error as Error).stack).toBe((error as Error).message);
    }
  });

  test('preserves the non-Windows environment shell and fallback', () => {
    expect(resolvePosixShell({ platform: 'darwin', env: { SHELL: '/bin/zsh' } })).toEqual({ found: true, path: '/bin/zsh' });
    expect(resolvePosixShell({ platform: 'linux', env: {} })).toEqual({ found: true, path: '/bin/sh' });
    expect(posixShellHint('/bin/bash', { SHELL: '/bin/zsh' })).toBe('/bin/zsh');
    expect(posixShellHint('/bin/bash', {})).toBe('/bin/bash');
    expect(requirePosixShellCommand('sh', { platform: 'darwin', env: {} })).toBe('sh');
    expect(requirePosixShellCommand('bash', { platform: 'linux', env: {} })).toBe('bash');
    expect(requirePosixShellCommand('/bin/sh', { platform: 'linux', env: {} })).toBe('/bin/sh');
    expect(requirePosixShell('/bin/bash', { platform: 'linux', env: {} })).toBe('/bin/bash');
  });
});

test('native Windows uses PowerShell for interaction and reports missing sh', () => {
  const path = 'C:\\Tools\\pwsh.exe';
  const deps = {
    platform: 'win32' as const, env: { PATH: 'C:\\Tools' },
    existsSync: (candidate: string) => candidate === path, gitExecPath: () => undefined,
  };
  expect(userShell(deps)).toEqual({ path, kind: 'pwsh', args: ['-NoLogo'] });
  expect(scriptShell(deps)).toEqual({ found: false, reason: 'needs-sh' });
});

test('preserves POSIX argument boundaries in a real sh process', () => {
  if (process.platform === 'win32') return;
  const shell = scriptShell({ env: {} });
  expect(shell.found).toBe(true);
  if (!shell.found) throw new Error(shell.reason);
  const arg = "공백 '작은따옴표' $HOME `echo nope`";
  const result = spawnSync(shell.path, shellArgsFor('sh', `printf '<%s>' ${quoteFor('sh', arg)}`), { encoding: 'utf8', env: {} });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("<공백 '작은따옴표' $HOME `echo nope`>");
});

test('PowerShell arguments preserve literal text and double single quotes', () => {
  const quoted = quoteFor('pwsh', "공백 '작은따옴표' $HOME `echo nope`");
  expect(quoted).toBe("'공백 ''작은따옴표'' $HOME `echo nope`'");
  expect(quoteFor('powershell', '')).toBe("''");
  expect(quoteFor('pwsh', 'it’s')).toBe("'it’’s'");
  expect(shellArgsFor('powershell', `Write-Output ${quoted}`)).toEqual([
    '-NoLogo', '-Command', "Write-Output '공백 ''작은따옴표'' $HOME `echo nope`'",
  ]);
});

test('does not use an unselected Git Bash or the System32 WSL launcher for interaction', () => {
  const git = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const wsl = 'C:\\Windows\\System32\\bash.exe';
  const deps = {
    platform: 'win32' as const,
    env: { PATH: '', ProgramFiles: 'C:\\Program Files' },
    existsSync: (path: string) => path === git || path === wsl,
    gitExecPath: () => undefined,
  };
  expect(() => userShell({ ...deps, shellPath: wsl })).toThrow('needs-user-shell');
  expect(scriptShell(deps)).toEqual({ found: true, path: git, args: ['-c'] });
});

test('honors an executable SHELL outside the known POSIX profiles', () => {
  expect(userShell({
    platform: 'linux',
    env: { SHELL: '/usr/bin/fish', PATH: '/bin' },
    existsSync: (path) => ['/usr/bin/fish', '/bin/bash'].includes(path),
  })).toEqual({ path: '/usr/bin/fish', kind: 'other', args: [] });
});

describe('Store AppExecLink discovery', () => {
  const alias = 'C:\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
  const fallback = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const deps = {
    platform: 'win32' as const,
    env: { NODE_ENV: 'test', SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Local' },
    statSync(path: string) {
      if (path === fallback) return { isFile: () => true };
      if (path === alias) throw Object.assign(new Error(), { code: 'EACCES' });
    },
    lstatSync: (path: string) => ({ isSymbolicLink: () => path === alias }),
  };

  test('selects Store pwsh even without WindowsApps on PATH', () => {
    expect(userShell(deps)).toMatchObject({ kind: 'pwsh', path: alias });
    expect(userShell({ ...deps, statSync: () => ({ isFile: () => false }) }).path).toBe(alias);
  });

  test('rejects missing, non-link and unreadable entries', () => {
    expect(userShell({ ...deps, lstatSync: () => ({ isSymbolicLink: () => false }) }).path).toBe(fallback);
    expect(userShell({ ...deps, lstatSync: () => { throw new Error(); } }).path).toBe(fallback);
    for (const code of ['ENOENT', 'ELOOP']) {
      expect(userShell({ ...deps, statSync(path) {
        if (path === alias) throw Object.assign(new Error(), { code });
        return deps.statSync(path);
      } }).path).toBe(fallback);
    }
  });
});

test('explicit shell wins only when executable and available', () => {
  const deps = {
    platform: 'linux' as const, env: { SHELL: '/bin/bash' },
    existsSync: (path: string) => ['/bin/bash', '/usr/bin/fish'].includes(path),
  };
  expect(userShell({ ...deps, shellPath: '/usr/bin/fish' })).toEqual({
    path: '/usr/bin/fish', kind: 'other', args: [],
  });
  for (const shellPath of ['', 'fish', '/missing/fish']) {
    expect(userShell({ ...deps, shellPath }).kind).toBe('bash');
  }
});

test('an empty policy read cannot reuse the default policy', () => {
  for (const readShellProfiles of [() => undefined, () => null]) {
    expect(() => userShell({ readShellProfiles })).toThrow('shell-profiles');
    expect(() => scriptShell({ readShellProfiles })).toThrow('shell-profiles');
  }
});

test('webterm selection and argv come from the same injected policy', () => {
  const changed = {
    ...policy,
    webterm: { ...policy.webterm, login_args: ['-l', '--login-from-policy'], powershell_utf8: ['-NoExit', '-Command', 'Write-Output policy-utf8'] },
    profiles: {
      ...policy.profiles,
      pwsh: { ...policy.profiles.pwsh, interactive: ['-NoLogo', '-CustomInteractive'] },
    },
  };
  const readShellProfiles = () => changed;
  expect(userShell({
    platform: 'win32', readShellProfiles, env: { PATH: 'C:\\Tools' },
    existsSync: (path) => path === 'C:\\Tools\\pwsh.exe', gitExecPath: () => undefined,
  }, 'webterm')).toEqual({
    path: 'C:\\Tools\\pwsh.exe', kind: 'pwsh',
    args: ['-NoLogo', '-CustomInteractive', '-NoExit', '-Command', 'Write-Output policy-utf8'],
  });
  expect(userShell({
    platform: 'linux', readShellProfiles, shellPath: '/bin/zsh',
    env: { SHELL: '/bin/bash', PATH: '/bin' },
    existsSync: (path) => path === '/bin/zsh',
  }, 'webterm')).toEqual({ path: '/bin/zsh', kind: 'zsh', args: ['-l', '--login-from-policy'] });
  // The cached default policy is unchanged for a lookup that injects nothing.
  expect(userShell({
    platform: 'linux', shellPath: '/bin/zsh', env: { PATH: '/bin' },
    existsSync: (path) => path === '/bin/zsh',
  }, 'webterm').args).toEqual(['-l', '-i']);
});
