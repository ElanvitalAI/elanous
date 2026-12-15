import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { Script } from 'node:vm';
import { scriptShell, shellArgsFor, userShell } from '../../../platform/default-shell.js';
import type { SimWorldScenario } from '../types.js';

const local = 'C:\\Users\\<user>\\AppData\\Local';
const apps = local + '\\Microsoft\\WindowsApps';
const alias = apps + '\\pwsh.exe';
const ps = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const git = 'C:\\Program Files\\Git\\bin\\bash.exe';
const denied = 'C:\\tools\\pwsh.exe';
const system = 'C:\\WINDOWS\\System32';

function fixture(installed: boolean) {
  const files = new Set([ps, system + '\\bash.exe', system + '\\cmd.exe', 'C:\\bin\\codex.cmd']);
  const links = new Set([apps + '\\bash.exe']);
  if (installed) {
    files.add(git);
    links.add(alias);
  }
  return {
    platform: 'win32' as const,
    env: { ...process.env, NODE_ENV: 'test', SHELL: '', ELANOUS_GIT_BASH_PATH: '', ELANOUS_BUNDLED_GIT_DIR: '',
      PATH: [system, apps, 'C:\\bin'].join(';'), ProgramFiles: 'C:\\Program Files',
      LOCALAPPDATA: local, SystemRoot: 'C:\\WINDOWS', ComSpec: system + '\\cmd.exe' },
    gitExecPath: () => undefined,
    statSync(path: string) {
      if (path === denied || links.has(path)) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return files.has(path) ? { isFile: () => true } : undefined;
    },
    lstatSync: (path: string) => ({ isSymbolicLink: () => path === denied || links.has(path) }),
  };
}

