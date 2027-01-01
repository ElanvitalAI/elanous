import assert from 'node:assert/strict';
import { createWebtermSpawn, resolveWebtermCwd } from '../../../nexus/webterm/pty.js';
import type { ShellAdapterDeps } from '../../../platform/default-shell.js';
import type { PtyHandle, StartOpts } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';

const psArgs = ['-NoLogo', '-NoExit', '-Command', '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)'];

function openTab(machine: ShellAdapterDeps, files: string[], cwd?: string) {
  const starts: StartOpts[] = [];
  const writes: string[] = [];
  const resizes: number[][] = [];
  const spawn = createWebtermSpawn({}, {
    shellDeps: { ...machine, existsSync: path => files.includes(path) },
    startPty(opts) {
      starts.push(opts);
      return {
        id: 'webterm_test',
        write(input: string) { writes.push(Buffer.from(input).toString('hex')); },
        resize(cols: number, rows: number) { resizes.push([cols, rows]); },
        kill() {},
      } as PtyHandle;
    },
    onPtyEvent: () => () => {},
  });
  const backend = spawn({ id: 'test', cwd });
  assert.equal(starts.length, 1);
  const { cmd, args, workdir, env } = starts[0]!;
  return { backend, argv: [cmd, ...args ?? []], workdir, env, writes, resizes };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-WEBTERM-PWSH',
    title: 'Git-free Windows webterm opens pwsh in the project and forwards terminal input',
    async run(ctx) {
      const location = resolveWebtermCwd({
        sessionId: 'chat', toolCwd: 'C:\\tools', instance: { kind: 'test', root: ctx.universeRoot }, processCwd: 'C:\\other',
      }, id => id === 'chat' ? { cwd: 'C:\\작업 폴더\\project' } : null);
      assert.equal(location.source, 'project');
      const tab = openTab({ platform: 'win32', env: { PATH: 'C:\\PS7' } }, ['C:\\PS7\\pwsh.exe'], location.cwd);
      assert.deepEqual(tab.argv, ['C:\\PS7\\pwsh.exe', ...psArgs]);
      assert.equal(tab.workdir, 'C:\\작업 폴더\\project');
      assert.deepEqual(tab.env, { TERM: 'xterm-256color', COLORTERM: 'truecolor' });
      tab.backend.resize?.(36, 120);
      tab.backend.write('한글');
      tab.backend.write('\x03');
      assert.deepEqual(tab.resizes, [[120, 36]]);
      assert.deepEqual(tab.writes, ['ed959ceab880', '03']);
      const { argv, workdir, env, writes, resizes } = tab;
      ctx.recorder.event('webterm.pwsh', { argv, workdir, env, writes, resizes });
      return { ok: true };
    },
  },
  {
    id: 'WIN-WEBTERM-PWSH-EDGES',
    title: 'Windows fallback and explicit Git Bash selection, macOS and Linux login shells',
    async run(ctx) {
      const windows = { platform: 'win32', env: { PATH: 'C:\\Tools' } } as const;
      const fallback = openTab(windows, ['C:\\Tools\\powershell.exe']);
      assert.deepEqual(fallback.argv.slice(0, -1), ['C:\\Tools\\powershell.exe', ...psArgs.slice(0, -1)]);
      assert.ok(fallback.argv.at(-1)!.startsWith(`${psArgs.at(-1)}; if (-not $env:PSExecutionPolicyPreference`), fallback.argv.at(-1));
      const git = openTab({ ...windows, shellPath: 'C:\\Git\\bin\\bash.exe' },
        ['C:\\Tools\\pwsh.exe', 'C:\\Git\\bin\\bash.exe']);
      assert.deepEqual(git.argv, ['C:\\Git\\bin\\bash.exe', '-i']);
      const mac = openTab({ platform: 'darwin', env: { SHELL: '/bin/zsh' } }, ['/bin/zsh']);
      assert.deepEqual(mac.argv, ['/bin/zsh', '-l', '-i']);
      const linux = openTab({ platform: 'linux', env: { PATH: '/usr/bin' } }, ['/usr/bin/bash', '/bin/bash']);
      assert.deepEqual(linux.argv, ['/bin/bash', '-l', '-i']);
      ctx.recorder.event('webterm.shells', { argv: [fallback.argv, git.argv, mac.argv, linux.argv] });
      return { ok: true };
    },
  },
];
