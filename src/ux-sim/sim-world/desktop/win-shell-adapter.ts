import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import policy from '../../../../graphs/policies/shell-profiles.yaml';
import { quoteFor, scriptShell, shellArgsFor, userShell } from '../../../platform/default-shell.js';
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
      const portableDeps = {
        ...windows([systemBash, aliasBash, portableBash]),
        env: { PATH: 'C:\\Windows\\System32;C:\\Users\\test\\AppData\\Local\\Microsoft\\WindowsApps;"D:\\PortableGit\\bin"' },
      };
      const portable = scriptShell(portableDeps);
      assert.deepEqual(portable, { found: true, path: portableBash, args: ['-c'] });
      assert.deepEqual(scriptShell({ ...portableDeps, existsSync: (path) => [systemBash, aliasBash].includes(path) }),
        { found: false, reason: 'needs-sh' });
      ctx.recorder.event('shell.adapter.selection', { modern: modern.kind, legacy: legacy.kind, withoutGit, withGit, portable });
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
