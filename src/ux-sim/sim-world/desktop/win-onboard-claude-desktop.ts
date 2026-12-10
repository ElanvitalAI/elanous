// WIN-ONBOARD-CLAUDE-DESKTOP — Synthetic Windows/macOS Claude Desktop install trees through the doctor row.
import assert from 'node:assert/strict';
import { runDoctor } from '../../../cli/doctor-cli.js';
import { checkReadiness } from '../../../cli/doctor-readiness.js';
import {
  probeClaudeDesktop,
  type ClaudeDesktopProbeFs,
} from '../../../onboarding/claude-desktop-probe.js';
import type { SimWorldScenario } from '../types.js';

interface MemoryFsFixture {
  files?: Record<string, string>;
  dirs?: string[];
}

function createMemoryFs(fixture: MemoryFsFixture): ClaudeDesktopProbeFs {
  const files = new Map<string, string>(Object.entries(fixture.files ?? {}));
  const dirs = new Set<string>(fixture.dirs ?? []);
  const norm = (p: string) => p.replace(/[\\/]+$/, '');

  return {
    existsSync(path: string): boolean {
      const target = norm(path);
      return files.has(path) || files.has(target) || dirs.has(path) || dirs.has(target);
    },
    readFileSync(path: string): string {
      const val = files.get(path) ?? files.get(norm(path));
      if (val === undefined) throw new Error(`ENOENT: ${path}`);
      return val;
    },
    isDirectory(path: string): boolean {
      const target = norm(path);
      return dirs.has(path) || dirs.has(target);
    },
    readdirSync(path: string): string[] {
      const target = norm(path);
      const prefixFwd = `${target}/`;
      const prefixBack = `${target}\\`;
      const children = new Set<string>();
      for (const entry of [...dirs, ...files.keys()]) {
        if (entry.startsWith(prefixFwd) || entry.startsWith(prefixBack)) {
          const rest = entry.slice(target.length + 1);
          const first = rest.split(/[\\/]/)[0];
          if (first) children.add(first);
        }
      }
      return [...children];
    },
  };
}

const WIN_ENV = {
  USERPROFILE: 'C:\\Users\\student',
  LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local',
  APPDATA: 'C:\\Users\\student\\AppData\\Roaming',
  ProgramFiles: 'C:\\Program Files',
};

