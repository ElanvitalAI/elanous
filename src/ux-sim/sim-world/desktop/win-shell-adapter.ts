import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync as spawnShellSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import policy from '../../../../graphs/policies/shell-profiles.yaml';
import { quoteFor, requirePosixShell, resolvePosixShell, scriptShell, shellArgsFor, userShell } from '../../../platform/default-shell.js';
import type { SimWorldScenario } from '../types.js';

const pwsh = 'C:\\Tools\\pwsh.exe';
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const portableBash = 'D:\\PortableGit\\bin\\bash.exe';
const systemBash = 'C:\\Windows\\System32\\bash.exe';
const aliasBash = 'C:\\Users\\test\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe';
const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';

function windows(files: readonly string[]) {
  return {
    platform: 'win32' as const,
    env: { PATH: 'C:\\Tools', ProgramFiles: 'C:\\Program Files', SystemRoot: 'C:\\Windows' },
    existsSync: (path: string) => files.includes(path),
    gitExecPath: () => undefined,
  };
}

function checkPosixPathLookup() {
  if (process.platform === 'win32') return;
  const root = mkdtempSync(join(tmpdir(), 'win-shell-adapter-'));
  try {
    const blocked = join(root, 'blocked');
    const nonExecutable = join(root, 'non-executable');
    const executable = join(root, 'executable');
    symlinkSync(blocked, blocked); // stat of a candidate under this entry throws ELOOP.
    for (const dir of [nonExecutable, executable]) {
      mkdirSync(dir);
      writeFileSync(join(dir, 'bash'), '');
    }
    // The owner cannot execute 0o601, even though the 'other' execute bit is set.
    // Root can execute it, so use a mode with no execute bits under root.
    chmodSync(join(nonExecutable, 'bash'), process.getuid?.() === 0 ? 0o644 : 0o601);
    const bash = join(executable, 'bash');
    chmodSync(bash, 0o755);
    const shell = userShell({ platform: 'linux', env: { PATH: [blocked, nonExecutable, executable].join(delimiter) } });
    assert.deepEqual(shell, { path: bash, kind: 'bash', args: ['-i'] });
    return shell.kind;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-SHELL-ADAPTER',
    title: 'Native Windows selects PowerShell and reports missing sh; POSIX honors SHELL',
    async run(ctx) {
      const pwshOnly = windows([pwsh]);
      assert.deepEqual(userShell(pwshOnly), { path: pwsh, kind: 'pwsh', args: ['-NoLogo'] });
      const modern = userShell(windows([pwsh, powershell]));
      assert.deepEqual(modern, { path: pwsh, kind: 'pwsh', args: ['-NoLogo'] });
      const legacy = userShell(windows([powershell]));
      assert.deepEqual(legacy, { path: powershell, kind: 'powershell', args: ['-NoLogo'] });
      const withoutGit = scriptShell(pwshOnly);
      assert.deepEqual(withoutGit, { found: false, reason: 'needs-sh' });
      const both = windows([pwsh, powershell]);
      const priority = parse('interactive: [powershell, pwsh]');
      const reordered = userShell({
        ...both, readShellProfiles: () => ({ ...policy, windows: { ...policy.windows, ...priority } }),
      });
      assert.deepEqual(reordered, legacy);
      assert.deepEqual(userShell(both), modern);

      const failure = new Error('Cannot read shell-profiles.yaml');
      const unreadable = { ...both, readShellProfiles: () => { throw failure; } };
      assert.throws(() => userShell(unreadable), error => error === failure);
      assert.throws(() => scriptShell(unreadable), error => error === failure);
      const empty = { ...windows([]), shellPath: '', env: { SHELL: '', PATH: '' } };
      assert.throws(() => userShell(empty), { message: 'needs-user-shell' });
      assert.deepEqual(scriptShell(empty), withoutGit);
      assert.deepEqual(userShell({ ...both, shellPath: '' }), modern);

      const literal = "a 'b' $x";
      const psArgs = shellArgsFor('pwsh', 'Write-Output ' + quoteFor('pwsh', literal));
      const shArgs = shellArgsFor('sh', 'echo ' + quoteFor('sh', literal));
      assert.deepEqual(psArgs, ['-NoLogo', '-Command', "Write-Output 'a ''b'' $x'"]);
      assert.deepEqual(shArgs, ['-c', String.raw`echo 'a '\''b'\'' $x'`]);
      ctx.recorder.event('shell.adapter.policy', {
        priority, selected: reordered.kind, readError: failure.message, psArgs, shArgs,
      });
      // C1: with both candidates available, changing only YAML order changes the selected interpreter.
      const minGitRoot = 'D:\\MinGit';
      const minGitSh = 'D:\\MinGit\\usr\\bin\\sh.exe';
      const scripts = { ...windows([gitBash, minGitSh]), env: { ...windows([]).env, ELANOUS_BUNDLED_GIT_DIR: minGitRoot } };
      assert.deepEqual(scriptShell(scripts), { found: true, path: gitBash, args: ['-c'] });
      assert.deepEqual(scriptShell({ ...scripts, readShellProfiles: () => ({
        ...policy, windows: { ...policy.windows, ...parse('script: [mingit-sh, git-bash]') },
      }) }), { found: true, path: minGitSh, args: ['-c'] });

      // C2: the older consumers retain their selection, fallback and actionable failure.
      assert.deepEqual(resolvePosixShell(windows([gitBash])), { found: true, path: gitBash });
      assert.deepEqual(resolvePosixShell({ platform: 'linux', env: { SHELL: '/bin/zsh' } }), { found: true, path: '/bin/zsh' });
      assert.equal(requirePosixShell('/bin/bash', { platform: 'linux', env: {} }), '/bin/bash');
      assert.equal(requirePosixShell('/bin/sh', windows([gitBash])), gitBash);
      assert.throws(() => requirePosixShell('/bin/sh', pwshOnly), { message: 'Git Bash not found: set ELANOUS_GIT_BASH_PATH or install Git for Windows.' });

      // C2/E1: ask real installed shells to deliver exactly one literal argv element.
      const argument = "공백 '작은따옴표' $HOME `echo nope`";
      const measured: string[] = [];
      const unavailable: string[] = [];
      for (const kind of ['bash', 'sh', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell'] as const) {
        const prefix = kind === 'pwsh' || kind === 'powershell' ? '& ' : '';
        const command = `${prefix}${quoteFor(kind, process.execPath)} -e ${quoteFor(kind, 'process.stdout.write(JSON.stringify(process.argv.slice(1)))')} ${quoteFor(kind, argument)}`;
        const result = spawnShellSync(kind, shellArgsFor(kind, command), { encoding: 'utf8', timeout: 10_000 });
        if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') { unavailable.push(kind); continue; }
        assert.equal(result.status, 0, `${kind}: ${result.stderr}`);
        assert.deepEqual(JSON.parse(result.stdout), [argument], `${kind} argv`);
        measured.push(kind);
      }
      // E1 belongs to this scene as well as the separately runnable edge scene.
      const invalidPolicy = (override: object) => ({ ...pwshOnly,
        readShellProfiles: () => ({ ...policy, windows: { ...policy.windows, ...override } }) });
      assert.throws(() => userShell(invalidPolicy({ interactive: ['unknown'] })),
        { name: 'InvalidShellProfilesPolicy', message: 'windows.interactive' });
      assert.throws(() => scriptShell(invalidPolicy({ script: [] })),
        { name: 'InvalidShellProfilesPolicy', message: 'windows.script' });
      assert.deepEqual(userShell({ ...windows([pwsh, gitBash]), shellPath: gitBash }),
        { path: gitBash, kind: 'bash', args: ['-i'] });
      const withGit = scriptShell(windows([pwsh, gitBash]));
      assert.deepEqual(withGit, { found: true, path: gitBash, args: ['-c'] });
      for (const platform of ['darwin', 'linux'] as const) {
        const deps = {
          platform,
          env: { SHELL: '/bin/zsh', PATH: '/bin' },
          existsSync: (path: string) => ['/bin/zsh', '/bin/bash', '/bin/sh'].includes(path),
        };
        assert.deepEqual(userShell(deps), { path: '/bin/zsh', kind: 'zsh', args: ['-i'] });
        assert.deepEqual(scriptShell(deps), { found: true, path: '/bin/sh', args: ['-c'] });
      }
      // C1: the second Windows script candidate is MinGit; Git Bash wins when both exist.
      const mingit = 'D:\\MinGit\\usr\\bin\\sh.exe';
      const mingitDeps = { ...windows([mingit, gitBash]), env: { PATH: '', ProgramFiles: 'C:\\Program Files', ELANOUS_BUNDLED_GIT_DIR: 'D:\\MinGit' } };
      const preferredGit = scriptShell(mingitDeps);
      assert.deepEqual(preferredGit, { found: true, path: gitBash, args: ['-c'] },
        `C1 Windows expected Git Bash before MinGit, observed ${JSON.stringify(preferredGit)}`);
      const fallbackMinGit = scriptShell({ ...mingitDeps, existsSync: p => p === mingit });
      assert.deepEqual(fallbackMinGit, { found: true, path: mingit, args: ['-c'] },
        `C1 Windows expected MinGit fallback, observed ${JSON.stringify(fallbackMinGit)}`);
      // C1: remove each earlier POSIX candidate to measure both policy fallbacks.
      for (const platform of ['linux', 'darwin'] as const) {
        for (const [path, kind] of [['/bin/bash', 'bash'], ['/bin/sh', 'sh']] as const) {
          const deps = { platform, env: { PATH: '/bin' }, existsSync: (p: string) => p === path };
          const actual = userShell(deps);
          assert.deepEqual(actual, { path, kind, args: ['-i'] },
            `C1 ${platform} interactive expected ${kind} at ${path}, observed ${JSON.stringify(actual)}`);
          const script = scriptShell(deps);
          assert.deepEqual(script, { found: true, path, args: ['-c'] },
            `C1 ${platform} script expected ${path}, observed ${JSON.stringify(script)}`);
        }
      }
      // C2: preserve the old consumers' fallback, SHELL and Windows failure behavior.
      const posix = { platform: 'linux' as const, env: {} };
      const resolved = resolvePosixShell(posix);
      assert.deepEqual(resolved, { found: true, path: '/bin/sh' },
        `C2 resolvePosixShell expected /bin/sh, observed ${JSON.stringify(resolved)}`);
      const fallback = requirePosixShell('/bin/bash', posix);
      assert.equal(fallback, '/bin/bash', `C2 requirePosixShell expected /bin/bash, observed ${fallback}`);
      const selected = requirePosixShell('/bin/bash', { ...posix, env: { SHELL: '/bin/zsh' } });
      assert.equal(selected, '/bin/zsh', `C2 requirePosixShell expected /bin/zsh, observed ${selected}`);
      const missing = resolvePosixShell(pwshOnly);
      assert.deepEqual(missing, { found: false, reason: 'Git Bash not found: set ELANOUS_GIT_BASH_PATH or install Git for Windows.' },
        `C2 resolvePosixShell expected Git Bash failure, observed ${JSON.stringify(missing)}`);
      assert.throws(() => requirePosixShell('/bin/sh', pwshOnly),
        { message: 'Git Bash not found: set ELANOUS_GIT_BASH_PATH or install Git for Windows.' },
        'C2 requirePosixShell expected Git Bash failure, observed no matching error');
      const portableDeps = {
        ...windows([systemBash, aliasBash, portableBash]),
        env: { PATH: 'C:\\Windows\\System32;C:\\Users\\test\\AppData\\Local\\Microsoft\\WindowsApps;"D:\\PortableGit\\bin"' },
      };
      const portable = scriptShell(portableDeps);
      assert.deepEqual(portable, { found: true, path: portableBash, args: ['-c'] });
      assert.deepEqual(scriptShell({ ...portableDeps, existsSync: (path) => [systemBash, aliasBash].includes(path) }),
        { found: false, reason: 'needs-sh' });
      ctx.recorder.event('shell.adapter.selection', { modern: modern.kind, legacy: legacy.kind, withoutGit, withGit, portable, measured, unavailable });
      assert.deepEqual(
        userShell(
          {
            platform: 'linux',
            shellPath: '/bin/zsh',
            env: { SHELL: '/bin/bash', PATH: '/bin' },
            existsSync: (p) => ['/bin/zsh', '/bin/bash'].includes(p),
          },
          'webterm',
        ),
        { path: '/bin/zsh', kind: 'zsh', args: ['-l', '-i'] },
      );
      return { ok: true };
    },
  },
  {
    id: 'WIN-SHELL-ADAPTER-EDGES',
    title: 'Configured shell wins, literal arguments survive, malformed policy is rejected',
    async run(ctx) {
      const chosen = userShell({ ...windows([pwsh, powershell, gitBash]), shellPath: gitBash });
      assert.deepEqual(chosen, { path: gitBash, kind: 'bash', args: ['-i'] });

      const custom = 'D:\\Tools\\custom.exe';
      assert.deepEqual(userShell({ ...windows([pwsh, custom]), shellPath: custom }),
        { path: custom, kind: 'other', args: [] });
      for (const kind of ['pwsh', 'sh'] as const) {
        assert.equal(quoteFor(kind, ''), "''");
        assert.equal(shellArgsFor(kind, '').at(-1), '');
      }

      const arg = "공백 '작은따옴표' $HOME `echo nope`";
      for (const kind of ['pwsh', 'powershell'] as const) {
        assert.deepEqual(shellArgsFor(kind, `Write-Output ${quoteFor(kind, arg)}`),
          ['-NoLogo', '-Command', "Write-Output '공백 ''작은따옴표'' $HOME `echo nope`'"]);
      }
      for (const kind of ['bash', 'sh', 'zsh'] as const) {
        assert.deepEqual(shellArgsFor(kind, `printf '%s' ${quoteFor(kind, arg)}`),
          ['-c', "printf '%s' '공백 '\\''작은따옴표'\\'' $HOME `echo nope`'"]);
      }

      const invalid = (override: object) => ({
        ...windows([pwsh]), readShellProfiles: () => ({ ...policy, windows: { ...policy.windows, ...override } }),
      });
      assert.throws(() => userShell(invalid({ interactive: ['unknown'] })),
        { name: 'InvalidShellProfilesPolicy', message: 'windows.interactive' });
      assert.throws(() => scriptShell(invalid({ script: [] })),
        { name: 'InvalidShellProfilesPolicy', message: 'windows.script' });
      const fromEnv = userShell({
        platform: 'linux',
        env: { SHELL: '/usr/bin/fish', PATH: '/bin' },
        existsSync: (path) => ['/usr/bin/fish', '/bin/bash'].includes(path),
      });
      const pathLookup = checkPosixPathLookup();
      assert.deepEqual(fromEnv, { path: '/usr/bin/fish', kind: 'other', args: [] });
      ctx.recorder.event('shell.adapter.edges', { chosen: chosen.kind, fromEnv, pathLookup, policyError: 'InvalidShellProfilesPolicy' });
      return { ok: true };
    },
  },
];
