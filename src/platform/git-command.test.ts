import { expect, test } from 'bun:test';
import { gitCommand } from './git-command.js';

test('POSIX retains the existing executable and unmodified arguments', () => {
  expect(gitCommand(['commit'], { platform: 'linux' })).toEqual({ command: 'git', args: ['commit'] });
});

test('a bundle outside PATH resolves through the host policy and keeps caller overrides last', () => {
  const command = gitCommand(['-c', 'core.autocrlf=input', 'add', 'a b'], {
    platform: 'win32', env: { ELANOUS_BUNDLED_GIT_DIR: 'D:\\App\\mingit' },
    existsSync: path => path === 'D:\\App\\mingit\\cmd\\git.exe',
  });
  expect(command).toEqual({
    command: 'D:\\App\\mingit\\cmd\\git.exe',
    args: ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=input', 'add', 'a b'],
  });
});

test('quoted Path works without a bundle, relative lookup never executes a project binary', () => {
  const host = { platform: 'win32' as const, existsSync: () => true };
  expect(gitCommand(['status'], { ...host, env: { Path: '.;"D:\\System Git"' } })?.command)
    .toBe('D:\\System Git\\git.exe');
  expect(gitCommand(['status'], { ...host, env: { Path: '.;bin', ELANOUS_BUNDLED_GIT_DIR: 'relative' } })).toBeNull();
});
