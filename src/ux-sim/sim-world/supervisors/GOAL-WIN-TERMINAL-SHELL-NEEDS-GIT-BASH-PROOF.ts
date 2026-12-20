import assert from 'node:assert/strict';
import { Command } from 'commander';
import { offerGitBash } from '../../../../apps/desktop/src/first-run-git-bash.js';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { buildOnboardingReport, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import { createRegistryBackend } from '../../../nexus/webterm/pty.js';
import { requirePosixShell } from '../../../platform/default-shell.js';
import { bunSpawnPty } from '../../../pty-shell/bun-native-pty.js';
import { resolveSpawnShape, type PtyEvent, type PtyHandle } from '../../../pty-shell/registry.js';
import { DisplayCoordinator } from '../../../display/coordinator.js';
import { createControlSignalBus } from '../../../input/control-signal.js';
import { TerminalRegistry } from '../../../terminal-matrix/registry.js';
import { TerminalSessionRegistry } from '../../../terminal/session-registry.js';
import { PreviewTerminal } from '../../../preview/terminal.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-TERMINAL-SHELL-NEEDS-GIT-BASH-PROOF',
  title: 'Windows terminal without Git Bash and opt-in Git for Windows repair',
  async run(ctx) {
    try { return await exercise(ctx); }
    catch (error) {
      if (error instanceof assert.AssertionError || String(error).includes('Git Bash not found')) return simWorldFailure(String(error));
      throw error;
    }
  },
}];