function findClaudeRow(report: ReturnType<typeof checkReadiness>) {
  const row = report.items.find((entry) => entry.id === 'claude-desktop');
  assert.ok(row, 'doctor readiness report must include claude-desktop row');
  return row;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-ONBOARD-CLAUDE-DESKTOP',
    title: 'Doctor detects Claude Desktop absent, never-launched, signed-in with MCP names, and unparsable config',
    async run(ctx) {
      // 1. Absent -> manual install guidance (winget / official installer)
      const absentDeps = {
        platform: 'win32' as const,
        home: 'C:\\Users\\student',
        env: WIN_ENV,
        fs: createMemoryFs({}),
        exec: () => ({ status: 1, stdout: '' }),
      };
      const absentProbe = probeClaudeDesktop(absentDeps);
      assert.equal(absentProbe.installed, false);
      assert.equal(absentProbe.flavor, 'none');
      assert.ok(absentProbe.human?.includes('winget install Anthropic.Claude'));
      const absentRow = findClaudeRow(checkReadiness({ claudeDesktop: absentDeps }));
      assert.equal(absentRow.status, 'manual');
      assert.equal(absentRow.evidence, 'not installed');
      assert.ok(absentRow.remedy?.includes('winget install Anthropic.Claude'));

      // 2. E1: EXE installed but never launched (no %APPDATA%\Claude) -> not-signed-in, one-line sign-in step
      const exePath = 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe';
      const neverLaunchedDeps = {
        platform: 'win32' as const,
        home: 'C:\\Users\\student',
        env: WIN_ENV,
        fs: createMemoryFs({ files: { [exePath]: '' } }),
        exec: () => ({ status: 0, stdout: '0.8.7\r\n' }),
      };
      const neverLaunchedProbe = probeClaudeDesktop(neverLaunchedDeps);
      assert.equal(neverLaunchedProbe.installed, true);
      assert.equal(neverLaunchedProbe.flavor, 'exe');
      assert.equal(neverLaunchedProbe.version, '0.8.7');
      assert.equal(neverLaunchedProbe.signedInEvidence, 'not-signed-in');
      const neverLaunchedRow = findClaudeRow(checkReadiness({ claudeDesktop: neverLaunchedDeps }));
      assert.equal(neverLaunchedRow.status, 'manual');
      assert.ok(neverLaunchedRow.evidence.includes('exe v0.8.7'));
      assert.ok(neverLaunchedRow.evidence.includes('sign-in not-signed-in'));
      assert.equal(neverLaunchedRow.remedy, 'Launch Claude Desktop and sign in to your account');

      // 3. Installed + signed-in + MCP servers by name only (plus leftover MSIX dir fallback to EXE)
      const pkgDir = 'C:\\Users\\student\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc';
      const exeUserDir = 'C:\\Users\\student\\AppData\\Roaming\\Claude';
      const exeConfig = `${exeUserDir}\\claude_desktop_config.json`;
      const signedInDeps = {
        platform: 'win32' as const,
        home: 'C:\\Users\\student',
        env: WIN_ENV,
        fs: createMemoryFs({
          dirs: ['C:\\Users\\student\\AppData\\Local\\Packages', pkgDir, exeUserDir],
          files: {
            [exePath]: '',
            [exeConfig]: JSON.stringify({
              mcpServers: {
                filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'], env: { WORKSPACE_ROOT: 'C:\\workspace' } },
                docs: { command: 'node', args: ['docs.js'] },
              },
            }),
            [`${exeUserDir}\\config.json`]: JSON.stringify({
              oauthAccount: { accountUuid: 'acct-sim-1', accessToken: 'never-leak-token' },
            }),
          },
        }),
        exec: (_cmd: string, args: readonly string[]) =>
          args.join(' ').includes('Get-AppxPackage')
            ? { status: 0, stdout: '' }
            : { status: 0, stdout: '0.8.9\r\n' },
      };
      const signedInProbe = probeClaudeDesktop(signedInDeps);
      assert.equal(signedInProbe.installed, true);
      assert.equal(signedInProbe.flavor, 'exe');
      assert.equal(signedInProbe.installPath, exePath);
      assert.equal(signedInProbe.version, '0.8.9');
      assert.equal(signedInProbe.signedInEvidence, 'signed-in');
      assert.equal(signedInProbe.plaintextKeyOnDisk, false);
      assert.deepEqual(signedInProbe.mcpServers, ['filesystem', 'docs']);
      const signedInRow = findClaudeRow(checkReadiness({ claudeDesktop: signedInDeps }));
      assert.equal(signedInRow.status, 'ok');
      assert.ok(signedInRow.evidence.includes(exePath));
      assert.ok(signedInRow.evidence.includes('mcp: filesystem, docs'));
      assert.equal(JSON.stringify(signedInRow).includes('never-leak'), false);

      // 4. E2: MCP config present but unparsable -> fixable with backup
      const brokenDeps = {
        platform: 'win32' as const,
        home: 'C:\\Users\\student',
        env: WIN_ENV,
        fs: createMemoryFs({
          dirs: [exeUserDir],
          files: {
            [exePath]: '',
            [exeConfig]: '{ "apiKey": "sk-ant-broken-leak", invalid',
          },
        }),
        exec: () => ({ status: 0, stdout: '0.8.9\r\n' }),
      };
      const brokenRow = findClaudeRow(checkReadiness({ claudeDesktop: brokenDeps }));
      assert.equal(brokenRow.status, 'fixable');
      assert.ok(brokenRow.evidence.includes('config unparsable'));
      assert.ok(brokenRow.remedy?.includes('back up'));
      assert.equal(JSON.stringify(brokenRow).includes('sk-ant-broken-leak'), false);

      // 5. MSIX data dir present + PowerShell timeout -> unmeasured (no false install prompt)
      const msixTimeoutDeps = {
        platform: 'win32' as const,
        home: 'C:\\Users\\student',
        env: WIN_ENV,
        fs: createMemoryFs({
          dirs: ['C:\\Users\\student\\AppData\\Local\\Packages', pkgDir],
        }),
        exec: () => ({ status: null, stdout: '', error: new Error('ETIMEDOUT') }),
      };
      const msixTimeoutProbe = probeClaudeDesktop(msixTimeoutDeps);
      assert.equal(msixTimeoutProbe.unmeasured, true);
      assert.equal(msixTimeoutProbe.signedInEvidence, 'unknown');
      assert.equal(msixTimeoutProbe.human, undefined);
      const msixTimeoutRow = findClaudeRow(checkReadiness({ claudeDesktop: msixTimeoutDeps }));
      assert.equal(msixTimeoutRow.status, 'unknown');
      assert.equal(msixTimeoutRow.evidence, 'msix lookup unmeasured');
      assert.equal(msixTimeoutRow.remedy, undefined);

      // 6. Real doctor entry point (runDoctor without injected readiness) emits claude-desktop row
      const cliReport = runDoctor({
        repositoryRoot: '/sim-repo',
        readFile: (path) => (path === '/sim-repo/.env.example' ? 'SIM_DUMMY_KEY=\n' : ''),
        exists: () => false,
        env: {} as NodeJS.ProcessEnv,
        userConfig: {} as never,
        fetchHealth: () => null,
        readInstallPrefix: () => null,
        codeRevision: () => undefined,
        probeHostEnvironment: () => null,
        claudeDesktop: signedInDeps,
      });
      const cliRow = cliReport.readiness?.items.find((entry) => entry.id === 'claude-desktop');
      assert.ok(cliRow, 'runDoctor must include claude-desktop row without injected readiness');
      assert.equal(cliRow.status, 'ok');
      assert.ok(cliRow.evidence.includes('mcp: filesystem, docs'));

      ctx.recorder.event('onboarding.claude-desktop.doctor', {
        absentStatus: absentRow.status,
        neverLaunchedStatus: neverLaunchedRow.status,
        signedInStatus: signedInRow.status,
        brokenStatus: brokenRow.status,
        mcpCount: signedInProbe.mcpServers.length,
      });
      return { ok: true };
    },
  },
  {
    id: 'WIN-ONBOARD-CLAUDE-DESKTOP-2',
    title: 'Instructor grant via MSIX 3P gateway and relay MCP reports metadata without leaking plaintext keys',
    async run(ctx) {
      const pkgDir = 'C:\\Users\\student\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc';
      const msixUserDir = `${pkgDir}\\LocalCache\\Roaming\\Claude`;
      const msixConfig = `${msixUserDir}\\claude_desktop_config.json`;
      const exeConfig = 'C:\\Users\\student\\AppData\\Roaming\\Claude\\claude_desktop_config.json';
      const exePath = 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe';

      const msixGatewayDeps = {
        platform: 'win32' as const,
        home: 'C:\\Users\\student',
        env: WIN_ENV,
        fs: createMemoryFs({
          dirs: [
            'C:\\Users\\student\\AppData\\Local\\Packages',
            pkgDir,
            msixUserDir,
            'C:\\Users\\student\\AppData\\Roaming\\Claude',
          ],
          files: {
            [exePath]: '',
            [exeConfig]: JSON.stringify({ mcpServers: { legacyOnly: { command: 'node' } } }),
            [msixConfig]: JSON.stringify({
              mcpServers: {
                'instructor-relay': {
                  command: 'node',
                  args: ['relay.js'],
                  env: { INSTRUCTOR_GRANT_TOKEN: '${INSTRUCTOR_GRANT_TOKEN}' },
                },
                filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
              },
              thirdPartyInference: {
                enabled: true,
                provider: 'anthropic-messages',
                baseUrl: 'https://gateway.classroom.internal:8443/v1/messages',
                apiKey: '${ANTHROPIC_API_KEY}',
              },
            }),
            [`${msixUserDir}\\account.json`]: JSON.stringify({ signedIn: true }),
          },
        }),
        exec: () => ({ status: 0, stdout: '0.9.2.0\r\n' }),
      };

      const probe = probeClaudeDesktop(msixGatewayDeps);
      assert.equal(probe.installed, true);
      assert.equal(probe.flavor, 'msix');
      assert.equal(probe.version, '0.9.2.0');
      assert.deepEqual(probe.configPaths, [msixConfig, exeConfig]);
      assert.equal(probe.activeConfigPath, msixConfig);
      assert.deepEqual(probe.mcpServers, ['instructor-relay', 'filesystem']);
      assert.deepEqual(probe.thirdParty, {
        configured: true,
        provider: 'anthropic-messages',
        baseUrlHost: 'gateway.classroom.internal:8443',
      });
      assert.equal(probe.plaintextKeyOnDisk, false);
      assert.deepEqual(probe.plaintextKeySources, []);
      assert.equal(probe.signedInEvidence, 'signed-in');

      const row = findClaudeRow(checkReadiness({ claudeDesktop: msixGatewayDeps }));
      assert.equal(row.status, 'ok');
      assert.ok(row.evidence.includes('msix v0.9.2.0'));
      assert.ok(row.evidence.includes(pkgDir));
      assert.ok(row.evidence.includes('mcp: instructor-relay, filesystem'));
      assert.ok(row.evidence.includes('3p: anthropic-messages @ gateway.classroom.internal:8443'));

      // Plaintext key on disk in relay/3P config must be flagged as fixable and never emitted.
      const leakyGatewayDeps = {
        platform: 'win32' as const,
        home: 'C:\\Users\\student',
        env: WIN_ENV,
        fs: createMemoryFs({
          dirs: [
            'C:\\Users\\student\\AppData\\Local\\Packages',
            pkgDir,
            msixUserDir,
          ],
          files: {
            [msixConfig]: JSON.stringify({
              mcpServers: {
                'instructor-relay': {
                  command: 'node',
                  args: ['relay.js'],
                  env: { INSTRUCTOR_GRANT_TOKEN: 'sk-ant-grant-secret-plaintext' },
                },
              },
              thirdPartyInference: {
                enabled: true,
                provider: 'anthropic-messages',
                baseUrl: 'https://user:pass@gateway.classroom.internal:8443/v1/messages?token=query-secret',
                apiKey: 'sk-ant-api03-gateway-secret',
                bearerToken: 'bearer-grant-secret',
              },
            }),
            [`${msixUserDir}\\account.json`]: JSON.stringify({ signedIn: true }),
          },
        }),
        exec: () => ({ status: 0, stdout: '0.9.2.0\r\n' }),
      };

      const leakyProbe = probeClaudeDesktop(leakyGatewayDeps);
      assert.equal(leakyProbe.plaintextKeyOnDisk, true);
      assert.equal(leakyProbe.fixable, true);
      assert.ok(leakyProbe.plaintextKeySources.includes('mcpServers.instructor-relay.env.INSTRUCTOR_GRANT_TOKEN'));
      assert.ok(leakyProbe.plaintextKeySources.includes('thirdPartyInference.apiKey'));
      assert.ok(leakyProbe.plaintextKeySources.includes('thirdPartyInference.bearerToken'));
      assert.ok(leakyProbe.plaintextKeySources.includes('thirdPartyInference.baseUrl(userinfo)'));
      assert.ok(leakyProbe.plaintextKeySources.includes('thirdPartyInference.baseUrl?token'));

      const leakyRow = findClaudeRow(checkReadiness({ claudeDesktop: leakyGatewayDeps }));
      assert.equal(leakyRow.status, 'fixable');
      assert.ok(leakyRow.evidence.includes('plaintext key on disk'));

      const serialized = JSON.stringify({ probe, row, leakyProbe, leakyRow });
      for (const secret of [
        'sk-ant-grant-secret-plaintext',
        'sk-ant-api03-gateway-secret',
        'bearer-grant-secret',
        'user:pass',
        'query-secret',
      ]) {
        assert.equal(serialized.includes(secret), false, `must never emit secret: ${secret}`);
      }

      ctx.recorder.event('onboarding.claude-desktop.instructor-grant', {
        flavor: probe.flavor,
        thirdPartyConfigured: probe.thirdParty.configured,
        thirdPartyHost: probe.thirdParty.baseUrlHost,
        mcpServers: probe.mcpServers,
      });
      return { ok: true };
    },
  },
];