// Exercise the checked-in probe driver with only its OS boundaries replaced.
// The recorded receipt is historical. No Windows process runs in SimKit.
const driver = readFileSync(new URL('../../../../scripts/win/pty-probe.ps1', import.meta.url), 'utf8')
  .split("const row = process.argv[2];")[1]?.split(/\r?\n'@/)[0];
assert.ok(driver);
const probe = new Script('(async () => {' + driver + '})()');

type Fault = 'legacy-lookup' | 'missing-c' | 'exit-7';
type Launch = { cmd: string; shell?: string; args?: string[] };

const expected: Record<string, Launch & { output: string }> = {
  'PS5.1': { cmd: ps, args: ['-NoProfile', '-NoLogo', '-NoExit', '-Command', "Write-Output ('PTY'+'READY')"],
    output: 'PTYREADY' },
  pwsh: { cmd: alias, args: ['-NoProfile', '-NoLogo', '-Command', 'bun.exe tty.ts; exit $LASTEXITCODE'],
    output: 'TTY100:한글' },
  cmd: { cmd: 'C:\\WINDOWS\\System32\\cmd.exe', args: ['/d', '/c', 'bun.exe tty.ts'], output: 'TTY100:한글' },
  'Git-Bash': { shell: git, cmd: 'echo hi && bun.exe tty.ts', output: 'hi\r\nTTY100:한글' },
  'codex.cmd': { cmd: 'C:\\bin\\codex.cmd', args: ['--version'], output: 'codex-cli 0.174.0' },
};

function startFixturePty(row: string, launch: Launch, fault?: Fault) {
  const want = expected[row];
  const { cmd, shell, args } = launch;
  const matches = cmd === want.cmd && shell === want.shell && (want.args === undefined
    ? args === undefined
    : Array.isArray(args) && args.length === want.args.length && want.args.every((arg, i) => args[i] === arg));
  let output = matches ? want.output : '';
  return {
    id: row, exitCode: !matches ? 1 : fault === 'exit-7' ? 7 : 0,
    snapshot: () => output,
    onExit(done: () => void) { done(); },
    write(input: string) {
      if (matches && row === 'PS5.1' && input === 'bun.exe tty.ts; Write-Output ("REG=" + (6*7)); exit $LASTEXITCODE\r') {
        output += '\r\nTTY100:한글\r\nREG=42';
      }
    },
  };
}

async function replay(deps: ReturnType<typeof fixture>, row: string, fault?: Fault) {
  const exit = new Error('probe exit');
  let verdict = '';
  let code: number | undefined;
  const existsSync = (path: string) => deps.lstatSync(path).isSymbolicLink() || !!deps.statSync(path);
  // PATH still sees the alias. Reproduce the old stat-only lookup at the file boundary.
  const lookup = fault === 'legacy-lookup'
    ? { ...deps, lstatSync: (path: string) => path === alias ? undefined : deps.lstatSync(path) }
    : deps;
  try {
    await probe.runInNewContext({
      row, join: win32.join, existsSync, writeFileSync() {},
      Bun: { which(name: string) {
        return deps.env.PATH.split(';').map(dir => win32.join(dir, name)).find(existsSync);
      } },
      process: { env: { SystemRoot: deps.env.SystemRoot, ComSpec: deps.env.ComSpec }, cwd: () => 'C:\\temp', exit(value: number) { code = value; throw exit; } },
      console: { log(line: string) { verdict = line; } },
      userShell: ({ shellPath }: { shellPath: string }) => {
        const selected = userShell({ ...lookup, shellPath });
        if (fault === 'legacy-lookup' && row === 'pwsh') {
          assert.equal(selected.kind, 'powershell');
          assert.equal(selected.path, ps);
        }
        return selected;
      },
      scriptShell: () => scriptShell(deps), shellArgsFor,
      setTimeout() {}, clearTimeout() {}, waitMaxMs: 0, unregisterPty() {},
      onPtyEvent(listener: (event: object) => void) {
        listener({ type: 'output', id: row });
        return () => {};
      },
      startPty(options: Launch) {
        const launch = fault === 'missing-c' && row === 'cmd'
          ? { ...options, args: options.args?.filter(arg => arg !== '/c') }
          : options;
        return startFixturePty(row, launch, fault);
      },
    });
  } catch (error) {
    if (error !== exit) throw error;
  }
  assert.equal(code, verdict.startsWith('FAIL') ? 1 : 0);
  return verdict.replace(/^\w+/, status => status + ' ' + row);
}

async function rows(deps: ReturnType<typeof fixture>, fault?: Fault) {
  const result = [];
  for (const row of ['PS5.1', 'pwsh', 'cmd', 'Git-Bash', 'codex.cmd']) result.push(await replay(deps, row, fault));
  return result.join(' · ');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-PTY-ELANGRAM-LIVE',
    title: 'Win11 25H2 Store PowerShell alias and off-PATH shells',
    async run(ctx) {
      const deps = fixture(true);
      const before = 'PASS PS5.1 · FAIL pwsh · PASS cmd · PASS Git-Bash · PASS codex.cmd';
      ctx.recorder.event('win.pty.receipt', { before });
      const shell = userShell({ ...deps, shellPath: alias });
      assert.equal(shell.kind, 'pwsh');
      assert.equal(shell.path, 'C:\\Users\\<user>\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe');
      assert.equal(userShell(deps).path, alias);
      assert.equal(userShell({ ...deps, env: { ...deps.env, PATH: system } }).path, alias);
      const bash = scriptShell(deps);
      assert.ok(bash.found);
      assert.equal(bash.path, 'C:\\Program Files\\Git\\bin\\bash.exe');
      assert.equal(userShell({ ...deps, shellPath: ps }).path, 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
      const after = await rows(deps);
      assert.equal(after, 'PASS PS5.1 · PASS pwsh · PASS cmd · PASS Git-Bash · PASS codex.cmd');
      const legacy = await rows(deps, 'legacy-lookup');
      assert.equal(legacy, 'PASS PS5.1 · FAIL pwsh (shell selection) · PASS cmd · PASS Git-Bash · PASS codex.cmd');
      const previous = before.split(' · ');
      const changes = after.split(' · ').flatMap((row, i) => row === previous[i] ? [] : [[previous[i], row]]);
      assert.deepEqual(changes, [['FAIL pwsh', 'PASS pwsh']]);
      ctx.recorder.event('win.pty.rows', { after, legacy, pwsh: shell, git: bash.path, powershell: ps });
      return { ok: true };
    },
  },
  {
    id: 'WIN-PTY-ELANGRAM-LIVE-EDGES',
    title: 'Missing tools, WSL launchers and unrelated EACCES',
    async run(ctx) {
      const deps = fixture(false);
      for (const shellPath of [denied, apps + '\\bash.exe', system + '\\bash.exe']) {
        assert.equal(userShell({ ...deps, shellPath }).path, ps);
      }
      const badArgs = await rows(fixture(true), 'missing-c');
      assert.equal(badArgs, 'PASS PS5.1 · PASS pwsh · FAIL cmd (pty exit 1) · PASS Git-Bash · PASS codex.cmd');
      const missing = await rows(deps);
      assert.equal(missing, 'PASS PS5.1 · SKIP pwsh (not found) · PASS cmd · SKIP Git-Bash (not found) · PASS codex.cmd');
      const failure = await replay(deps, 'cmd', 'exit-7');
      assert.equal(failure, 'FAIL cmd (pty exit 7)');
      ctx.recorder.event('win.pty.rows', { missing, failure, badArgs });
      assert.deepEqual(scriptShell(deps), { found: false, reason: 'needs-sh' });
      return { ok: true };
    },
  },
];