async function exercise(ctx: SimWorldScenarioContext) {
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const launcher = 'C:\\Windows\\System32\\bash.exe';
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const files = new Set([launcher, ps, 'C:\\tools\\pwsh.exe']);
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Local',
    Path: 'C:\\tools', LANG: 'ko-KR', ELANOUS_GIT_BASH_PATH: launcher };
  const machine = { platform: 'win32' as const, env, existsSync: (p: string) => files.has(p),
    gitExecPath: () => 'C:\\MinGit\\mingw64\\libexec\\git-core' };
  const starts: ReturnType<typeof resolveSpawnShape>[] = [];
  let event: (ev: PtyEvent) => void = () => {};
  async function open(shellPath?: string) {
    const tab = createRegistryBackend({ cwd: ctx.universeRoot }, {
      shellDeps: { ...machine, shellPath }, userPath: { platform: 'win32', env, readUserPath: () => 'C:\\extra' },
      startPty(opts) {
        const shape = resolveSpawnShape({ ...opts, exactEnv: true });
        const child = bunSpawnPty(shape.file, shape.args, { ...shape, bunSpawnForTesting(argv, options) {
          assert.equal(options.windowsHide, true);
          assert.equal(options.terminal.cols, shape.cols);
          starts.push({ ...shape, file: argv[0]!, args: argv.slice(1), env: options.env! });
          return { pid: 1234, exited: Promise.resolve(7), kill() {},
            terminal: { closed: false, resize() {}, write: bytes => bytes.length } };
        } });
        child.onExit(info => event({ type: 'exit', id: 'webterm_00000001', ...info }));
        return { id: 'webterm_00000001' } as PtyHandle;
      },
      onPtyEvent(cb) { event = cb; return () => {}; },
    });
    let exit = null;
    tab.onExit(info => { exit = info.exitCode; });
    await Promise.resolve();
    assert.equal(exit, 7);
    return starts.at(-1)!;
  }
  assert.throws(() => requirePosixShell('/bin/sh', machine), /ELANOUS_GIT_BASH_PATH/);
  const fallback = await open();
  assert.equal(fallback.file, ps);
  assert.deepEqual(fallback.args.slice(0, 3), ['-NoLogo', '-NoExit', '-Command']);
  assert.match(fallback.args.at(-1)!, /Git Bash 없음.*PowerShell.*doctor --add git-bash/);
  assert.ok(fallback.env.Path!.split(';').includes('C:\\Local\\elanous\\bin'));
  assert.match(fallback.env.Path!, /C:\\tools;C:\\extra/);
  const preview = new PreviewTerminal({ cwd: ctx.universeRoot, cols: 80, rows: 24 }, undefined, {
    shellDeps: machine,
    startPty(opts) {
      assert.equal(opts.cmd, ps);
      assert.deepEqual(opts.args, fallback.args);
      return { id: 'preview_00000001', kill() {} } as PtyHandle;
    },
    onPtyEvent(cb) { event = cb; return () => {}; },
    unregisterPty: () => true,
  });
  preview.start();
  assert.ok(preview.isAlive);
  event({ type: 'exit', id: 'preview_00000001', exitCode: 0 });
  assert.ok(!preview.isAlive);
  preview.stop();
  env.LANG = 'en-US';
  const english = await open();
  assert.match(english.args.at(-1)!, /Git Bash was not found.*PowerShell/);
  ctx.recorder.event('terminal.fallback', { file: fallback.file, path: fallback.env.Path });

  const cmd = 'C:\\Windows\\System32\\cmd.exe';
  files.add(cmd);
  env.SHELL = 'C:\\tools\\pwsh.exe';
  const configured = await open(cmd);
  assert.equal(configured.file, cmd);
  assert.deepEqual(configured.args, []);
  assert.equal((await open()).file, env.SHELL);
  delete env.SHELL;

  const writes: string[] = [];
  const sessions = new TerminalSessionRegistry({
    coordinator: new DisplayCoordinator({ frameMs: 0 }), signalBus: createControlSignalBus(),
    terminalFactory(opts) {
      return new PreviewTerminal(opts, undefined, {
        shellDeps: machine,
        startPty(start) {
          assert.equal(start.cmd, ps);
          assert.deepEqual(start.args, english.args);
          return { id: 'preview_00000002', kill() {}, canWrite: () => true, write(data: string) { writes.push(data); } } as PtyHandle;
        },
        onPtyEvent: () => () => {}, unregisterPty: () => true,
      });
    },
  });
  const matrix = new TerminalRegistry({ sessionRegistry: sessions, shellDeps: machine,
    termSize: () => ({ cols: 80, rows: 24 }) });
  const tab = matrix.spawn({ title: 'Command', cwd: ctx.universeRoot, command: 'echo ready' });
  matrix.kill(tab.id);
  matrix.dispose();
  assert.deepEqual(writes, ['echo ready\r']);

  const probe: OnboardingDeps = {
    platform: 'win32', home: ctx.universeRoot, env, exists: machine.existsSync,
    run(cmd, args) {
      if (cmd === 'where' && args[0] === 'winget') return { code: 0, stdout: 'winget.exe' };
      if (cmd === 'git') return { code: 0, stdout: machine.gitExecPath() };
      return null;
    },
  };
  const rows = buildOnboardingReport(probe).tools.filter(t => t.tool === 'git-bash');
  assert.equal(rows.length, 1);
  assert.ok(rows[0]!.optional && !rows[0]!.fix && !rows[0]!.installed);
  const originalPath = env.Path;
  const originalExec = machine.gitExecPath;
  for (const [dir, subdir] of [['cmd', 'bin'], ['mingw64\\bin', 'usr\\bin']] as const) {
    env.Path = 'D:\\Custom Git\\' + dir;
    const git = env.Path + '\\git.exe';
    const installed = 'D:\\Custom Git\\' + subdir + '\\bash.exe';
    machine.gitExecPath = () => files.has(git) ? 'D:/Custom Git/mingw64/libexec/git-core' : '';
    files.add(git);
    files.add(installed);
    assert.equal((await open()).file, installed);
    assert.equal(buildOnboardingReport(probe).tools.find(t => t.tool === 'git-bash')?.path, installed);
    files.delete(installed);
    files.delete(git);
  }
  env.Path = originalPath;
  machine.gitExecPath = originalExec;
  const repairs: string[] = [];
  async function run(args: string[]) {
    const program = new Command().exitOverride();
    let code = 0;
    const lines: string[] = [];
    registerDoctorCommand(program, {
      onboardingDeps: probe, out: { log: line => lines.push(line) }, err: { error: assert.fail },
      setExitCode: value => { code = value; },
      onboardingFixRunner(line) { repairs.push(line); files.add(bash); return { code: 0, output: '' }; },
    });
    await program.parseAsync(['node', 'eln', ...args]);
    return { code, stdout: lines.join('\n') };
  }
  await offerGitBash(run, async () => ({ response: 0 }));
  assert.equal(repairs.length, 0);
  let prompts = 0;
  const accept = async () => { prompts++; return { response: 1 }; };
  await offerGitBash(run, accept);
  await offerGitBash(run, accept);
  assert.equal(prompts, 1);
  assert.equal(repairs.length, 1);
  assert.match(repairs[0]!, /^winget install --id Git\.Git --exact/);
  assert.equal((await open()).file, bash);
  env.ELANOUS_GIT_BASH_PATH = 'D:\\PortableGit\\bin\\bash.exe';
  files.add(env.ELANOUS_GIT_BASH_PATH);
  assert.equal((await open()).file, env.ELANOUS_GIT_BASH_PATH);
  ctx.recorder.event('doctor.git-bash', { prompts, repairs, shells: starts.map(s => s.file) });
  return { ok: true } as const;
}
