import windowsPolicy from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import assert from 'node:assert/strict';
import { resolveBackend, runAgentMission, setAgentMissionTimingForTest } from '../../../agent-mission/driver.js';
import { userShell } from '../../../platform/default-shell.js';
import { startPty, unregisterPty } from '../../../pty-shell/registry.js';
import { createWslOffer, capsRows, needsWslRoutes, winNativeCaps } from '../../../platform/win-native-caps.js';
import { desktopPracticeFor, firstRunCodeRedeem } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { buildAppMenuTemplate } from '../../../../apps/desktop/src/shell/app-menu.js';
import { parseAppMenuLayout } from '../../../../apps/desktop/src/shell/app-menu-layout.js';
import { applyOnboardingFixes, buildOnboardingReport, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import { chooseIncompleteWslSetup, limitedModeFromHealth, windowsSetupText } from '../../../ui/windows-limited-mode.js';
import type { SimWorldScenario } from '../types.js';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { PassThrough } from 'node:stream';
import { connectDaemon } from '../../../../apps/desktop/src/daemon-probe.js';
import { windowsState } from '../../../../apps/desktop/src/first-run-win.js';
import { loadWslPolicy } from '../../../cli/onboarding-wsl.js';
import { FirstRunSetup, firstRunPolicy, type KitRun, type SetupDeps, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import { createNativeHost, createWindowsFallbackHost, nativeFallbackPolicy, type Spawn, type WslHost } from '../../../../apps/desktop/src/first-run-win-native.js';

const SHIM = '@echo off\r\nrem elanous-wrapper\r\n"C:\\Users\\staff01\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function scene(hasPwsh: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'win-native-scene-'));
  const local = join(root, 'Local');
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const daemon = { up: false, setupMode: true, starts: 0 };
  const runtime = join(home, '.elanous', 'nexus', 'runtime.json');
  const processes: string[] = [];
  const shells = nativeFallbackPolicy().installShells;
  const pwsh = 'C:\\Tools\\PwSh.EXE';
  const installers: string[] = [];
  const spawnImpl = ((command: string, args: readonly string[]) => {
    processes.push([command.split('\\').at(-1), ...args.filter((a) => !a.endsWith('elanous.mjs'))].join(' '));
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const out = new PassThrough();
    Object.assign(child, { stdout: out, stderr: new PassThrough(), stdin: new PassThrough(), exitCode: null, kill: () => true, unref: () => undefined });
    const close = (code: number) => { out.end(); (child.stderr as PassThrough).end(); setTimeout(() => { child.exitCode = code; child.emit('close', code); }, 1); };
    setTimeout(() => {
      if (shells.some(shell => shell.toLowerCase() === win32.basename(command).toLowerCase())) {
        installers.push(command);
        mkdirSync(join(local, 'elanous', 'bin'), { recursive: true });
        writeFileSync(join(local, 'elanous', 'bin', 'elanous.cmd'), SHIM);
        writeFileSync(join(local, 'elanous', 'install.json'), '{"version":"0.4.16-dev.0","channel":"dev"}');
        close(0);
      } else if (args.includes('run')) {
        daemon.up = true; daemon.starts += 1;
        mkdirSync(join(home, '.elanous', 'nexus'), { recursive: true });
        writeFileSync(runtime, JSON.stringify({ pid: 777, httpPort: windowsPolicy.windows.simulation.daemon_port }));
      } else if (args.includes('stop')) { daemon.up = false; rmSync(runtime, { force: true }); close(0); }
      else { out.write(args.includes('list') ? 'no secrets\n' : '{"found":[]}\n'); close(0); }
    }, 0);
    return child;
  }) as unknown as Spawn;
  const native = createNativeHost({
    policy: firstRunPolicy(), localAppData: local, home, spawnImpl, sleep: tick, isAlive: (pid) => daemon.up && pid === 777,
    which: name => hasPwsh && name === shells[0] ? pwsh : null,
    shellExists: path => hasPwsh && path === pwsh,
    installerText: () => "$bunVersion = '1.4.2'\n",
    fetchImpl: (async () => {
      if (!daemon.up) throw new Error('ECONNREFUSED');
      return new Response(JSON.stringify({ ok: true, nexusVersion: '0.4.16-dev.0', setupMode: daemon.setupMode }));
    }) as unknown as typeof fetch,
  });
  const kitRuns: KitRun[] = [];
  const calls: string[] = [];
  const wsl = {
    detect: async () => windowsState(await connectDaemon({
      platform: 'win32', env: { ...process.env, ProgramFiles: local }, serviceQuery: async () => 1060, fileExists: () => false,
      wslExec: async () => { calls.push('wsl.exe'); return { code: null, stdout: Buffer.alloc(0) }; },
    }), false),
    runKit: async (run: KitRun) => {
      kitRuns.push(run);
      return { ok: false, restartPending: false, detail: 'CPU virtualization is off' };
    },
  } as unknown as WslHost;
  const host = createWindowsFallbackHost({ wsl, native, readCheck: () => null });
  return { root, local, home, daemon, native, host, kitRuns, processes, calls, installers, done: () => rmSync(root, { recursive: true, force: true }) };
}

/** The real FirstRunSetup on «win32», wired the way main.ts wires the Windows host; runs until health settles (or a step fails). */
async function firstRun(s: ReturnType<typeof scene>) {
  const views: SetupView[] = [];
  const codexHome = join(s.home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codex = { home: s.home, platform: 'win32' as const, env: { CODEX_HOME: codexHome }, protect: () => {} };
  const entry = join(s.root, 'entry.cjs');
  const command = join(s.root, 'Elanous.exe');
  writeFileSync(entry, '');
  writeFileSync(command, '');
  const until = '2099-01-01T00:00:00.000Z';
  const token = 'egs_' + 'T'.repeat(40);
  const relayFetch = async (url: string | URL | Request) => String(url).endsWith('/v1/grant/preview')
    ? Response.json({ offer: { from: 'Class credit', jobs: ['llm-key'], until } })
    : String(url).endsWith('/v1/grant/redeem')
    ? Response.json({
      seat: 'seat_llm', grant: 'g_llm', token, badge: { from: 'Class credit', jobs: ['llm-key'], left: '$2.00', until },
      benefit: { kind: 'provider-credential', name: 'Class credit', until },
      llm: { provider: 'openrouter-relay', apiBase: 'https://relay.test/llm/openai/v1', providerId: 'elanous-class-relay',
        profile: 'elanous-class', envKey: 'ELANOUS_CLASS_TOKEN', model: 'vendor/text-sim', wireApi: 'responses', key: token,
        limit: '$2.00', expiresAt: until, via: 'relay' },
    }) : new Response(null, { status: 404 });
  const practice = desktopPracticeFor({ located: { command, entry }, codex, fetch: relayFetch });
  const deps: SetupDeps = {
    redeemCode: firstRunCodeRedeem(relay => ({ userDataDir: s.root, install: 'install-0000', relay, locale: 'en',
      ctx: { codex }, fetch: relayFetch }), 'https://relay.test', practice),
    policy: firstRunPolicy(), platform: 'win32', uid: 0, aiList: true,
    detect: () => s.host.detect(),
    runKit: (run) => s.host.runKit(run),
    runCli: (args, opts) => s.host.runCli(args, opts),
    runDaemonHost: (command, args, opts) => s.host.runDaemonHost(command, args, opts),
    resolveBin: () => s.host.resolveBin(),
    isRegistered: () => true,
    health: () => s.host.health(),
    httpGet: async () => ({ status: 404, location: null, body: new Uint8Array() }),
    saveInstaller: () => 'C:\\unused',
    run: async () => ({ code: 0, stdout: '' }),
    spawnSignIn: (bin, args, onLine) => s.host.spawnSignIn(bin, args, onLine, 60_000),
    openInPane: () => undefined,
    member: { open: () => {}, readSession: async () => null, watchNavigation: () => () => {} },
    readConsent: () => ({ keys: 'no', account: 'not-now' }),
    writeConsent: () => undefined,
    sleep: tick,
    openApp: () => undefined,
  };
  const setup = new FirstRunSetup(deps);
  const vault = new Promise<void>(resolve => setup.onChange(view => {
    views.push(view);
    if (view.vault || view.steps.some(step => step.status === 'failed')) resolve();
  }));
  const run = setup.start(s.native);
  await Promise.race([vault, run]);
  assert.ok(setup.snapshot().vault, JSON.stringify(setup.snapshot().steps));
  await setup.answerCode('ELN-AAAA-BBBB');
  setup.answerVault();
  await run;
  const last = setup.snapshot();
  assert.ok(last.code?.result, last.code?.error);
  assert.equal(last.steps.find(step => step.id === 'open')?.status, 'done');
  const config = readFileSync(join(codexHome, 'config.toml'), 'utf8');
  assert.ok(config.includes('elanous-class-relay') && config.includes(JSON.stringify(entry)));
  assert.ok(!config.includes(token));
  const prompts = views.reduce((n, v, i) => n + (v.approval?.phase === 'waiting' && views[i - 1]?.approval?.phase !== 'waiting' ? 1 : 0), 0);
  setup.dispose();
  return { last, prompts, deps, restarts: views.filter(v => v.steps.some(step => step.status === 'waiting')).length };
}

// The interactive shell is pwsh. Agent missions start each CLI directly on its own ConPTY.
async function nativeChildren(s: ReturnType<typeof scene>) {
  const shell = userShell({ platform: 'win32', env: { PATH: 'C:\\tools' }, existsSync: p => p === 'C:\\tools\\pwsh.exe' });
  assert.equal(shell.path, 'C:\\tools\\pwsh.exe');
  const commands: string[] = [];
  let now = 0;
  const restore = setAgentMissionTimingForTest({ now: () => now, sleep: async ms => { now += ms; await tick(); } });
  try {
    for (const name of ['codex', 'claude'] as const) {
      const root = join(s.root, name);
      mkdirSync(root);
      const workdir = 'C:\\class';
      const file = join(root, 'hello.txt');
      const cmd = 'C:\\tools\\' + name + '.cmd';
      let input = '';
      let id: string | undefined;
      try {
        const result = await runAgentMission({
          agent: resolveBackend(name), workdir, mission: 'Create hello.txt', memory: false, resources: 'off',
          enhance: false, commit: false, maxRounds: 1, screensDir: join(root, 'screens'),
          evidence: { kind: 'doc', dirRel: '.', glob: /^hello\.txt$/ },
        }, {
          platform: 'win32', filesystemRoot: () => root, which: tool => tool === name + '.cmd' ? cmd : null,
          runClaudeStatus(tool, args) {
            assert.equal(tool, cmd);
            assert.deepEqual(args, ['auth', 'status', '--json']);
            return { status: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}' };
          },
          startPty(opts) {
            assert.equal(opts.workdir, workdir);
            const pty = startPty({ ...opts, workdir: root, bunSpawnForTesting(argv, options) {
              commands.push(argv[0]!);
              if (/\bwsl(?:\.exe)?\b/i.test(argv.join(' '))) s.calls.push('wsl.exe');
              assert.equal(options.cwd, root);
              assert.equal(argv[0], cmd);
              let exit!: (code: number) => void;
              const exited = new Promise<number>(resolve => { exit = resolve; });
              const output = (line: string) => options.terminal.data(null, Buffer.from(line));
              queueMicrotask(() => output('Ready\r\n'));
              return {
                pid: 43210, exited, kill() { exit(0); },
                terminal: { closed: false, resize() {}, write(bytes) {
                  input += Buffer.from(bytes).toString();
                  if (input === 'Create hello.txt\r') {
                    writeFileSync(file, 'hello');
                    output('hello.txt created\r\nMISSION-COMPLETE\r\n');
                  }
                  return bytes.length;
                } },
              };
            } });
            id = pty.id;
            return pty;
          },
          terminateProcessTree: async () => [],
          controlStream: async messages => String(messages.at(-1)?.content).includes('MISSION-COMPLETE')
            ? '{"action":"verify"}' : '{"action":"wait"}',
        });
        assert.equal(result.ok, true, result.detail);
        assert.equal(result.evidencePath, file);
        assert.equal(readFileSync(file, 'utf8'), 'hello');
      } finally { if (id) unregisterPty(id); }
    }
    assert.deepEqual(commands, ['C:\\tools\\codex.cmd', 'C:\\tools\\claude.cmd']);
    return { shell: shell.path, commands, wslExe: s.calls.length };
  } finally { restore(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NATIVE-NO-WSL-ONBOARD',
  title: 'Windows first run without virtualization, optional WSL only on demand',
  async run(ctx) {
    const streaming = scene(true);
    try {
      await firstRun(streaming);
      assert.deepEqual(streaming.installers, ['C:\\Tools\\PwSh.EXE']);
      assert.deepEqual(streaming.calls, []);
      assert.equal(streaming.kitRuns.length, 0);
      ctx.recorder.event('windows.native.install', { hasPwsh: true, installers: streaming.installers });
    } finally { streaming.done(); }
    const s = scene(false);
    try {
      const { last, prompts, restarts, deps } = await firstRun(s);
      assert.deepEqual(s.installers, ['powershell.exe']);
      ctx.recorder.event('windows.native.install', { hasPwsh: false, installers: s.installers });
      ctx.recorder.event('windows.native.children', await nativeChildren(s));
      const { calls } = s;
      const probe: OnboardingDeps = {
        platform: 'win32', home: 'C:\\fixture', env: { USERPROFILE: 'C:\\fixture', LOCALAPPDATA: 'C:\\Local', ProgramFiles: 'C:\\Program Files' },
        exists: p => ['C:\\Local\\AnthropicClaude\\claude.exe', 'C:\\fixture\\.codex\\auth.json'].includes(p),
        run(cmd, args) {
          if (cmd === 'sc.exe') return { code: 1060, stdout: '' };
          if (cmd === 'wsl.exe') { calls.push(cmd); return null; }
          if (cmd === 'powershell' && args.at(-1)?.includes('Get-AppxPackage -Name OpenAI.Codex')) return { code: 0, stdout: '26.12.1.0' };
          if (cmd === 'where' && args[0] === 'codex') return { code: 0, stdout: 'C:\\bin\\codex.exe' };
          if (cmd === 'C:\\bin\\codex.exe') return { code: 0, stdout: 'codex-cli 0.175.0' };
          return null;
        },
      };
      const report = buildOnboardingReport(probe);
      const row = report.env.find(r => r.id === 'wsl');
      assert.ok(!row?.fix && !row?.admin);
      const fixes = applyOnboardingFixes(report, () => ({ code: 0, output: '' }));
      assert.ok(!fixes.ran.some(r => /wsl/i.test(r.line)));
      for (const id of ['codex-desktop', 'codex-cli', 'claude-desktop']) assert.equal(report.tools.find(t => t.tool === id)?.installed, true, id);
      assert.equal(report.tools.find(t => t.tool === 'codex-cli')?.signedIn, true);
      const caps = winNativeCaps();
      const mode = limitedModeFromHealth({ limitedMode: { reasons: s.native.marker()?.codes, needsWslRoutes: needsWslRoutes(caps), winNativeCaps: capsRows(caps) } });
      const observed = { wslExe: calls.length, wslKit: s.kitRuns.length, doctor: row?.status, banner: !!mode, prompts, restarts, starts: s.daemon.starts };
      ctx.recorder.event('windows.native.onboard', observed);
      assert.deepEqual(observed, { wslExe: 0, wslKit: 0, doctor: 'info', banner: false, prompts: 0, restarts: 0, starts: 2 }, JSON.stringify(observed));
      assert.equal(last.steps.find(step => step.id === 'health')?.status, 'done');
      assert.equal((await s.host.connect())?.kind, 'up');
      assert.equal(s.processes.some(line => /wsl\.exe|shutdown|RunAs/i.test(line)), false);
      for (const stdout of ['NAME STATE VERSION', 'NAME STATE VERSION\n* Ubuntu Running 1']) {
        const optional = buildOnboardingReport({ ...probe, run: (cmd, args) => cmd === 'sc.exe' ? { code: 0, stdout: '' }
          : cmd === 'wsl.exe' ? { code: 0, stdout: args[0] === '--status' ? 'Default Version: 1' : stdout } : null });
        const info = optional.env.find(r => r.id === 'wsl');
        assert.equal(info?.status, 'info');
        assert.ok(!info?.fix && !info?.admin);
      }
      const optIn = buildOnboardingReport({ ...probe, wsl: true, run: cmd => cmd === 'wsl.exe' ? { code: 0, stdout: 'NAME STATE VERSION' } : null });
      assert.equal(optIn.env.find(r => r.id === 'wsl')?.fix, 'wsl --install -d Ubuntu --no-launch');
      let offers = 0;
      const clicks: string[] = [];
      const layout = parseAppMenuLayout({ version: 1, menus: [{ id: 'file', label: 'File', items: [
        { action: 'blocked', label: 'Blocked', cap: 'synthetic' }, { action: 'normal', label: 'Normal' },
      ] }] });
      const actions = new Map(['blocked', 'normal', 'first-run.wsl'].map(id => [id, { click: () => { clicks.push(id); } }]));
      const cap = { ...caps[0]!, id: 'synthetic', status: 'needs-wsl' as const };
      const menu = buildAppMenuTemplate(layout, actions, new Map(), 'win32', {
        native: true, caps: [cap], offer: createWslOffer(async () => { offers++; return false; }),
      }).template[0]!.submenu!;
      assert.equal(menu[0]?.label, 'Blocked · WSL required');
      for (const index of [0, 0, 1]) menu[index]?.click?.({ checked: false });
      await tick();
      assert.equal(offers, 1);
      assert.deepEqual(clicks, ['normal']);
      assert.match(windowsSetupText('ko').detail, /관리자.*재부팅/);
      assert.match(windowsSetupText('en').detail, /administrator.*restart/);
      await createWslOffer(async () => true)(cap, () => actions.get('first-run.wsl')!.click());
      assert.deepEqual(clicks, ['normal', 'first-run.wsl']);
      const existing = await connectDaemon({
        platform: 'win32', serviceQuery: async () => 0, fileExists: () => true,
        wslExec: async args => ({ code: 0, stdout: Buffer.from(args[0] === '-l' ? 'NAME STATE VERSION\n* Ubuntu  Running  2'
          : JSON.stringify({ urls: { rest: { loopback: `http://127.0.0.1:${windowsPolicy.windows.simulation.daemon_port}/v1/` } } })) }),
        probe: async () => ({ state: 'up', version: '0.4.16' }),
      });
      assert.equal(existing.kind, 'up');
      assert.equal(existing.distro, 'Ubuntu');
      const explicit = new FirstRunSetup({
        ...deps, flow: 'wsl',
        wslPrecheck: async () => ({ ok: true, items: [], windows: null, minBuild: loadWslPolicy().installMinBuild }),
      });
      explicit.onChange(view => { if (view.wsl) queueMicrotask(() => explicit.answerWsl('add')); });
      await explicit.start(s.native);
      assert.equal(s.kitRuns[0]?.mode, 'elevate');
      explicit.dispose();
      return { ok: true };
    } finally { s.done(); }
  },
}, {
  id: 'WIN-WSL-OPTIONAL-DEFAULT',
  title: 'Only explicit WSL setup requests approval, interrupted setup keeps its choice',
  async run(ctx) {
    const guide = readFileSync(join(import.meta.dir, '../../../onboarding/setup-guide/approve.html'), 'utf8');
    const phrases = [
      'Linux 환경(WSL)과 보안 샌드박스를 설치하려면 관리자 승인이 한 번 필요해요',
      'Installing the Linux side (WSL) and the security sandbox needs one administrator approval',
    ];
    for (const lang of ['ko', 'en']) {
      for (const args of [[], ['--fix', '--yes'], ['--fix', '--yes', '--wsl']]) {
        const output: string[] = [];
        const admin: string[][] = [];
        const fixes: string[] = [];
        const program = new Command().exitOverride();
        registerDoctorCommand(program, {
          out: { log: line => { output.push(line); } },
          onboardingDeps: {
            platform: 'win32', home: 'C:\\fixture', env: { LANG: lang }, exists: () => false,
            run: cmd => cmd === 'sc.exe' ? { code: 1060, stdout: '' } : null,
          },
          onboardingFixRunner(line) { fixes.push(line); return { code: 0, output: '' }; },
          onboardingAdminRunner(lines) {
            admin.push(lines);
            return { approved: true, codes: lines.map(() => 0), restartNeeded: false };
          },
        });
        await program.parseAsync(['node', 'eln', 'doctor', '--onboarding', ...args]);
        const requested = args.includes('--wsl');
        assert.deepEqual(admin, requested ? [['wsl --install --no-distribution']] : []);
        assert.deepEqual(fixes.filter(line => /\bwsl\b|sandbox/i.test(line)), []);
        for (const phrase of phrases) {
          assert.ok(!output.join('\n').includes(phrase));
          assert.ok(guide.includes(phrase));
        }
        if (!requested) assert.doesNotMatch(output.join('\n'), /wsl --install|approved once|Windows approval/i);
        ctx.recorder.event('windows.doctor.approval', { lang, args, admin });
      }
    }
    const main = readFileSync(join(import.meta.dir, '../../../../apps/desktop/src/main.ts'), 'utf8');
    assert.match(main, /connection.kind === 'wsl-setup-incomplete'.*?await chooseIncompleteWslSetup.*?if \(choice === 'resume'\) .*?await showNotRunning\(connection.kind\)/s);
    for (const [response, expected] of ['resume', 'native', 'later'].entries()) {
      const choice = await chooseIncompleteWslSetup('ko', async options => {
        assert.deepEqual(options.buttons, ['WSL 설치 이어서', 'Windows에 엘라누스 설치', '나중에']);
        assert.equal(options.defaultId, 0);
        assert.equal(options.cancelId, 2);
        return { response };
      });
      assert.equal(choice, expected);
      ctx.recorder.event('windows.incomplete.choice', { response, choice });
    }
    assert.doesNotMatch(main.split('\n').find(line => line.includes("connection.kind === 'wsl-missing'")) ?? '', /wsl-setup-incomplete/);
    return { ok: true };
  },
}];
