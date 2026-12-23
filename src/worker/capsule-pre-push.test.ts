import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundledGitPolicy } from '../platform/default-shell.js';
import { capsulePushSetup, installCapsulePush, runCapsulePushSetup } from './capsule-pre-push.js';

type Call = { file: string; args: string[]; opts: { input?: string; env?: Record<string, string> } };
const recorder = (calls: Call[]) => ((file: string, args: string[], opts: Call['opts']) => { calls.push({ file, args, opts }); return 'C:/hooks'; }) as unknown as typeof execFileSync;

test('on Windows the setup runs in the sh of the Git inside the app, over stdin, with that Git\'s tools first', () => {
  const calls: Call[] = [], git = bundledGitPolicy(), sh = `C:\\Elanous 앱\\mingit\\${git.sh_rel}`;
  const deps = { platform: 'win32' as const, env: { [git.root]: 'C:\\Elanous 앱\\mingit', Path: 'C:\\Windows' }, gitExecPath: () => undefined, existsSync: (path: string) => path === sh };
  expect(runCapsulePushSetup('echo hi', 'C:\\cell', deps, recorder(calls))).toBe('C:/hooks');
  expect(calls.map(c => [c.file, c.args, c.opts.input])).toEqual([[sh, ['-s'], 'echo hi']]);
  expect(calls[0]!.opts.env!.Path).toBe(`${sh.slice(0, sh.lastIndexOf('\\'))};C:\\Windows`);
});

test('a Windows without any Git shell refuses before a body starts and says what is missing', () => {
  const calls: Call[] = [];
  expect(() => runCapsulePushSetup('x', 'C:\\cell', { platform: 'win32', env: {}, gitExecPath: () => undefined, existsSync: () => false }, recorder(calls))).toThrow(/needs-sh/);
  expect(calls).toEqual([]);
});

test('the real installer puts the push check into a real repository of this host', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule push 한글-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-q');
    const dir = installCapsulePush(root)!;
    expect(['pre-push', 'check.ts', 'settings.json'].filter(name => !existsSync(join(dir, name)))).toEqual([]);
    expect(git('config', '--get', 'core.hooksPath')).toBe(dir);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform === 'win32')('without ln and chmod the setup copies the hooks on Windows and refuses elsewhere', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-tools-')), tools = join(root, 'tools'), repo = join(root, 'repo');
  try {
    mkdirSync(tools); mkdirSync(repo);
    // Seen in mingit 2.56.1.2 usr\\bin (12-23). It has neither ln nor chmod.
    for (const tool of ['git', 'sh', 'mkdir', 'basename', 'cat', 'cp', 'dirname', 'mv', 'rm', 'sed', 'test']) {
      const at = execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
      if (at.startsWith('/')) symlinkSync(at, join(tools, tool));
    }
    execFileSync('git', ['init', '-q', '--template='], { cwd: repo });
    const setup = (system: string) => {
      writeFileSync(join(tools, 'uname'), `#!/bin/sh\necho ${system}\n`); chmodSync(join(tools, 'uname'), 0o755);
      return spawnSync('/bin/sh', ['-s'], { cwd: repo, encoding: 'utf8', input: `${capsulePushSetup()}\nprintf %s "$dir"`, env: { PATH: tools, HOME: root } });
    };
    for (const system of ['Linux', 'Darwin']) expect(setup(system).status).toBe(1);
    // git skips a hook without its mode, so nothing may point git at the folder.
    expect(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: repo, encoding: 'utf8' }).stdout).toBe('');
    const old = join(repo, '.git/hooks/commit-msg');
    mkdirSync(join(repo, '.git/hooks'), { recursive: true });
    writeFileSync(old, '#!/bin/sh\nexit 0\n'); chmodSync(old, 0o755);
    const { status, stdout: dir } = setup('MINGW64_NT-10.0');
    expect(status).toBe(0);
    expect(readFileSync(join(dir, 'pre-push'), 'utf8')).toContain('check.ts');
    expect(readFileSync(join(dir, 'commit-msg'), 'utf8')).toBe('#!/bin/sh\nexit 0\n');
    expect(lstatSync(join(dir, 'commit-msg')).isSymbolicLink()).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
