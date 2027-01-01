import { doctorCodexPolicy } from '../../../cli/doctor-static-tools.js';
// DOCTOR-CLAUDE-DESKTOP-OPTIONAL — Claude Desktop row of the doctor is optional on macOS and Linux too
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand, type DoctorCliDeps } from '../../../cli/doctor-cli.js';
import type { ReadinessDeps } from '../../../cli/doctor-readiness.js';
import type { ClaudeDesktopProbeFs } from '../../../onboarding/claude-desktop-probe.js';
import type { SimWorldScenario } from '../types.js';

async function runDoctorCli(deps: DoctorCliDeps, ...args: string[]): Promise<{ out: string; exitCode: number }> {
  const lines: string[] = [];
  let exitCode = 0;
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    ...deps,
    out: { log: (line) => { lines.push(line); } },
    err: { error: (message) => assert.fail(`unexpected doctor stderr: ${message}`) },
    setExitCode: (code) => { exitCode = code; },
  });
  await program.parseAsync(['doctor', ...args], { from: 'user' });
  return { out: lines.join('\n'), exitCode };
}

function createDiskFs(root: string): ClaudeDesktopProbeFs {
  return {
    existsSync: (p) => existsSync(p.startsWith(root) ? p : join(root, p)),
    readFileSync: (p, enc) => readFileSync(p.startsWith(root) ? p : join(root, p), enc),
    readdirSync: () => [],
    isDirectory: () => false,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DOCTOR-CLAUDE-DESKTOP-OPTIONAL',
    title: 'Claude Desktop row of the doctor is optional on macOS and Linux too',
    async run(ctx) {
      const repo = join(ctx.universeRoot, 'repo');
      const home = join(ctx.universeRoot, 'home');
      mkdirSync(join(repo, 'catalog'), { recursive: true });
      mkdirSync(home, { recursive: true });
      writeFileSync(join(repo, '.env.example'), 'OPENAI_API_KEY=\n');
      writeFileSync(join(repo, 'catalog', 'resources.yaml'), 'resources:\n  - env: [OPENAI_API_KEY]\n    required_for: [llm]\n');
      writeFileSync(join(repo, 'catalog', 'external-commands.yaml'), 'commands:\n  - name: git\n    tier: required\n  - name: python3\n    tier: required\n  - name: node\n    tier: required\n');

      const baseReadiness = (platform: 'darwin' | 'linux'): ReadinessDeps => ({
        platform,
        provider: 'openai-codex',
        usableLlm: { usable: true, via: 'login', why: 'auth profile' },
        ghOnPath: true,
        ghAuthStatus: 0,
        ghVersion: '2.85.0',
        rgOnPath: true,
        codexOnPath: true,
        codexVersion: doctorCodexPolicy().version,
        nodeOnPath: true,
        installPrefix: null,
        elanousOnPath: join(home, 'bin', 'eln'),
        health: null,
        codeRevision: null,
        bunVersion: '1.4.2',
        bunPin: '1.4.2',
        tmpdirSameFsAsBunCache: true,
        serviceFile: null,
        buildToolchain: { make: true, cxx20: true },
        pythonEnv: { status: 'ok', evidence: 'Python ready' },
        nodePty: 'found',
        substrate: null,
        docker: null,
        kubernetes: null,
        memory: null,
      });

      const makeDeps = (platform: 'darwin' | 'linux', claudeDesktop: ReadinessDeps['claudeDesktop']): DoctorCliDeps => ({
        repositoryRoot: repo,
        home,
        env: { NODE_ENV: 'test', HOME: home, PATH: join(home, 'bin'), OPENAI_API_KEY: 'sk-test-1234' },
        commandExists: () => true,
        readFile: (p) => readFileSync(p, 'utf8'),
        exists: (p) => existsSync(p),
        probeSubscriptionBrains: async () => [],
        probeNodeLts: async () => ({ installed: '22.14.0', latestLts: { version: '22.14.0', major: 22, codename: 'Jod' }, minimumMajor: 20, outdated: false, install: null }),
        gitInteractive: false,
        readiness: {
          ...baseReadiness(platform),
          claudeDesktop,
        },
      });

      // C1 & U1: Fresh macOS and Linux without Claude Desktop -> folded into optional tools, excluded from To-do
      for (const platform of ['darwin', 'linux'] as const) {
        const absentDeps = makeDeps(platform, {
          platform,
          home,
          env: { HOME: home },
          fs: {
            existsSync: () => false,
            readFileSync: () => { throw new Error('ENOENT'); },
            readdirSync: () => [],
            isDirectory: () => false,
          },
          exec: () => ({ status: 1, stdout: '' }),
        });

        const plain = await runDoctorCli(absentDeps);
        assert.equal(plain.exitCode, 0);
        assert.doesNotMatch(plain.out, /claude-desktop:/);
        assert.doesNotMatch(plain.out, /To do \(/);
        assert.match(plain.out, /Nothing to do\./);
        assert.match(plain.out, /(?:선택 도구|Optional tools) \(1\).*elanous doctor --json/);

        const jsonRes = await runDoctorCli(absentDeps, '--json');
        assert.equal(jsonRes.exitCode, 0);
        const parsed = JSON.parse(jsonRes.out) as { readiness: { items: Array<{ id: string; status: string; tier?: string; guide?: string }> } };
        const claudeRow = parsed.readiness.items.find((i) => i.id === 'claude-desktop');
        assert.equal(claudeRow?.status, 'manual');
        assert.equal(claudeRow?.tier, 'optional');
        assert.equal(claudeRow?.guide, 'https://claude.ai/download');
        assert.equal(parsed.readiness.items.find((i) => i.id === 'python-env')?.tier, undefined);

        const fixJson = await runDoctorCli(absentDeps, '--fix', '--json');
        const fixedReport = JSON.parse(fixJson.out) as { report: { readiness: { items: Array<{ id: string; status: string; tier?: string }> } } };
        assert.equal(fixedReport.report.readiness.items.find((i) => i.id === 'claude-desktop')?.status, 'manual');
        assert.equal(fixedReport.report.readiness.items.find((i) => i.id === 'claude-desktop')?.tier, 'optional');

        const fixRes = await runDoctorCli(absentDeps, '--fix');
        assert.equal(fixRes.exitCode, 0);
        assert.doesNotMatch(fixRes.out, /claude-desktop: manual/);
        assert.doesNotMatch(fixRes.out, /To do \(/);
        assert.match(fixRes.out, /(?:선택 도구|Optional tools) \(1\).*elanous doctor --fix --json/);
      }

      // E1: Claude Desktop installed on darwin with unparsable config -> still a visible warning row, --json carries tier
      const macRoot = join(ctx.universeRoot, 'mac-broken');
      const appDir = join(macRoot, 'Applications', 'Claude.app');
      const userDataDir = join(macRoot, 'home', 'Library', 'Application Support', 'Claude');
      const cfgPath = join(userDataDir, 'claude_desktop_config.json');
      mkdirSync(join(appDir, 'Contents'), { recursive: true });
      mkdirSync(userDataDir, { recursive: true });
      writeFileSync(join(appDir, 'Contents', 'Info.plist'), '<plist><dict><key>CFBundleShortVersionString</key><string>0.9.5</string></dict></plist>');
      writeFileSync(cfgPath, '{ "apiKey": "sk-ant-broken", not valid json');

      const brokenDeps = makeDeps('darwin', {
        platform: 'darwin',
        home: join(macRoot, 'home'),
        env: { HOME: join(macRoot, 'home') },
        fs: createDiskFs(macRoot),
        exec: () => ({ status: 1, stdout: '' }),
      });

      const brokenPlain = await runDoctorCli(brokenDeps);
      assert.match(brokenPlain.out, /claude-desktop: fixable .*config unparsable/);
      assert.doesNotMatch(brokenPlain.out, /sk-ant-broken/);
      assert.doesNotMatch(brokenPlain.out, /(?:선택 도구|Optional tools)/);

      const brokenJson = await runDoctorCli(brokenDeps, '--json');
      const brokenParsed = JSON.parse(brokenJson.out) as { readiness: { items: Array<{ id: string; status: string; tier?: string }> } };
      const brokenRow = brokenParsed.readiness.items.find((i) => i.id === 'claude-desktop');
      assert.equal(brokenRow?.status, 'fixable');
      assert.equal(brokenRow?.tier, 'optional');

      // E1 (required rows unchanged) + unread/unmeasured (`claudeDesktop: null`) stays visible unknown
      const requiredBrokenDeps: DoctorCliDeps = {
        ...makeDeps('darwin', null),
        commandExists: (name) => name !== 'git',
        readiness: {
          ...baseReadiness('darwin'),
          nodeOnPath: false,
          pythonEnv: { status: 'fixable', evidence: 'broken venv', remedy: 'elanous doctor --fix --yes' },
          claudeDesktop: null,
        },
      };
      const reqPlain = await runDoctorCli(requiredBrokenDeps);
      assert.equal(reqPlain.exitCode, 1);
      assert.match(reqPlain.out, /claude-desktop: unknown — Claude Desktop was not measured/);
      assert.match(reqPlain.out, /python-env: fixable/);
      assert.match(reqPlain.out, /harness-tools: manual — codex requires node \(node missing\)/);
      assert.match(reqPlain.out, /git: missing \(required\)/);
      assert.match(reqPlain.out, /To do \(2\): harness-tools, python-env/);

      ctx.recorder.event('doctor.claude_desktop.optional', { platforms: ['darwin', 'linux'], unparsableVisible: true });
      return { ok: true };
    },
  },
];
