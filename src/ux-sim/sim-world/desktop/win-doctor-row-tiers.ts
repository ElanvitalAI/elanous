import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { declaredPythonVersion, managedPythonRoot } from '../../../python/resolve-python.js';
import { Command } from 'commander';
import { registerDoctorCommand, runDoctor, formatDoctorReport, type DoctorCliDeps } from '../../../cli/doctor-cli.js';
import { windowsDoctorProbe, type OnboardingReport } from '../../../cli/doctor-onboarding.js';
import type { ReadinessDeps } from '../../../cli/doctor-readiness.js';
import { loadWinNativeNodePolicy } from '../../../platform/win-node-install.js';
import type { SimWorldScenario } from '../types.js';

async function doctor(deps: DoctorCliDeps, ...args: string[]) {
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, { ...deps, out: { log: line => { lines.push(line); } },
    err: { error: message => assert.fail(message) }, setExitCode: deps.setExitCode ?? (code => assert.equal(code, 0, lines.join('\n'))) });
  await windowsDoctorProbe.run(deps.onboardingDeps!.run, () => program.parseAsync(['doctor', ...args], { from: 'user' }));
  return lines.join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-ROW-TIERS',
  title: 'Windows first run installs rg for the user and folds optional tools',
  async run(ctx) {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'win-doctor-')));
    try {
      const versionDir = join(home, 'current');
      const packageDir = join(versionDir, 'node_modules', 'elanous');
      const manifest = join(packageDir, 'package.json');
      const addon = join(versionDir, 'node_modules', 'node-pty');
      const brokenMarker = join(addon, 'broken');
      const metadata = join(addon, 'package.json');
      const prebuild = join(addon, 'prebuilds', 'win32-x64', 'conpty.node');
      mkdirSync(packageDir, { recursive: true });
      // ps1-encoding: not-ps1 fixture package.json
      writeFileSync(manifest, JSON.stringify({ elanousOptionalIntegrations: { 'node-pty': '^1.1.0' } }));
      mkdirSync(addon);
      // ps1-encoding: not-ps1 fixture broken marker
      writeFileSync(brokenMarker, 'broken');
      const restored = () => !existsSync(brokenMarker) && existsSync(metadata) && existsSync(prebuild);
      const steps: string[] = [];
      const receipts: string[][] = [];
      // ps1-encoding: not-ps1 fixture git.exe
      writeFileSync(join(home, 'git.exe'), '', { mode: 0o755 });
      const winget = join(home, 'winget.exe');
      const links = join(home, 'Microsoft', 'WinGet', 'Links');
      const rg = join(links, 'rg.exe');
      // ps1-encoding: not-ps1 fixture winget.exe
      writeFileSync(winget, '');
      const nodePolicy = loadWinNativeNodePolicy();
      const node = join(home, 'node.exe');
      // ps1-encoding: not-ps1 fixture node.exe
      writeFileSync(node, '');
      let savedPath = links;
      const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ProgramFiles: 'C:\\Program Files', HOME: home, USERPROFILE: home, PATH: home, LOCALAPPDATA: home, APPDATA: home };
      const readiness: ReadinessDeps = {
        platform: 'win32', pathEntries: [home, join(home, 'bin')], installPrefix: home, provider: 'auto',
        usableLlm: { usable: false, via: 'none', why: 'no usable LLM route selected' },
        ghOnPath: false, nodeOnPath: true, codexOnPath: true,
        pythonEnv: { status: 'ok', evidence: 'Python ready' }, buildToolchain: { make: false, cxx20: false },
        docker: { onPath: true, info: { kind: 'no-response' } },
        claudeDesktop: { home, env, platform: 'win32', exec: () => ({ status: 1 }) },
      };
      const deps: DoctorCliDeps = {
        exists: path => path.endsWith('python.exe') || existsSync(path),
        runWindowsPython: (_, args, env) => ({ code: 0, stdout: args[0] === '--version' ? 'Python ' + declaredPythonVersion() : managedPythonRoot(env, home) }),
        platform: 'win32', home, env, readiness, repositoryRoot: home, cacheDir: home,
        userConfig: {} as DoctorCliDeps['userConfig'], configPath: join(home, 'config.yaml'),
        readFile: path => path === manifest ? readFileSync(path, 'utf8') : path.endsWith('.env.example') ? 'EXAMPLE_KEY='
          : path.endsWith('external-commands.yaml') ? 'commands: [{name: git, tier: required}, {name: rg, tier: harness}, {name: node-pty, tier: capability, probe: native-module, fix: build-essential}]' : '',
        loadNativeModule: name => name === 'node-pty' && restored(),
        runCommand: (cmd, args, opts) => {
          if (cmd === winget) {
            receipts.push([...args]);
            mkdirSync(links, { recursive: true });
            // ps1-encoding: not-ps1 fixture rg.exe
            writeFileSync(rg, '', { mode: 0o755 });
            ctx.recorder.seam('winget.install', { args }, { status: 0, binaryVisible: true });
            return { status: 0, stderr: '' };
          }
          assert.deepEqual([cmd, ...args], ['bun', 'add', '--ignore-scripts', '--no-save', 'node-pty@^1.1.0']);
          assert.equal(opts.cwd, versionDir);
          assert.ok(!existsSync(addon));
          steps.push('removed');
          mkdirSync(dirname(prebuild), { recursive: true });
          // ps1-encoding: not-ps1 fixture package.json
          writeFileSync(metadata, JSON.stringify({ name: 'node-pty', version: '1.1.0' }));
          // ps1-encoding: not-ps1 fixture conpty.node
          writeFileSync(prebuild, 'fixture');
          steps.push('installed');
          return { status: 0, stderr: '' };
        },
        verifyNodePty: dir => {
          steps.push('verified');
          return dir === packageDir && restored();
        },
        localLlmInventory: async () => ({ nodes: [], models: [], at: 0, cached: false, warnings: [] }),
        probeSubscriptionBrains: async () => [],
        probeNodeLts: async () => ({ installed: nodePolicy.version, latestLts: null, minimumMajor: nodePolicy.minMajor, outdated: false, install: null }),
        onboardingDeps: { platform: 'win32', env, home, exists: existsSync,
          run: (cmd, args) => cmd.endsWith('pwsh.exe') && args.at(-1)?.includes('$PSVersionTable')
            ? { code: 0, stdout: '7.5.2' }
            : cmd.endsWith('pwsh.exe') && args.at(-1)?.includes("'Path','User'")
            ? { code: 0, stdout: savedPath + '\r\n' }
            : cmd === node && args[0] === '-v' ? { code: 0, stdout: nodePolicy.version }
            : cmd === 'where' && existsSync(join(home, args[0] + '.exe'))
            ? { code: 0, stdout: join(home, args[0] + '.exe') } : null },
      };
      assert.ok(existsSync(brokenMarker));
      const fix = await doctor(deps, '--fix', '--yes');
      assert.equal(receipts.length, 1, fix);
      const argv = receipts[0]!;
      assert.deepEqual(argv.slice(0, 4), ['install', 'BurntSushi.ripgrep.MSVC', '--scope', 'user']);
      assert.ok(existsSync(rg));
      assert.match(fix, /rg: fixed/);
      // The temporary home can be rendered with either host or Windows separators.
      const withoutHome = fix.split(home).join('<home>').split(home.replaceAll('/', '\\')).join('<home>');
      assert.doesNotMatch(withoutHome, /install\.ps1/);
      assert.deepEqual(steps, ['removed', 'installed', 'verified']);
      assert.ok(restored());
      assert.match(fix, /node-pty-rebuild: fixed/);
      const second = await doctor(deps, '--fix', '--yes');
      assert.doesNotMatch(second, /winget install|rg: fixable/);
      assert.match(second, /rg: info/);
      assert.doesNotMatch(second, /node-pty-rebuild/);
      const installs = receipts.length;
      assert.equal(installs, 1);
      const onboarding = await doctor(deps, '--onboarding');
      assert.match(onboarding, /(?:선택 도구|Optional tools) \(3\)/);
      assert.doesNotMatch(onboarding, /manual|Anthropic\.Claude|Claude Desktop/);
      const report: OnboardingReport = JSON.parse(await doctor(deps, '--onboarding', '--json'));
      const excluded = /\brust\b|build[- ]toolchain|build[- ]?tools/i;
      const readinessReport = runDoctor(deps);
      assert.doesNotMatch(formatDoctorReport(readinessReport), excluded);
      assert.doesNotMatch(JSON.stringify(readinessReport.readiness), excluded);
      const rustRows = report.tools.filter(row => row.tool === 'rust');
      assert.equal(rustRows.length, 1);
      assert.equal(rustRows[0]!.status, 'info');
      assert.equal(rustRows[0]!.tier, 'optional');
      assert.equal(rustRows[0]!.optional, true);
      assert.equal(rustRows[0]!.summary, 'Rust not measured');
      assert.equal(rustRows[0]!.fix, undefined);
      assert.equal(rustRows[0]!.human, undefined);
      const rustLine = '  · Rust not measured';
      assert.equal(onboarding.split('\n').filter(line => line === rustLine).length, 1);
      assert.doesNotMatch(onboarding.split('\n').filter(line => line !== rustLine).join('\n'), excluded);
      assert.doesNotMatch(JSON.stringify({ ...report, tools: report.tools.filter(row => row.tool !== 'rust') }), excluded);
      assert.doesNotMatch(fix, excluded);
      const optional = report.tools.filter(row => row.guide);
      assert.deepEqual(optional.map(row => row.tool).sort(), ['claude-desktop', 'docker', 'gh-auth']);
      for (const row of optional) {
        assert.equal(row.tier, 'optional');
        assert.match(row.guide!, /^https:\/\//);
      }
      savedPath = links + '-old';
      const repair = JSON.parse(await doctor({ ...deps, setExitCode: code => assert.equal(code, 1) }, '--fix', '--yes', '--json'));
      const failed = repair.results.items.find((row: { id: string }) => row.id === 'rg');
      assert.equal(failed?.result, 'failed');
      assert.match(failed.reason, /PATH.*(재설치|reinstall)/i);
      assert.equal(repair.report.readiness.items.find((row: { id: string }) => row.id === 'rg').status, 'fixable');
      savedPath = links;
      rmSync(winget);
      assert.match(await doctor(deps, '--onboarding'), /(?:선택 도구|Optional tools) \(3\)/);
      rmSync(rg);
      const fallback = JSON.parse(await doctor(deps, '--fix', '--yes', '--json'));
      assert.equal(fallback.results.exitCode, 0);
      const rows = fallback.report.readiness.items;
      assert.doesNotMatch(JSON.stringify(fallback), excluded);
      for (const id of ['gh-auth', 'docker', 'claude-desktop', 'rg']) {
        const row = rows.find((entry: { id: string }) => entry.id === id);
        assert.equal(row.tier, 'optional');
        assert.match(row.guide, /^https:\/\//);
      }
      assert.equal(rows.find((row: { id: string }) => row.id === 'python-env').tier, 'required');
      const noWinget = await doctor(deps, '--fix');
      assert.doesNotMatch(noWinget, /: manual\b|no install line|harness-tools: unknown/);
      assert.match(noWinget, /(?:선택 도구|Optional tools) \(4\)/);
      assert.ok(fallback.plan.guidance.some((r: { id: string; tier: string }) => r.id === 'rg' && r.tier === 'optional'));
      assert.match(await doctor(deps, '--onboarding'), /(?:선택 도구|Optional tools) \(4\)/);
      // A present winget that fails is not the same as an unavailable winget.
      // ps1-encoding: not-ps1 fixture winget.exe
      writeFileSync(winget, '');
      const failureDeps: DoctorCliDeps = { ...deps, setExitCode: code => assert.equal(code, 1),
        runCommand: (cmd, args) => {
          assert.equal(cmd, winget);
          ctx.recorder.seam('winget.install', { args }, { status: 7, stderr: 'fixture winget failure' });
          return { status: 7, stderr: 'fixture winget failure' };
        } };
      const wingetFailure = JSON.parse(await doctor(failureDeps, '--fix', '--yes', '--json'));
      const failedInstall = wingetFailure.results.items.find((row: { id: string }) => row.id === 'rg');
      assert.equal(failedInstall?.result, 'failed');
      assert.match(failedInstall.reason, /fixture winget failure/);
      assert.equal(wingetFailure.results.exitCode, 1);
      assert.ok(!existsSync(rg));
      const failureText = await doctor(failureDeps, '--fix', '--yes');
      const failureLines = failureText.split('\n');
      assert.ok(failureLines.some(line => /rg: failed/.test(line) && /fixture winget failure/.test(line)), failureText);
      assert.ok(!failureLines.some(line => /rg: failed/.test(line) && /provider-decision:/.test(line)), failureText);
      assert.ok(failureLines.some(line => /provider-decision: info/.test(line)), failureText);
      // Model a write denied inside the external installer at the process seam. This is
      // not an actual Windows filesystem ACL test: winget itself is not executed.
      let writeAttempts = 0;
      const writeDeniedDeps: DoctorCliDeps = { ...deps, setExitCode: code => assert.equal(code, 1),
        runCommand: (cmd, args) => {
          assert.equal(cmd, winget);
          writeAttempts++;
          ctx.recorder.seam('winget.install.write-denied', { args }, { status: 1, stderr: 'fixture: access denied writing rg.exe' });
          return { status: 1, stderr: 'fixture: access denied writing rg.exe' };
        } };
      const denied = JSON.parse(await doctor(writeDeniedDeps, '--fix', '--yes', '--json'));
      const deniedRg = denied.results.items.find((row: { id: string }) => row.id === 'rg');
      assert.equal(writeAttempts, 1);
      assert.equal(deniedRg?.result, 'failed');
      assert.match(deniedRg.reason, /access denied writing rg.exe/);
      assert.ok(!existsSync(rg));
      // Restart injection means a fresh doctor invocation and environment snapshot,
      // retaining only the simulated machine filesystem; no OS reboot is performed.
      const rebootEnv = { ...env };
      const rebootDeps: DoctorCliDeps = { ...deps, env: rebootEnv,
        onboardingDeps: { ...deps.onboardingDeps!, env: rebootEnv },
        runCommand: () => assert.fail('onboarding after restart must not install') };
      const afterReboot: OnboardingReport = JSON.parse(await doctor(rebootDeps, '--onboarding', '--json'));
      const rebootFix = JSON.parse(await doctor({ ...writeDeniedDeps, env: rebootEnv,
        onboardingDeps: { ...writeDeniedDeps.onboardingDeps!, env: rebootEnv } }, '--fix', '--json'));
      const rebootRg = afterReboot.tools.find(row => row.tool === 'rg') ?? null;
      const rebootReadinessRg = rebootFix.report.readiness.items.find((row: { id: string }) => row.id === 'rg');
      const rebootManualCount = rebootFix.plan.manual.length;
      assert.equal(rebootRg, null, 'onboarding tool list does not include an rg row');
      assert.equal(rebootReadinessRg.status, 'fixable');
      assert.equal(rebootManualCount, 0);
      assert.equal(writeAttempts, 1, 'restart observation must not execute winget');
      ctx.recorder.event('doctor.windows.write-denied-reboot', { writeAttempts, failure: deniedRg.result,
        onboardingRg: rebootRg, readinessRg: rebootReadinessRg, manualCount: rebootManualCount,
        restartModel: 'fresh-doctor-environment-snapshot', simulation: true });
      // Successful installer with no immediately visible binary must request a new shell,
      // then a simulated new shell discovers the binary without another install.
      const pendingDeps: DoctorCliDeps = { ...deps, runCommand: (cmd, args) => {
        assert.equal(cmd, winget);
        ctx.recorder.seam('winget.install', { args }, { status: 0, binaryVisible: false });
        return { status: 0, stderr: '' };
      } };
      const pending = JSON.parse(await doctor(pendingDeps, '--fix', '--yes', '--json'));
      const pendingRg = pending.results.items.find((row: { id: string }) => row.id === 'rg');
      assert.equal(pendingRg?.result, 'skipped');
      assert.equal(pendingRg.recheckInNewShell, true);
      mkdirSync(links, { recursive: true });
      // ps1-encoding: not-ps1 fixture rg.exe
      writeFileSync(rg, '', { mode: 0o755 });
      const restarted = JSON.parse(await doctor({ ...deps, runCommand: () => assert.fail('unexpected reinstall') }, '--fix', '--yes', '--json'));
      assert.ok(!restarted.results.items.some((row: { id: string }) => row.id === 'rg'));
      const restartedOnboarding: OnboardingReport = JSON.parse(await doctor(deps, '--onboarding', '--json'));
      const restartedRg = restartedOnboarding.tools.find(row => row.tool === 'rg') ?? null;
      assert.equal(restartedRg, null, 'installed rg is not an onboarding action row');
      const restartedFix = JSON.parse(await doctor(deps, '--fix', '--yes', '--json'));
      const manualCount = restartedFix.plan.manual.length;
      assert.equal(manualCount, 0);
      ctx.recorder.event('doctor.windows.winget-recheck', { failure: failedInstall.result, pending: pendingRg.result, recheckInNewShell: pendingRg.recheckInNewShell, newShellReinstalled: false, onboardingRg: restartedRg, manualCount, simulation: true });
      ctx.recorder.event('doctor.windows.tiers', { argv, optional: optional.length, installs });
      assert.deepEqual(fallback.plan.manual, []);
      assert.ok(fallback.plan.guidance.some((r: { id: string; evidence: string }) =>
        r.id === 'provider-decision' && r.evidence.includes('elanous login openai-codex')));
      const broken = runDoctor({ ...deps, commandExists: () => false,
        readiness: { ...readiness, nodeOnPath: false, pythonEnv: { status: 'fixable', evidence: 'broken venv' } } });
      assert.deepEqual(broken.requiredMissing, ['git']);
      assert.match(formatDoctorReport(broken), /node missing/);
      assert.match(formatDoctorReport(broken), /python-env: fixable/);
      for (const platform of ['darwin', 'linux'] as const) {
        const posix = await doctor({ ...deps, platform, onboardingDeps: { ...deps.onboardingDeps!, platform } }, '--onboarding');
        assert.doesNotMatch(posix, /선택 도구|Optional tools/);
      }
      const remaining = fix.split('\n').filter(line => /: manual\b|no install line/.test(line)).map(line => line.trim().split(':')[0]);
      assert.equal(remaining.length, 0, 'Windows --fix manual rows: ' + remaining.join(', '));
      assert.match(fix, /provider-decision: info .*elanous login openai-codex/);
      assert.match(fix, /(?:선택 도구|Optional tools) \(3\).*elanous doctor --fix --json$/);
      assert.doesNotMatch(fix, /(?:gh-auth|docker|claude-desktop): /);
      return { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
