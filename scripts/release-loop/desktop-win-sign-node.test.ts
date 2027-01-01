import { describe, expect, test } from 'bun:test';
import { fakeScp } from './desktop-win-sign-scp.fixture.js';
import { Command } from 'commander';
import { registerDecisionsCommands } from '../../src/cli/decisions-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../src/elanous-config-dir.js';
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { signFixtureRoot } from '../../src/ux-sim/sim-world/release/desktop-win-sign-rail.js';
import { join, win32 } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ResourceFacts } from '../../src/kit/resource-facts/types.js';
import { loadFeedPolicy } from './desktop-feed-publish.js';
import { FeedKeyMismatch, readWindowsFeedKey, runWindowsFeedNode, stageWindowsFeed, stageWindowsFeedWithKey, systemCaBundle } from './desktop-win-feed-stage.js';
import { fixtureFeedKey } from './desktop-win-feed-key.fixture.js';
import type { GraphContext } from './node-verdict.js';
import {
  buildRemoteCleanupCommand,
  buildRemoteServiceStartCommand,
  buildRemoteResumeCommand,
  buildRemoteExtractCommand,
  buildRemotePreflightCommand,
  buildRemotePrepCommand,
  buildRemoteSignCommand,
  capOutputBytes,
  clampWindowsSignPolicy,
  decodePowerShellCommand,
  encodePowerShellCommand,
  encodeSecretsAsBase64Lines,
  isDisposableSigningHost,
  maskSensitiveOutput,
  parseLogonChildCleanup,
  parseLogonChildOrphanSweep,
  parsePreflightReport,
  parseSecretEnvExports,
  resolveDesktopUploadPlan,
  readServiceTrial,
  runDesktopWinSign,
  selectWindowsSigningHost,
  sshArgs,
  validateReleaseGraphAgainstSchema,
  windowsSignPolicy,
  type WinSignCommandRunner,
} from './desktop-win-sign-node.js';
import { readGraphFile } from '../../src/graph-v2/graph-document.js';

test('win32 long TEMP keeps signing scratch below MAX_PATH outside the nested universe', () => {
  const temp = win32.join('C:/Users', 'u'.repeat(80), 'AppData/Local/Temp');
  const root = signFixtureRoot(temp, prefix => prefix + 'ABCDEF');
  expect(win32.dirname(root)).toBe(temp);
  const scratch = win32.join(root, 'case4d-dpapi-cleanup-failed-warn/prepared/desktop-run/win-sign-scratch-XXXXXX');
  expect(scratch.length).toBeLessThan(260); // 출처: 내부 문서 `WINDOWS-NATIVE` §6.5 Win32 MAX_PATH
  expect(scratch).not.toContain('.universe');
});

test('fake scp writes Windows drive destinations and skips remote uploads', () => {
  const local: string[] = [];
  for (const dst of ['C:\\tmp\\x.exe', 'd:/tmp/y.exe', 'host:C:/remote/x.exe', 'user@host:/tmp/x.exe']) {
    fakeScp(dst, 'signed', path => { local.push(String(path)); });
  }
  expect(local).toEqual(['C:\\tmp\\x.exe', 'd:/tmp/y.exe']);
});

const REAL_PWSH_TIMEOUT_MS = 60_000;
const IS_WINDOWS = process.platform === 'win32';
const HAS_PWSH = spawnSync('pwsh', ['--version'], { encoding: 'utf8' }).status === 0;
function adminSkipReason(elevated: boolean, canCreate: boolean) {
  if (!elevated) return '관리자 필요 (Administrator)';
  if (!canCreate) return '관리자 필요 (New-LocalUser 권한 없음)';
  return undefined;
}

test('Windows signing integration skips only with an explicit admin reason', () => {
  expect(adminSkipReason(false, true)).toBe('관리자 필요 (Administrator)');
  expect(adminSkipReason(true, false)).toBe('관리자 필요 (New-LocalUser 권한 없음)');
  expect(adminSkipReason(true, true)).toBeUndefined();
});

// ssh 세션 0에서 CreateProcessWithLogonW 임시 계정 시험은 환경 한계 · 운영 도달 불가: disposable 태그 호스트 0 · DPAPI 없을 때만 · 실사용 증명 = 0.4.18 칸 WIN-SIGN-LOGON-CHILD-SESSION-PROOF
const adminProbe = IS_WINDOWS && HAS_PWSH ? spawnSync(
  'pwsh',
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `$ErrorActionPreference = 'Stop'
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ([System.Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { 'session0' }
    elseif (-not $admin) { 'standard' }
    elseif (Get-Command New-LocalUser -ErrorAction SilentlyContinue) { 'admin' }
    else { 'unavailable' }`,
  ],
  { encoding: 'utf8', timeout: REAL_PWSH_TIMEOUT_MS },
) : undefined;
const role = adminProbe?.stdout.trim();
if (adminProbe && (adminProbe.status !== 0 || !role || !['session0', 'standard', 'admin', 'unavailable'].includes(role))) {
  throw new Error('Windows signing Administrator probe failed');
}
const adminSkip = role === 'session0'
  ? 'Windows 세션 0 (SSH/서비스)에서는 대화형 데스크톱이 없어 CreateProcessWithLogonW 시험 불가'
  : adminSkipReason(role !== 'standard', role === 'admin');

if (!HAS_PWSH) {
  console.info('[skip] real pwsh tests skipped: pwsh is not installed on this host');
} else if (!IS_WINDOWS) {
  console.info('[skip] Windows-only pwsh tests (Job Object tree-kill / ephemeral local account) skipped: non-Windows host');
} else if (adminSkip) {
  console.info(`[skip] ephemeral account (1b only · tree-kill test 2 runs without admin): ${adminSkip}`);
}

function decodeSshScript(args: readonly string[]): string {
  const idx = args.indexOf('-EncodedCommand');
  if (idx < 0 || !args[idx + 1]) {
    throw new Error(`Expected pwsh -EncodedCommand in ssh args: ${args.join(' ')}`);
  }
  expect(args).toContain('pwsh');
  expect(args).toContain('-NoProfile');
  expect(args).toContain('-NonInteractive');
  return decodePowerShellCommand(args[idx + 1]!);
}

const FAKE_SECRETS: Record<string, string> = {
  AZURE_TENANT_ID: 'fake-tenant-sentinel-9f1a',
  AZURE_CLIENT_ID: 'fake-client-sentinel-7c2b',
  AZURE_CLIENT_SECRET: 'fake-secret-sentinel-X9!q#4z',
  ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://fake-region.codesigning.azure.net/',
  ELANOUS_WINDOWS_SIGNING_ACCOUNT: 'fake-sign-acct-sentinel',
  ELANOUS_WINDOWS_SIGNING_PROFILE: 'fake-sign-prof-sentinel',
  ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Fake Publisher Sentinel Inc.',
};

function secretEnvStdout(secrets: Record<string, string>): string {
  return Object.entries(secrets)
    .map(([k, v]) => `export ${k}='${v.replace(/'/g, "'\\''")}'`)
    .join('\n') + '\n';
}

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function makeFacts(hosts: ResourceFacts['hosts']): ResourceFacts {
  return { hosts, source: 'test-fixture', loadedAt: '2026-12-16T00:00:00.000Z' } as unknown as ResourceFacts;
}

/** Synthetic vault behind `eln secret desktop-update-key` (lookup · sign): the stage never sees the private key text it signs with. */
function feedKeyVault(privatePem: string) {
  const key = createPrivateKey(privatePem);
  const spki = createPublicKey(key).export({ type: 'spki', format: 'der' });
  const kid = createHash('sha256').update(spki).digest('hex');
  const secretId = 'desktop-update-signing-' + kid;
  return {
    trustedKeys: [{ kid, spki: spki.toString('base64') }],
    run(args: string[], input?: string) {
      if (args.includes('--lookup')) {
        return { status: 0, stderr: '', stdout: JSON.stringify({ secretId, publicKey: createPublicKey(key).export({ type: 'spki', format: 'pem' }), manifest: { kid }, verified: true }) };
      }
      return { status: 0, stderr: '', stdout: JSON.stringify({ kid, signature: edSign(null, Buffer.from(input!), key).toString('base64') }) };
    },
  };
}

function createFixture(root: string, version = '0.4.17') {
  const commit = 'b'.repeat(40);
  const prepared = join(root, 'prepared');
  const distDir = join(prepared, 'dist');
  const work = join(prepared, 'desktop-work');
  const assetsDir = join(work, 'assets');
  mkdirSync(distDir, { recursive: true });
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(distDir, 'elanous.tgz'), 'fake-cli-tgz');
  writeFileSync(join(prepared, 'release.json'), JSON.stringify({
    version,
    tag: `v${version}`,
    sourceCommit: commit,
    distDir,
    publicRepo: 'example/elanous',
  }));
  const dmgName = `Elanous-${version}-arm64.dmg`;
  const exeName = `Elanous-${version}-windows-x64-setup.exe`;
  const noticeName = 'Desktop-installation.txt';
  const dmgBytes = `unsigned-dmg-${version}`;
  const unsignedExeBytes = `unsigned-exe-${version}`;
  const unsignedNotice = 'Windows: the installer has no Authenticode signature and Windows may show a SmartScreen warning.\n';
  writeFileSync(join(assetsDir, dmgName), dmgBytes);
  writeFileSync(join(assetsDir, exeName), unsignedExeBytes);
  writeFileSync(join(assetsDir, noticeName), unsignedNotice);

  const buildAssets = [
    { name: dmgName, sha256: sha256Hex(dmgBytes) },
    { name: exeName, sha256: sha256Hex(unsignedExeBytes) },
    { name: noticeName, sha256: sha256Hex(unsignedNotice) },
  ];

  const context: GraphContext = {
    graphId: 'release-loop',
    nodeId: 'desktop-win-sign',
    runId: 'run-win-sign-test-1',
    input: { version, previousVersion: '0.4.16' },
    outputs: {
      'cut-branch': { commit },
      prepare: { outcome: 'ok', out: prepared, commit },
      verify: { outcome: 'ok' },
      'desktop-build': {
        outcome: 'ok',
        verdict: 'pass',
        version,
        commit,
        assetsDir,
        assets: buildAssets,
        signing: 'mac-ad-hoc/windows-unsigned',
      },
    },
  };

  return { commit, prepared, assetsDir, dmgName, exeName, noticeName, unsignedExeBytes, unsignedNotice, buildAssets, context };
}

function collectAllTextUnder(dir: string): string {
  const chunks: string[] = [];
  const walk = (p: string) => {
    for (const entry of readdirSync(p, { withFileTypes: true })) {
      const full = join(p, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) chunks.push(readFileSync(full, 'utf8'));
    }
  };
  if (existsSync(dir)) walk(dir);
  return chunks.join('\n');
}

describe('DESKTOP-WIN-SIGN-RAIL policy, graph schema, and helpers', () => {
  test('service start builds and smokes the packaged Windows service', () => {
    const command = buildRemoteServiceStartCommand('C:\\sign\\run', 'elanous.tgz');
    expect(command).toContain('scripts/release-loop/win-service-trial.ts');
    expect(command).not.toContain('buildTree'); // built for a Mac: its tar call is longer than Windows allows (1 January)
    expect(command).toContain('elanous.tgz');
    expect(command).not.toContain('first-window');
  });
  test('only «prepared, and it did not answer» is a word about the service; everything else names its error and holds nothing', () => {
    const line = (row: object) => `680 packages installed\r\n${JSON.stringify({ event: 'windows.service.trial', ...row })}\r\n`;
    expect(readServiceTrial({ status: 0, stdout: line({ prepared: true, ok: true }), stderr: '' })).toEqual({ prepared: true, ok: true, reason: '' });
    expect(readServiceTrial({ status: 1, stdout: line({ prepared: true, ok: false, reason: 'ended' }), stderr: 'x' })).toEqual({ prepared: true, ok: false, reason: 'ended' });
    expect(readServiceTrial({ status: 1, stdout: line({ prepared: false, ok: true, reason: 'no room' }), stderr: '' })).toEqual({ prepared: false, ok: false, reason: 'no room' });
    const cut = readServiceTrial({ status: null, stdout: 'installed elanous with binaries\n'.repeat(60), stderr: 'error: packing failed (exit signal)' });
    expect([cut.prepared, cut.ok, cut.reason.endsWith('error: packing failed (exit signal)')]).toEqual([false, false, true]);
  });
  test('policy windows_sign defines host_role (no host literals), 7 secret names, and clamps timeouts', () => {
    const policy = windowsSignPolicy();
    expect(policy.host_role).toBe('role:win-sign');
    expect(policy.secret_names).toEqual([
      'AZURE_TENANT_ID',
      'AZURE_CLIENT_ID',
      'AZURE_CLIENT_SECRET',
      'ELANOUS_WINDOWS_SIGNING_ENDPOINT',
      'ELANOUS_WINDOWS_SIGNING_ACCOUNT',
      'ELANOUS_WINDOWS_SIGNING_PROFILE',
      'ELANOUS_WINDOWS_SIGNING_PUBLISHER',
    ]);
    expect(policy.on_failure).toBe('skip_windows');
    expect(policy.preflight_script).toBe('apps/desktop/build/win-sign-logon-preflight.ps1');
    expect(policy.notice_signed).toContain('Authenticode');
    expect(policy.remote_root.length).toBeGreaterThan(0);

    const preflightCmd = buildRemotePreflightCommand('C:\\elanous-win-sign\\run-1', policy.preflight_script);
    expect(preflightCmd).toContain('apps/desktop/build/win-sign-logon-preflight.ps1');
    expect(preflightCmd).toContain('-File $preflight');
    expect(preflightCmd).toContain('exit $LASTEXITCODE');
    expect(preflightCmd).not.toContain('$preflight -Json');
    expect(preflightCmd).toContain('logonType');
    expect(preflightCmd).toContain('next');
    expect(parsePreflightReport('{"dpapi":true,"logonType":"interactive","next":"direct"}')).toEqual({
      dpapi: true,
      logonType: 'interactive',
      next: 'direct',
    });
    expect(parsePreflightReport('{"dpapi":false,"logonType":"network","next":"logon-child"}')).toEqual({
      dpapi: false,
      logonType: 'network',
      next: 'logon-child',
    });

    const clampedLow = clampWindowsSignPolicy({
      ...policy,
      build_timeout_ms: 1,
      command_timeout_ms: 1,
      transfer_timeout_ms: 1,
      temp_password_length: 2,
      child_max_output_bytes: 1,
      pipe_drain_timeout_ms: 1,
    });
    expect(clampedLow.build_timeout_ms).toBe(60_000);
    expect(clampedLow.command_timeout_ms).toBe(5_000);
    expect(clampedLow.transfer_timeout_ms).toBe(10_000);
    expect(clampedLow.temp_password_length).toBe(16);
    expect(clampedLow.child_max_output_bytes).toBe(4_096);
    expect(clampedLow.pipe_drain_timeout_ms).toBe(500);

    const clampedHigh = clampWindowsSignPolicy({
      ...policy,
      build_timeout_ms: 999_999_999,
      command_timeout_ms: 999_999_999,
      transfer_timeout_ms: 999_999_999,
      temp_password_length: 999,
      child_max_output_bytes: 999_999_999,
      pipe_drain_timeout_ms: 999_999_999,
    });
    expect(clampedHigh.build_timeout_ms).toBe(7_200_000);
    expect(clampedHigh.command_timeout_ms).toBe(600_000);
    expect(clampedHigh.transfer_timeout_ms).toBe(1_800_000);
    expect(clampedHigh.temp_password_length).toBe(64);
    expect(clampedHigh.child_max_output_bytes).toBe(16_777_216);
    expect(clampedHigh.pipe_drain_timeout_ms).toBe(30_000);
  });

  test('release-loop.yaml wires desktop-win-sign and approve-win-signed-upload and passes release-graph.schema.yaml', () => {
    const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
    const schemaPath = join(import.meta.dir, '../../graphs/release/release-graph.schema.yaml');
    const bindingsPath = join(import.meta.dir, '../../graphs/release/node-command-bindings.json');
    const check = validateReleaseGraphAgainstSchema(graphPath, schemaPath);
    expect(check.ok).toBe(true);
    expect(check.errors).toEqual([]);

    const graph = readGraphFile(graphPath) as {
      nodes: Array<{ node_id: string; kind: string; recipe?: string }>;
      edges: Array<{ from: string; map?: Record<string, string> }>;
    };
    expect(graph.nodes.find((n) => n.node_id === 'desktop-win-sign')).toMatchObject({
      kind: 'gate',
      recipe: 'cmd:desktop-win-sign',
    });
    expect(graph.nodes.find((n) => n.node_id === 'approve-win-signed-upload')).toMatchObject({
      kind: 'hitl',
      recipe: 'approval:win-signed-upload',
    });
    expect(graph.edges.find((e) => e.from === 'desktop-build')?.map).toMatchObject({
      ok: 'desktop-win-sign',
      fail: 'traffic-failed-restore',
      error: 'desktop-win-sign',
    });
    expect(graph.edges.find((e) => e.from === 'desktop-win-sign')?.map).toMatchObject({
      ok: 'desktop-win-feed-stage',
      partial: 'desktop-assets-upload',
      fail: 'desktop-assets-upload',
      error: 'desktop-assets-upload',
    });
    expect(graph.edges.find(e => e.from === 'desktop-win-verdict')?.map).toEqual({ ok: 'done', fail: 'failed', error: 'failed' });
    expect(graph.edges.find(e => e.from === 'desktop-win-feed-stage')?.map).toEqual({
      ok: 'desktop-feed-publish', partial: 'approve-win-signed-upload', fail: 'approve-win-signed-upload', error: 'approve-win-signed-upload',
    });
    expect(graph.edges.find(e => e.from === 'desktop-feed-publish')?.map?.ok).toBe('approve-win-signed-upload');
    expect(graph.edges.find((e) => e.from === 'approve-win-signed-upload')?.map).toMatchObject({
      ok: 'desktop-assets-upload',
      fail: 'desktop-assets-upload',
      error: 'desktop-assets-upload',
    });

    const bindings = JSON.parse(readFileSync(bindingsPath, 'utf8')) as Record<string, { recipe: string; command?: string }>;
    expect(bindings['desktop-win-sign']).toEqual({
      recipe: 'cmd:desktop-win-sign',
      command: 'bun scripts/release-loop/desktop-win-sign-node.ts',
    });
    expect(bindings['approve-win-signed-upload']).toEqual({
      recipe: 'approval:win-signed-upload',
    });
  });

  test('parseSecretEnvExports + encodeSecretsAsBase64Lines + maskSensitiveOutput hide secrets and endpoint host', () => {
    const parsed = parseSecretEnvExports(secretEnvStdout(FAKE_SECRETS), Object.keys(FAKE_SECRETS));
    expect(parsed).toEqual(FAKE_SECRETS);
    const b64 = encodeSecretsAsBase64Lines(parsed, Object.keys(FAKE_SECRETS));
    const lines = b64.trim().split('\n');
    expect(lines).toHaveLength(7);
    expect(lines[0]).toBe(`AZURE_TENANT_ID=${Buffer.from(FAKE_SECRETS.AZURE_TENANT_ID, 'utf8').toString('base64')}`);

    const noisy = `Signing via https://fake-region.codesigning.azure.net/ secret=${FAKE_SECRETS.AZURE_CLIENT_SECRET} b64=${Buffer.from(FAKE_SECRETS.AZURE_CLIENT_SECRET, 'utf8').toString('base64')}`;
    const masked = maskSensitiveOutput(noisy, FAKE_SECRETS);
    expect(masked).not.toContain(FAKE_SECRETS.AZURE_CLIENT_SECRET);
    expect(masked).not.toContain(Buffer.from(FAKE_SECRETS.AZURE_CLIENT_SECRET, 'utf8').toString('base64'));
    expect(masked).not.toContain('fake-region.codesigning.azure.net');
    expect(masked).toContain('[REDACTED]');
    expect(masked).toContain('[REDACTED_ENDPOINT]');
  });

  test('selectWindowsSigningHost picks active ready host by role and returns null when none healthy', () => {
    const healthy = makeFacts([
      { host: 'synth-win-down', roles: [], tags: ['role:win-sign', 'os:windows'], health: 'unhealthy', state: 'active', registryHealth: 'down', source: 'test' } as never,
      { host: 'synth-win-ok', roles: [], tags: ['role:win-sign', 'os:windows'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
    ]);
    expect(selectWindowsSigningHost('role:win-sign', healthy)).toBe('synth-win-ok');

    const none = makeFacts([
      { host: 'synth-win-down', roles: [], tags: ['role:win-sign', 'os:windows'], health: 'unhealthy', state: 'active', registryHealth: 'down', source: 'test' } as never,
    ]);
    expect(selectWindowsSigningHost('role:win-sign', none)).toBeNull();
  });

  test('win-sign-logon-child.ps1 uses ephemeral per-run local account (never Set-LocalUser on $env:USERNAME), env-block logon child, and finally account+profile deletion', () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    expect(ps1).toContain('RandomNumberGenerator');
    expect(ps1).toContain('CreateProcessWithLogonW');
    expect(ps1).toContain('New-LocalUser');
    expect(ps1).toContain('Remove-LocalUser');
    expect(ps1).toContain('Win32_UserProfile');
    expect(ps1).toContain('finally');
    expect(ps1).toContain('[Console]::In');
    expect(ps1).not.toContain('Set-LocalUser');
    expect(ps1).not.toMatch(/Set-LocalUser\s+-Name\s+\$env:USERNAME/i);
    expect(ps1).not.toMatch(/Write-(?:Host|Output)\s+.*(?:TempPassword|RotatePassword|Secret)/i);
  });
});

describe('DESKTOP-WIN-SIGN-RAIL node execution paths', () => {
  test('happy path: signs on ledger host via stdin-only secrets, verifies, stages signed assets, cleans remote, and leaks 0 secrets', async () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-ok-'));
    try {
      const fx = createFixture(root);
      const signedBytes = 'SIGNED-AUTHENTICODE-EXE-BYTES-0.4.17';
      const signedSha = sha256Hex(signedBytes);
      const calls: Array<{ program: string; args: string[]; input?: string }> = [];
      let cleanedRemote = false;

      const runner: WinSignCommandRunner = (program, args, _cwd, _timeoutMs, input) => {
        calls.push({ program, args: [...args], input });
        if (program === 'eln' && args[0] === 'secret' && args[1] === 'env') {
          return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        }
        if (program === 'git' && args[0] === 'archive') {
          const outFlag = args.indexOf('-o');
          writeFileSync(args[outFlag + 1]!, 'fake-tar-gz');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') {
          const dst = args.at(-1)!;
          fakeScp(dst, signedBytes);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'ssh') {
          const remoteCmd = decodeSshScript(args);
          if (remoteCmd.includes('ELANOUS_WIN_SIGN_PHASE=cleanup')) {
            cleanedRemote = true;
            return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
          }
          if (remoteCmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            expect(remoteCmd).toContain('apps/desktop/build/win-sign-logon-preflight.ps1');
            return { status: 0, stdout: JSON.stringify({ dpapi: true, logonType: 'interactive', next: 'direct' }), stderr: '' };
          }
          if (remoteCmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            expect(input).toBeDefined();
            expect(input!).toContain(`AZURE_CLIENT_SECRET=${Buffer.from(FAKE_SECRETS.AZURE_CLIENT_SECRET, 'utf8').toString('base64')}`);
            return {
              status: 0,
              stdout: [
                `endpoint=${FAKE_SECRETS.ELANOUS_WINDOWS_SIGNING_ENDPOINT} leaked=${FAKE_SECRETS.AZURE_CLIENT_SECRET}`,
                JSON.stringify({
                  event: 'windows.installer.verified',
                  installer: `C:\\elanous-win-sign\\release\\${fx.exeName}`,
                  signature: 'valid',
                  timestamped: true,
                  publisherCn: FAKE_SECRETS.ELANOUS_WINDOWS_SIGNING_PUBLISHER,
                  sha256: signedSha,
                }),
              ].join('\n'),
              stderr: '',
            };
          }
          return { status: 0, stdout: '', stderr: '' };
        }
        throw new Error(`Unexpected command: ${program} ${args.join(' ')}`);
      };

      const facts = makeFacts([
        { host: 'synth-win-signer-01', roles: [], tags: ['role:win-sign', 'os:windows'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);

      const result = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(result.outcome).toBe('ok');
      expect(result.signed).toBe(true);
      expect(result.dpapiMode).toBe('direct');
      expect(result.verification).toEqual({ signature: 'valid', timestamped: true, sha256: signedSha, publisherCn: FAKE_SECRETS.ELANOUS_WINDOWS_SIGNING_PUBLISHER });
      expect(cleanedRemote).toBe(true);

      // Crown approval approved ('approved' from runner or 'ok') -> signed assets selected; rejected -> no Windows installer
      const approvedPlan = await resolveDesktopUploadPlan({
        ...fx.context,
        nodeId: 'desktop-assets-upload',
        outputs: {
          ...fx.context.outputs,
          'desktop-win-sign': result as unknown as Record<string, unknown>,
          'approve-win-signed-upload': { outcome: 'approved' },
        },
      });
      expect(approvedPlan.signed).toBe(true);
      expect(approvedPlan.assets.find((a) => a.name === fx.exeName)?.sha256).toBe(signedSha);
      expect(readFileSync(join(approvedPlan.assetsDir, fx.noticeName), 'utf8')).toContain('Authenticode signed');

      const rejectedPlan = await resolveDesktopUploadPlan({
        ...fx.context,
        nodeId: 'desktop-assets-upload',
        outputs: {
          ...fx.context.outputs,
          'desktop-win-sign': result as unknown as Record<string, unknown>,
          'approve-win-signed-upload': { outcome: 'rejected' },
        },
      });
      expect(rejectedPlan.signed).toBe(false);
      expect(rejectedPlan.assets.find((a) => a.name === fx.exeName)).toBeUndefined();

      // Only the public CN is allowed in the verification receipt.
      const serialized = JSON.stringify({ result: { ...result, verification: { ...result.verification, publisherCn: undefined } }, argv: calls.map((c) => [c.program, ...c.args]) }) + '\n' + collectAllTextUnder(root);
      for (const value of Object.values(FAKE_SECRETS)) {
        expect(serialized).not.toContain(value);
        expect(serialized).not.toContain(Buffer.from(value, 'utf8').toString('base64'));
      }
      expect(serialized).not.toContain('fake-region.codesigning.azure.net');

      const feedKey = fixtureFeedKey();
      const env = { ...process.env, ELANOUS_WINDOWS_SIGNING_PUBLISHER: FAKE_SECRETS.ELANOUS_WINDOWS_SIGNING_PUBLISHER,
        ELANOUS_DESKTOP_FEED_SIGNING_KID: feedKey.kid, ELANOUS_DESKTOP_FEED_SIGNING_KEY: feedKey.publicPem };
      const policy = loadFeedPolicy();
      for (const publisherCn of [undefined, 'Untrusted']) {
        expect(() => stageWindowsFeedWithKey({ ...result, verification: { ...result.verification!, publisherCn } },
          policy, 'elanous', env, feedKey.signer)).toThrow('Invalid Windows signing receipt');
      }
      const caBundle = join(root, 'fixture-ca.pem');
      writeFileSync(caBundle, 'fixture CA');
      const badPolicy = loadFeedPolicy();
      const auth = badPolicy.windows_authenticode;
      auth.trust_bundle = { ...auth.trust_bundle, sha256: auth.trust_bundle.sha256.replace(/^../, '00') };
      expect(() => stageWindowsFeedWithKey(result, badPolicy, 'elanous', env, feedKey.signer, undefined, undefined, {
        platform: 'darwin', caBundle, run: () => { throw new Error('Verifier must not run'); },
      })).toThrow('Root certificate fingerprint mismatch');
      // a signer that did not come through the vault check is refused — the public entry never signs with a PEM
      const forged = { kid: feedKey.kid, publicKey: feedKey.publicPem, sign: () => 'x' } as unknown as typeof feedKey.signer;
      expect(() => stageWindowsFeedWithKey(result, policy, 'elanous', env, forged)).toThrow('Feed signing needs the vault key');
      // no trust set → no signer: the trust gate cannot be skipped to mint one; the publish-side public key cannot sign
      const vaultRun = () => { throw new Error('vault must not be asked without a trust set'); };
      for (const none of [null, []] as const) expect(() => readWindowsFeedKey(vaultRun, none as never)).toThrow(FeedKeyMismatch);
      expect(() => stageWindowsFeedWithKey(result, policy, 'elanous', env, { kid: feedKey.kid, publicKey: feedKey.publicPem } as never))
        .toThrow('Feed signing needs the vault key');
      const staged = stageWindowsFeedWithKey(result, policy, 'elanous', env, feedKey.signer, undefined, undefined, {
        platform: 'darwin', caBundle, run: () => ({ status: 0, stderr: '', stdout: validProof.replace('Fixture Publisher', env.ELANOUS_WINDOWS_SIGNING_PUBLISHER!) }),
      });
      expect(readdirSync(join(staged, policy.windows_stable_path)).filter(name => name.endsWith('.exe'))).toEqual([fx.exeName]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('WIN-INSTALLER-NAME-SELF-KILL: a build exe named like the product exe is refused before any ssh (NSIS taskkill self-kill)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-selfkill-'));
    try {
      const fx = createFixture(root);
      const build = fx.context.outputs['desktop-build'] as { assets: { name: string; sha256: string }[] };
      build.assets = build.assets.map(a => a.name === fx.exeName ? { ...a, name: 'Elanous.exe' } : a);
      let invoked = 0;
      const runner: WinSignCommandRunner = () => { invoked++; return { status: 0, stdout: '', stderr: '' }; };
      await expect(runDesktopWinSign(fx.context, { run: runner, facts: makeFacts([]) })).rejects.toThrow(/installer name/);
      expect(invoked).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('no healthy host requests a lease and refuses an empty lease receipt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-nohost-'));
    try {
      const fx = createFixture(root);
      const calls: string[][] = [];
      const runner: WinSignCommandRunner = (_, args) => {
        calls.push(args);
        return { status: 0, stdout: '', stderr: '' };
      };
      await expect(runDesktopWinSign(fx.context, { run: runner, facts: makeFacts([]) }))
        .rejects.toMatchObject({ causeKind: 'win-sign-lease-request-failed' });
      expect(calls.map(a => a.slice(0, 3))).toEqual([['res', 'lease', 'request']]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('dpapi:false on disposable host -> executes win-sign-logon-child.ps1 -DisposableHost path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-dpapi-'));
    try {
      const fx = createFixture(root);
      const signedBytes = 'SIGNED-VIA-LOGON-CHILD-EXE';
      const signedSha = sha256Hex(signedBytes);
      let usedLogonChild = false;
      let passedDisposableFlag = false;

      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') {
          const dst = args.at(-1)!;
          fakeScp(dst, signedBytes);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'ssh') {
          const cmd = decodeSshScript(args);
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            expect(cmd).toContain('apps/desktop/build/win-sign-logon-preflight.ps1');
            return { status: 0, stdout: JSON.stringify({ dpapi: false, logonType: 'network', next: 'logon-child' }), stderr: '' };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            if (cmd.includes('win-sign-logon-child.ps1')) usedLogonChild = true;
            if (cmd.includes('-DisposableHost')) passedDisposableFlag = true;
            return {
              status: 0,
              stdout: JSON.stringify({
                event: 'windows.installer.verified',
                installer: `C:\\elanous-win-sign\\release\\${fx.exeName}`,
                signature: 'valid',
                timestamped: true,
                sha256: signedSha,
              }),
              stderr: 'win-sign-logon-child: CreateJobObjectW failed (Win32=8), using taskkill /T /F\n',
            };
          }
          return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };

      const facts = makeFacts([
        { host: 'synth-win-signer-02', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      expect(isDisposableSigningHost('synth-win-signer-02', facts, 'disposable')).toBe(true);
      const result = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(result.outcome).toBe('ok');
      expect(result.signed).toBe(true);
      expect(result.dpapiMode).toBe('logon-child');
      expect(result.preflight).toEqual({ dpapi: false, logonType: 'network', next: 'logon-child' });
      expect(usedLogonChild).toBe(true);
      expect(passedDisposableFlag).toBe(true);
      expect(result.warnings).toEqual(['win-sign-logon-child: CreateJobObjectW failed (Win32=8), using taskkill /T /F']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('verification failure (signature != valid) discards signed artifact, runs remote cleanup, and skips Windows', async () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-badver-'));
    try {
      const fx = createFixture(root);
      let cleanedRemote = false;

      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') {
          const dst = args.at(-1)!;
          fakeScp(dst, 'TAMPERED-EXE');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'ssh') {
          const cmd = decodeSshScript(args);
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: true }), stderr: '' };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            return {
              status: 0,
              stdout: JSON.stringify({
                event: 'windows.installer.verified',
                installer: `C:\\elanous-win-sign\\release\\${fx.exeName}`,
                signature: 'invalid',
                timestamped: false,
                sha256: '0'.repeat(64),
              }),
              stderr: '',
            };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=cleanup')) {
            cleanedRemote = true;
            return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: '' };
          }
          return { status: 0, stdout: '', stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };

      const facts = makeFacts([
        { host: 'synth-win-signer-03', roles: [], tags: ['role:win-sign', 'os:windows'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      const result = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(result.outcome).toBe('partial');
      expect(result.signed).toBe(false);
      expect(result.fallback).toBe('skip_windows');
      expect(result.fallbackReason).toBe('verification-failed');
      expect(cleanedRemote).toBe(true);
      expect(existsSync(join(fx.assetsDir, '..', 'assets-signed'))).toBe(false);
      expect(readFileSync(join(fx.assetsDir, fx.exeName), 'utf8')).toBe(fx.unsignedExeBytes);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('DESKTOP-WIN-SIGN-RAIL r3-review requirements', () => {
  test('1) remote SSH uses pwsh -NoProfile -NonInteractive -EncodedCommand (UTF-16LE base64) and no # comment swallows script body', async () => {
    const preflightScript = buildRemotePreflightCommand('C:\\elanous-win-sign\\run-1', 'apps/desktop/build/win-sign-logon-preflight.ps1');
    const preflightLines = preflightScript.split('\n');
    expect(preflightLines.length).toBeGreaterThan(2);
    for (const line of preflightLines) {
      if (line.trim().startsWith('#')) {
        expect(line).not.toContain(';');
        expect(line).toMatch(/^#\s*ELANOUS_WIN_SIGN_PHASE=[a-z]+$/);
      }
    }

    const root = mkdtempSync(join(tmpdir(), 'win-sign-r3-enc-'));
    try {
      const fx = createFixture(root);
      const sshInvocations: string[][] = [];
      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') return { status: 0, stdout: '', stderr: '' };
        if (program === 'ssh') {
          sshInvocations.push([...args]);
          const encIdx = args.indexOf('-EncodedCommand');
          const script = encIdx >= 0 && args[encIdx + 1]
            ? Buffer.from(args[encIdx + 1]!, 'base64').toString('utf16le')
            : (args.at(-1) ?? '');
          if (script.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: true, logonType: 'interactive', next: 'direct' }), stderr: '' };
          }
          if (script.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            return { status: 1, stdout: '', stderr: 'stop-after-build-capture' };
          }
          return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const facts = makeFacts([
        { host: 'synth-win-enc', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(sshInvocations.length).toBeGreaterThanOrEqual(4);
      for (const argv of sshInvocations) {
        expect(argv).toContain('pwsh');
        expect(argv).toContain('-NoProfile');
        expect(argv).toContain('-NonInteractive');
        const encIdx = argv.indexOf('-EncodedCommand');
        expect(encIdx).toBeGreaterThan(0);
        const decoded = Buffer.from(argv[encIdx + 1]!, 'base64').toString('utf16le');
        const lines = decoded.split('\n');
        expect(lines.length).toBeGreaterThan(1);
        for (const line of lines) {
          if (line.trim().startsWith('#')) {
            expect(line).not.toContain(';');
          }
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.each([true, false])('2) signing child timeout kills process tree (Job Object / taskkill /T /F), caps output bytes by policy, avoids unbounded EOF wait, and falls back (dpapi=%s)', async (dpapi) => {
    const policy = windowsSignPolicy() as unknown as Record<string, unknown>;
    expect(typeof policy.child_max_output_bytes).toBe('number');
    expect(typeof policy.pipe_drain_timeout_ms).toBe('number');

    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    expect(ps1).toContain('CreateJobObject');
    expect(ps1).toContain('AssignProcessToJobObject');
    const executor = ps1.slice(ps1.indexOf('private static RunResult ExecuteWithJobAndPipes'));
    expect(executor).toMatch(/CreateJobObjectW\([\s\S]+JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE[\s\S]+spawn\(ref si[\s\S]+AssignProcessToJobObject\([\s\S]+ResumeThread\(/);
    expect(executor).toContain('ReportJobFailure("AssignProcessToJobObject", Marshal.GetLastWin32Error())');
    expect(executor).toContain('ReportJobFailure("CreateJobObjectW", Marshal.GetLastWin32Error())');
    expect(executor).toContain('ReportJobFailure("SetInformationJobObject", Marshal.GetLastWin32Error())');
    expect(executor).toMatch(/descendants\.Capture\(\)[\s\S]+WaitForSingleObject[\s\S]+descendants\.Stop\(drainMs\)[\s\S]+if \(!drained\)[\s\S]+KillProcessTree\(pi\.dwProcessId\)/);
    expect(executor).not.toContain('BREAKAWAY_OK');
    expect(ps1).toContain('TerminateJobObject');
    expect(ps1).toContain('taskkill');
    expect(ps1).toContain('MaxOutputBytes');
    expect(ps1).not.toContain('Task.WaitAll(stdoutTask, stderrTask);');
    expect(ps1).not.toContain('reader.ReadToEnd()');

    const root = mkdtempSync(join(tmpdir(), 'win-sign-r3-timeout-'));
    try {
      const fx = createFixture(root);
      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') return { status: 0, stdout: '', stderr: '' };
        if (program === 'ssh') {
          const encIdx = args.indexOf('-EncodedCommand');
          const script = encIdx >= 0 && args[encIdx + 1]
            ? Buffer.from(args[encIdx + 1]!, 'base64').toString('utf16le')
            : (args.at(-1) ?? '');
          if (script.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify(dpapi ? { dpapi, logonType: 'interactive', next: 'direct' } : { dpapi, logonType: 'network', next: 'logon-child' }), stderr: '' };
          }
          if (script.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            return { status: 124, stdout: '', stderr: dpapi ? 'ETIMEDOUT: signing child timed out' : 'win-sign-logon-child: AssignProcessToJobObject failed (Win32=5), using taskkill /T /F\r\nETIMEDOUT: signing child timed out' };
          }
          return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const facts = makeFacts([
        { host: 'synth-win-timeout', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      const res = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(res.outcome).toBe('partial');
      expect(res.signed).toBe(false);
      expect(res.fallback).toBe('skip_windows');
      expect(res.fallbackReason).toBe('build-timeout');
      expect(res.remoteCleaned).toBe(true);
      expect(res.warnings).toEqual(dpapi ? undefined : ['win-sign-logon-child: AssignProcessToJobObject failed (Win32=5), using taskkill /T /F']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('3) dpapi:false without disposable tag refuses logon-child (0 password reset commands, fallbackReason: logon-child-not-allowed)', async () => {
    const policy = windowsSignPolicy() as unknown as Record<string, unknown>;
    expect(policy.logon_child_requires_disposable).toBe(true);

    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    expect(ps1).toContain('DisposableHost');

    const root = mkdtempSync(join(tmpdir(), 'win-sign-r3-nodisp-'));
    try {
      const fx = createFixture(root);
      const sshScripts: string[] = [];
      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') return { status: 0, stdout: '', stderr: '' };
        if (program === 'ssh') {
          const encIdx = args.indexOf('-EncodedCommand');
          const script = encIdx >= 0 && args[encIdx + 1]
            ? Buffer.from(args[encIdx + 1]!, 'base64').toString('utf16le')
            : (args.at(-1) ?? '');
          sshScripts.push(script);
          if (script.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: false, logonType: 'network', next: 'logon-child' }), stderr: '' };
          }
          return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const nonDisposableFacts = makeFacts([
        { host: 'synth-win-perm', roles: [], tags: ['role:win-sign', 'os:windows'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      const res = await runDesktopWinSign(fx.context, { run: runner, facts: nonDisposableFacts });
      expect(res.outcome).toBe('partial');
      expect(res.signed).toBe(false);
      expect(res.fallback).toBe('skip_windows');
      expect(res.fallbackReason).toBe('logon-child-not-allowed');
      expect(sshScripts.some((s) => s.includes('win-sign-logon-child.ps1') || s.includes('Set-LocalUser'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('4) cleanup deletes ONLY this run GUID folder (zero $env:TEMP wildcard delete; preserves concurrent run folders)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r3-cleanup-'));
    try {
      const fx = createFixture(root);
      let cleanupScript = '';
      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') return { status: 0, stdout: '', stderr: '' };
        if (program === 'ssh') {
          const encIdx = args.indexOf('-EncodedCommand');
          const script = encIdx >= 0 && args[encIdx + 1]
            ? Buffer.from(args[encIdx + 1]!, 'base64').toString('utf16le')
            : (args.at(-1) ?? '');
          if (script.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: true }), stderr: '' };
          }
          if (script.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            return { status: 1, stdout: '', stderr: 'forced-fail-to-trigger-cleanup' };
          }
          if (script.includes('ELANOUS_WIN_SIGN_PHASE=cleanup')) {
            cleanupScript = script;
            return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
          }
          return { status: 0, stdout: '', stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const facts = makeFacts([
        { host: 'synth-win-clean', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(cleanupScript).toContain('Remove-Item -LiteralPath $work -Recurse -Force');
      expect(cleanupScript).not.toContain('$env:TEMP');
      expect(cleanupScript).not.toContain('elanous-win-sign-*');
      expect(cleanupScript).not.toContain('Get-ChildItem');
      expect(cleanupScript).not.toContain('*');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('5) preflight unifies on apps/desktop/build/win-sign-logon-preflight.ps1: file exists invokes script; file absent falls back to inline DPAPI probe', async () => {
    const policy = windowsSignPolicy();
    expect(policy.preflight_script).toBe('apps/desktop/build/win-sign-logon-preflight.ps1');
    const contractText = readFileSync(join(import.meta.dir, '../../docs/goals/DESKTOP-WIN-SIGN-RAIL.contract.yaml'), 'utf8');
    expect(contractText).toContain('apps/desktop/build/win-sign-logon-preflight.ps1');

    const runWithRemotePreflightFs = async (createPreflightFile: boolean) => {
      const root = mkdtempSync(join(tmpdir(), 'win-sign-preflight-fs-'));
      try {
        const fx = createFixture(root);
        const remoteSrc = join(root, 'remote-src');
        mkdirSync(remoteSrc, { recursive: true });
        if (createPreflightFile) {
          const preflightAbs = join(remoteSrc, 'apps', 'desktop', 'build', 'win-sign-logon-preflight.ps1');
          mkdirSync(join(remoteSrc, 'apps', 'desktop', 'build'), { recursive: true });
          writeFileSync(preflightAbs, "Write-Output '{\"dpapi\":true,\"logonType\":\"interactive-script\",\"next\":\"direct\"}'\n");
        }
        const signedBytes = `SIGNED-PREFLIGHT-${createPreflightFile ? 'EXISTS' : 'ABSENT'}`;
        const signedSha = sha256Hex(signedBytes);
        let branchTaken: 'script' | 'inline' | null = null;

        const runner: WinSignCommandRunner = (program, args) => {
          if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
          if (program === 'git') {
            writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
            return { status: 0, stdout: '', stderr: '' };
          }
          if (program === 'scp') {
            const dst = args.at(-1)!;
            fakeScp(dst, signedBytes);
            return { status: 0, stdout: '', stderr: '' };
          }
          if (program === 'ssh') {
            const script = decodeSshScript(args);
            if (script.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
              const relMatch = /\$relPath = \('([^']+)'/.exec(script);
              expect(relMatch?.[1]).toBe('apps/desktop/build/win-sign-logon-preflight.ps1');
              expect(script).toContain('if (Test-Path -LiteralPath $preflight)');
              expect(script).toContain('-File $preflight');
              expect(script).toContain('ProtectedData]::Protect');
              const targetFile = join(remoteSrc, ...relMatch![1]!.split('/'));
              if (existsSync(targetFile)) {
                branchTaken = 'script';
                const rawScript = readFileSync(targetFile, 'utf8');
                // Verify the actual generated stub .ps1 is PowerShell `Write-Output '<json>'`, never raw JSON
                expect(rawScript.trim().startsWith('{')).toBe(false);
                const outMatch = /^Write-Output\s+'(\{[^\r\n']+\})'\r?\n?$/.exec(rawScript);
                expect(outMatch).not.toBeNull();
                if (HAS_PWSH) {
                  const execRes = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', targetFile], { encoding: 'utf8' });
                  expect(execRes.status).toBe(0);
                  return { status: 0, stdout: execRes.stdout, stderr: execRes.stderr };
                }
                return { status: 0, stdout: `${outMatch![1]!}\n`, stderr: '' };
              }
              branchTaken = 'inline';
              return { status: 0, stdout: '{"dpapi":true,"logonType":"interactive-inline","next":"direct"}\n', stderr: '' };
            }
            if (script.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
              return {
                status: 0,
                stdout: JSON.stringify({
                  event: 'windows.installer.verified',
                  installer: `C:\\elanous-win-sign\\release\\${fx.exeName}`,
                  signature: 'valid',
                  timestamped: true,
                  sha256: signedSha,
                }),
                stderr: '',
              };
            }
            return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
          }
          throw new Error(`Unexpected ${program}`);
        };

        const facts = makeFacts([
          { host: 'synth-win-preflight', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
        ]);
        const result = await runDesktopWinSign(fx.context, { run: runner, facts });
        return { result, branchTaken: branchTaken as 'script' | 'inline' | null };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };

    const whenExists = await runWithRemotePreflightFs(true);
    expect(whenExists.branchTaken).toBe('script');
    expect(whenExists.result.outcome).toBe('ok');
    expect(whenExists.result.preflight).toEqual({
      dpapi: true,
      logonType: 'interactive-script',
      next: 'direct',
    });

    const whenAbsent = await runWithRemotePreflightFs(false);
    expect(whenAbsent.branchTaken).toBe('inline');
    expect(whenAbsent.result.outcome).toBe('ok');
    expect(whenAbsent.result.preflight).toEqual({
      dpapi: true,
      logonType: 'interactive-inline',
      next: 'direct',
    });
  });

  test('1b) all generated remote scripts keep # comments on dedicated lines and round-trip UTF-16LE base64 via sshArgs', () => {
    const policy = windowsSignPolicy();
    const scripts = [
      buildRemotePrepCommand('C:\\elanous-win-sign\\run-guid-a'),
      buildRemoteExtractCommand('C:\\elanous-win-sign\\run-guid-a', policy.archive_name, 'elanous.tgz'),
      buildRemotePreflightCommand('C:\\elanous-win-sign\\run-guid-a', policy.preflight_script),
      buildRemoteSignCommand({
        remoteWorkDir: 'C:\\elanous-win-sign\\run-guid-a',
        version: '0.4.17',
        dpapi: true,
        logonChildRelPath: policy.logon_child_script,
        tempPasswordLength: policy.temp_password_length,
        buildTimeoutMs: policy.build_timeout_ms,
        maxOutputBytes: policy.child_max_output_bytes,
        pipeDrainTimeoutMs: policy.pipe_drain_timeout_ms,
        disposableHost: false,
      }),
      buildRemoteSignCommand({
        remoteWorkDir: 'C:\\elanous-win-sign\\run-guid-a',
        version: '0.4.17',
        dpapi: false,
        logonChildRelPath: policy.logon_child_script,
        tempPasswordLength: policy.temp_password_length,
        buildTimeoutMs: policy.build_timeout_ms,
        maxOutputBytes: policy.child_max_output_bytes,
        pipeDrainTimeoutMs: policy.pipe_drain_timeout_ms,
        disposableHost: true,
      }),
      buildRemoteResumeCommand('C:\\elanous-win-sign\\run-guid-a', 1_048_576),
      buildRemoteCleanupCommand('C:\\elanous-win-sign\\run-guid-a'),
    ];

    for (const script of scripts.filter(s => s.includes('ELANOUS_WIN_SIGN_PHASE=build'))) {
      expect(script.slice(script.indexOf('bun install --no-save'), script.indexOf('bun run dist:win:signed'))).toMatch(/exit \$LASTEXITCODE|-not \$LASTEXITCODE\) \{ throw "bun install did not run" \}; return \}/);
      expect(script.slice(script.indexOf('bun run dist:win:signed'))).toMatch(/if \(-not \$\?\)|\$ok = \$\?; \$code = \$LASTEXITCODE;[^]*exit \$code/);
      // src/ modules in the desktop bundle need the repository's own packages, not only those of apps/desktop.
      expect(script).toMatch(/Push-Location \(Join-Path "\.\." "\.\."\); bun install --no-save --production --ignore-scripts; .*(?:exit \$LASTEXITCODE|return \}).*; Pop-Location; bun install --no-save; /);
      expect(script).toContain('Get-AuthenticodeSignature -LiteralPath $proof.installer');
      expect(script).toContain('-NotePropertyName publisherCn -NotePropertyValue $cn');
    }
    for (const script of scripts) {
      const lines = script.split('\n');
      expect(lines.length).toBeGreaterThanOrEqual(4);
      expect(lines[0]).toMatch(/^# ELANOUS_WIN_SIGN_PHASE=[a-z]+$/);
      for (const line of lines) {
        if (line.includes('#')) {
          expect(line.trim()).toMatch(/^# ELANOUS_WIN_SIGN_PHASE=[a-z]+$/);
        }
      }
      const argv = sshArgs('synth-win-host', 15, script);
      expect(argv.slice(0, 8)).toEqual([
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=15',
        'synth-win-host',
        'pwsh', '-NoProfile', '-NonInteractive',
      ]);
      expect(argv[8]).toBe('-EncodedCommand');
      expect(argv[9]).toBe(encodePowerShellCommand(script));
      expect(decodePowerShellCommand(argv[9]!)).toBe(script);
    }
  });

  test('2b) capOutputBytes strictly caps oversized build output to policy byte limit while preserving tail JSON', () => {
    const tailJson = JSON.stringify({
      event: 'windows.installer.verified',
      installer: 'C:\\elanous-win-sign\\release\\app.exe',
      signature: 'valid',
      timestamped: true,
      sha256: 'a'.repeat(64),
    });
    const oversized = `${'X'.repeat(20_000)}\n${tailJson}`;
    const capped = capOutputBytes(oversized, 4_096);
    expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(4_096);
    expect(capped).toContain(tailJson);
  });

  test('4b) cleanup preserves concurrent run GUID folder and sibling TEMP elanous-win-sign-* directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-concurrent-'));
    try {
      const runA = join(root, 'run-a-11111111-1111-4111-8111-111111111111');
      const runB = join(root, 'run-b-22222222-2222-4222-8222-222222222222');
      const tempSibling = join(root, 'elanous-win-sign-other');
      mkdirSync(runA, { recursive: true });
      mkdirSync(runB, { recursive: true });
      mkdirSync(tempSibling, { recursive: true });
      writeFileSync(join(runA, 'marker.txt'), 'a');
      writeFileSync(join(runB, 'marker.txt'), 'b');
      writeFileSync(join(tempSibling, 'marker.txt'), 'temp');

      const cleanupA = buildRemoteCleanupCommand(runA);
      expect(cleanupA).toContain(`$work = '${runA}'`);
      expect(cleanupA).not.toContain('$env:TEMP');
      expect(cleanupA).not.toContain('elanous-win-sign-*');
      expect(cleanupA).not.toContain('*');

      // Apply the exact single-path literal cleanup target extracted from the script
      const targetMatch = /^\$work = '([^']+)'$/m.exec(cleanupA);
      expect(targetMatch?.[1]).toBe(runA);
      rmSync(targetMatch![1]!, { recursive: true, force: true });

      expect(existsSync(runA)).toBe(false);
      expect(existsSync(runB)).toBe(true);
      expect(readFileSync(join(runB, 'marker.txt'), 'utf8')).toBe('b');
      expect(existsSync(tempSibling)).toBe(true);
      expect(readFileSync(join(tempSibling, 'marker.txt'), 'utf8')).toBe('temp');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(!HAS_PWSH)('1c) real pwsh parses and executes generated scripts (body after # comment runs; preflight exists & absent fallback)', () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-pwsh-real-'));
    try {
      const policy = windowsSignPolicy();
      const workDir = join(root, 'run-pwsh-guid');
      const siblingDir = join(root, 'run-pwsh-sibling');
      mkdirSync(siblingDir, { recursive: true });

      const allScripts = [
        buildRemotePrepCommand(workDir),
        buildRemoteExtractCommand(workDir, policy.archive_name, 'elanous.tgz'),
        buildRemotePreflightCommand(workDir, policy.preflight_script),
        buildRemoteSignCommand({
          remoteWorkDir: workDir,
          version: '0.4.17',
          dpapi: true,
          logonChildRelPath: policy.logon_child_script,
          tempPasswordLength: policy.temp_password_length,
          buildTimeoutMs: policy.build_timeout_ms,
          maxOutputBytes: policy.child_max_output_bytes,
          pipeDrainTimeoutMs: policy.pipe_drain_timeout_ms,
          disposableHost: false,
        }),
        buildRemoteSignCommand({
          remoteWorkDir: workDir,
          version: '0.4.17',
          dpapi: false,
          logonChildRelPath: policy.logon_child_script,
          tempPasswordLength: policy.temp_password_length,
          buildTimeoutMs: policy.build_timeout_ms,
          maxOutputBytes: policy.child_max_output_bytes,
          pipeDrainTimeoutMs: policy.pipe_drain_timeout_ms,
          disposableHost: true,
        }),
        buildRemoteCleanupCommand(workDir),
      ];
      for (const s of allScripts) {
        const parseProbe = [
          '$errors = $null',
          `$src = [System.Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodePowerShellCommand(s)}'))`,
          '[void][System.Management.Automation.Language.Parser]::ParseInput($src, [ref]$null, [ref]$errors)',
          'if ($errors -and $errors.Count -gt 0) { Write-Error ($errors | Out-String); exit 1 }',
        ].join('\n');
        const pRes = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(parseProbe)], { encoding: 'utf8' });
        expect(pRes.status).toBe(0);
      }

      // Prep creates workDir and src (proves body after # ELANOUS_WIN_SIGN_PHASE=prep executes)
      const prep = buildRemotePrepCommand(workDir);
      const prepRes = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(prep)], { encoding: 'utf8' });
      expect(prepRes.status).toBe(0);
      expect(existsSync(join(workDir, 'src'))).toBe(true);

      // Preflight absent -> inline fallback produces valid JSON report
      const preflightAbsent = buildRemotePreflightCommand(workDir, 'apps/desktop/build/win-sign-logon-preflight.ps1');
      const absentRes = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(preflightAbsent)], { encoding: 'utf8' });
      expect(absentRes.status).toBe(0);
      const absentReport = parsePreflightReport(absentRes.stdout);
      expect(absentReport).not.toBeNull();
      expect(typeof absentReport?.dpapi).toBe('boolean');

      // Preflight exists -> invokes apps/desktop/build/win-sign-logon-preflight.ps1
      const preflightFile = join(workDir, 'src', 'apps', 'desktop', 'build', 'win-sign-logon-preflight.ps1');
      mkdirSync(join(workDir, 'src', 'apps', 'desktop', 'build'), { recursive: true });
      writeFileSync(preflightFile, "Write-Output '{\"dpapi\":true,\"logonType\":\"script-invoked\",\"next\":\"direct\"}'\n");
      const stubContent = readFileSync(preflightFile, 'utf8');
      expect(stubContent.trim().startsWith('{')).toBe(false);
      expect(stubContent).toMatch(/^Write-Output\s+'(\{[^\r\n']+\})'\r?\n?$/);
      const existsRes = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(preflightAbsent)], { encoding: 'utf8' });
      expect(existsRes.status).toBe(0);
      expect(parsePreflightReport(existsRes.stdout)).toEqual({
        dpapi: true,
        logonType: 'script-invoked',
        next: 'direct',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, REAL_PWSH_TIMEOUT_MS);
});

describe('forOtherAccount PowerShell selection', () => {
  const alias = String.raw`C:\Users\test\Microsoft\WindowsApps\Microsoft.PowerShell_store\pwsh.exe`;
  const modern = String.raw`D:\Program Files\PowerShell\7\pwsh.exe`;
  const legacy = String.raw`E:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`;
  for (const [name, source, hasMsi, expected] of [
    ['WindowsApps alias only', alias, false, legacy],
    ['Program Files 7 with a PATH reparse point', String.raw`C:\links\pwsh.exe`, true, modern],
    ['neither alias nor 7', '', false, legacy],
  ] as const) {
    test.skipIf(!HAS_PWSH)(name, () => {
      const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
      const selection = ps1.slice(ps1.indexOf('$pwshCmd ='), ps1.indexOf('$cmdLine ='));
      expect(selection).toContain('& $pwshCmd -forOtherAccount');
      const probe = String.raw`
        $ErrorActionPreference = 'Stop'
        $env:ProgramFiles = 'D:\Program Files'
        $env:SystemRoot = 'E:\Windows'
        function Get-Command { [pscustomobject]@{ Source = '${source}' } }
        function Get-Item([string]$LiteralPath) {
          if ($LiteralPath -eq '${modern}' -and $script:linked) {
            return [pscustomobject]@{ Attributes = [IO.FileAttributes]::ReparsePoint; PSIsContainer = $false }
          }
          if ($LiteralPath -eq '${legacy}' -or ($${hasMsi} -and $LiteralPath -eq '${modern}')) {
            return [pscustomobject]@{ Attributes = [IO.FileAttributes]::Normal; PSIsContainer = $false }
          }
          if ($LiteralPath -eq '${source}') {
            return [pscustomobject]@{ Attributes = [IO.FileAttributes]::ReparsePoint; PSIsContainer = $false }
          }
        }
        $script:linked = $false
        ${selection}
        $shellExe
        $script:linked = $true
        & $pwshCmd -forOtherAccount
      `;
      const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text',
        '-EncodedCommand', encodePowerShellCommand(probe)], { encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim().split(/\r?\n/)).toEqual([expected, legacy]);
    });
  }
});

function buildTreeKillHarnessScript(opts: {
  childScriptPath: string;
  pidFile: string;
  workDir: string;
  timeoutMs: number;
  pipeDrainMs: number;
  exitNormally?: boolean;
}): string {
  const { childScriptPath, pidFile, workDir, timeoutMs, pipeDrainMs } = opts;
  const escapedPidFile = pidFile.replace(/'/g, "''");
  return [
    "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'",
    `$ps1 = Get-Content -LiteralPath '${childScriptPath.replace(/'/g, "''")}' -Raw`,
    '$m = [regex]::Match($ps1, \'Add-Type\\s+-TypeDefinition\\s+@"([\\s\\S]*?)"@\')',
    'if (-not $m.Success) { throw "Add-Type block not found in win-sign-logon-child.ps1" }',
    'if (-not ("ElanousLogonChild" -as [type])) { Add-Type -TypeDefinition $m.Groups[1].Value }',
    "$childCode = @'",
    "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'",
    opts.exitNormally !== undefined
      ? "$p = Start-Process -FilePath 'ping.exe' -ArgumentList @('-n','60','127.0.0.1') -NoNewWindow -PassThru"
      : "$p = Start-Process -FilePath 'ping.exe' -ArgumentList @('-t','127.0.0.1') -NoNewWindow -PassThru",
    `Set-Content -LiteralPath '${escapedPidFile}' -Value $p.Id`,
    opts.exitNormally ? 'exit 0' : 'Start-Sleep -Seconds 60',
    "'@",
    '$enc = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($childCode))',
    // CreateProcessW should start this same pwsh installation without searching PATH for an alias.
    '$cmdLine = "`"$PSHOME\\pwsh.exe`" -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand $enc"',
    `$res = [ElanousLogonChild]::RunCurrentUserInJob($cmdLine, '${workDir.replace(/'/g, "''")}', [uint32]${timeoutMs}, 65536, ${pipeDrainMs})`,
    'if ($res.Stderr) { [Console]::Error.Write($res.Stderr) }',
    'if ($res.Stdout) { [Console]::Out.Write($res.Stdout) }',
    ...(opts.exitNormally === undefined ? [] : [
      `$grandchild = [int](Get-Content -LiteralPath '${escapedPidFile}')`,
      '$live = Get-Process -Id $grandchild -ErrorAction SilentlyContinue',
      'if ($live) { throw "Grandchild $grandchild survived RunCurrentUserInJob" }',
    ]),
    '@{ exitCode = $res.ExitCode; timedOut = $res.TimedOut } | ConvertTo-Json -Compress',
    'if ($res.TimedOut) { [Console]::Error.WriteLine("ETIMEDOUT: win-sign-logon-child timed out") }',
    'exit $res.ExitCode',
  ].join('\n');
}

describe('DESKTOP-WIN-SIGN-RAIL r4-review requirements', () => {
  test('1a) win-sign-logon-child.ps1 has 0 Set-LocalUser calls, pairs New-LocalUser/Remove-LocalUser + profile cleanup in finally, and exits 77 when account creation lacks privileges', async () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    // Zero mutation of existing user's password under any flag (including -DisposableHost)
    expect(ps1).not.toMatch(/Set-LocalUser/i);
    expect(ps1).not.toMatch(/Set-LocalUser\s+-Name\s+\$env:USERNAME/i);
    // Ephemeral per-run account create/delete pair + profile cleanup in finally
    expect(ps1).toContain('New-LocalUser');
    expect(ps1).toContain('Remove-LocalUser');
    expect(ps1).toContain('Win32_UserProfile');
    expect(ps1).toContain('Remove-CimInstance');
    expect(ps1).toContain('CreateProcessWithLogonW');
    expect(ps1).toContain('logon-child-not-allowed');
    expect(ps1).toContain('exit 77');
    const finallyIdx = ps1.lastIndexOf('} finally {');
    expect(finallyIdx).not.toBe(-1);
    const finallyBlock = ps1.slice(finallyIdx);
    expect(finallyBlock).toContain('Remove-LocalUser');
    expect(finallyBlock).toContain('Win32_UserProfile');

    // Node maps logon-child exit 77 (insufficient privilege to create ephemeral local user) -> logon-child-not-allowed -> skip_windows
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r4-exit77-'));
    try {
      const fx = createFixture(root);
      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') return { status: 0, stdout: '', stderr: '' };
        if (program === 'ssh') {
          const cmd = decodeSshScript(args);
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: false, logonType: 'network', next: 'logon-child' }), stderr: '' };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            return {
              status: 77,
              stdout: '',
              stderr: 'Refusing logon-child: insufficient privileges to provision ephemeral local account (logon-child-not-allowed)',
            };
          }
          return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const disposableFacts = makeFacts([
        { host: 'synth-win-no-priv', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      const res = await runDesktopWinSign(fx.context, { run: runner, facts: disposableFacts });
      expect(res.outcome).toBe('partial');
      expect(res.signed).toBe(false);
      expect(res.fallback).toBe('skip_windows');
      expect(res.fallbackReason).toBe('logon-child-not-allowed');
      expect(res.remoteCleaned).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('r22 logon child isolates the desktop, checks ACLs and reports full silent exit status', () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    expect(ps1.match(/si\.lpDesktop = .+/)?.[0] ?? '').toContain('desktop');
    expect(ps1).toContain('SetProcessWindowStation(original)');
    expect(ps1).toContain('if (!GetExitCodeProcess(');
    expect(ps1).toContain('LOGON_WITH_PROFILE,');
    expect(ps1).toContain("if (-not $aclGranted)");
    for (const key of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']) {
      expect(ps1).toContain(`$childEnv['${key}'] =`);
    }
    expect(ps1).toContain("'PSMODULEPATH' = $true");
    expect(ps1).toContain('stage=$stage exitCode=$($res.ExitCode) hex=0x');
    expect(ps1).toContain('Invoke-StaleSigningAccountSweep');
  });

  test('r23 logon child checks traversal and write access under its own token before running the payload', () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    const bootstrap = ps1.slice(ps1.indexOf('$childBootstrap ='), ps1.indexOf('$encodedCmd ='));
    expect(bootstrap).toContain("$ErrorActionPreference='Stop'");
    expect(bootstrap).toContain('Set-Location -LiteralPath $env:ELN_WORKDIR');
    expect(bootstrap).toContain('[Environment]::CurrentDirectory');
    expect(bootstrap).toMatch(/CreateNew[\s\S]*Dispose\(\)[\s\S]*ScriptBlock\]::Create/i);
    expect(ps1).toContain('Unicode.GetBytes($childBootstrap)');
    const body = bootstrap.match(/@'\r?\n([\s\S]+?)\r?\n'@/)?.[1] ?? '';
    const encoded = encodePowerShellCommand(body.replace(/\r?\n/g, '\r\n'));
    const shell = String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"`;
    expect(`${shell} -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`.length).toBeLessThan(1024);
    if (HAS_PWSH) {
      const root = mkdtempSync(join(tmpdir(), "sign [dir] '-"));
      try {
        const guard = ps1.match(/\$childEnv\['ELN_COMMAND'\] = .*? \+ '(.+)'/)?.[1];
        expect(guard).toBeDefined();
        const run = (command: string) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
          encoding: 'utf8', env: { ...process.env, ELN_WORKDIR: root, ELN_COMMAND: `${command}\n${guard}` },
        });
        const ok = run('"ok" | Set-Content -LiteralPath (Join-Path (Get-Location) marker) -Encoding ascii; [Environment]::CurrentDirectory');
        expect(ok.status, ok.stderr).toBe(0);
        expect(ok.stdout.trim()).toBe(root);
        expect(readdirSync(root)).toEqual(['marker']);
        expect(run('Get-Item -LiteralPath ./missing; exit 0').status).toBe(1);
        expect(run('pwsh -NoProfile -Command "exit 17"').status).toBe(17);
        expect(run('exit 42').status).toBe(42);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, REAL_PWSH_TIMEOUT_MS);

  test.skipIf(!HAS_PWSH)('r22 pwsh recovers only stale signing accounts and preserves masked NTSTATUS diagnostics', () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    const probe = `
      $ErrorActionPreference = 'Stop'
      Set-StrictMode -Version Latest
      ${ps1.slice(ps1.indexOf('function Invoke-StaleSigningAccountSweep'), ps1.indexOf('function Invoke-OrphanProfileSweep'))}
      ${ps1.slice(ps1.indexOf('function Mask-Sensitive'), ps1.indexOf('function Resolve-EphemeralProfilePath'))}
      $script:EPHEMERAL_USER_PREFIX = 'esgn_'
      $script:EPHEMERAL_USER_HEX_LENGTH = 12
      ${ps1.slice(ps1.indexOf('function Invoke-EphemeralCleanup'), ps1.indexOf('$secrets = Read-SecretsFromStdin'))}
      $script:deleted = @()
      $old = [datetime]'2026-12-01'
      $cutoff = [datetime]'2026-12-02'
      $users = foreach ($n in 1..5) {
        [pscustomobject]@{ Name = "esgn_00000000000$n"; SID = "sid$n"; LastLogon = $null
          PasswordLastSet = if ($n -eq 2) { $cutoff } else { $old }
          FullName = 'Elanous Ephemeral Sign Runner'
          Description = if ($n -eq 3) { 'unrelated' } else { 'Temporary per-run Windows signing logon account' } }
      }
      $users[4].LastLogon = $cutoff
      $failed = Invoke-EphemeralCleanup -UserName $users[0].Name -Sid $users[0].SID -GetProfiles { @() } -RemoveUser { throw 'injected deletion failure' }
      if ($failed.status -ne 'failed' -or $failed.reason -notmatch 'local-user-remove-failed') { throw 'missing cleanup warning' }
      $sweep = Invoke-StaleSigningAccountSweep -Before $cutoff -ListUsers { $users } -Profiles {
        param($s) if ($s -eq 'sid4') { [pscustomobject]@{ Loaded = $true; Special = $false } }
      } -DeleteUser { param($s) $script:deleted += $s }
      $sweep | ConvertTo-Json -Compress
      $script:deleted
      $stage = 'CreateProcessWithLogonW'
      $shellExe = 'X:/masked-value/powershell.exe'
      $maskList = @('masked-value')
      $res = [pscustomobject]@{ ExitCode = -1073741502; TimedOut = $false; Stdout = ''; Stderr = '' }
      ${ps1.slice(ps1.indexOf('    if ($res.ExitCode -ne 0'), ps1.indexOf('    if ($res.Stdout)'))}
    `;
    const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text',
      '-EncodedCommand', encodePowerShellCommand(probe)], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/)).toEqual(['{"found":1,"removed":1,"failed":0}', 'sid1']);
    expect(result.stderr.trim()).toBe('win-sign-logon-child stage=CreateProcessWithLogonW exitCode=-1073741502 hex=0xC0000142 shell=X:/[REDACTED]/powershell.exe');
  });

  test.skipIf(!!adminSkip)('1b) real Windows Admin pwsh: ephemeral account is created, runs child with stdin secret env block, and leaves 0 accounts/profiles on success and failure', () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r4-ephemeral-'));
    try {
      const policy = windowsSignPolicy();
      const childScript = join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1');
      const sentinelSecret = 'r4-ephemeral-secret-sentinel-Z9!x';
      const stdinPayload = `ELANOUS_R4_TEST_SECRET=${Buffer.from(sentinelSecret, 'utf8').toString('base64')}\n`;

      const listEphemeralState = (): string[] => {
        const q = spawnSync(
          'pwsh',
          ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'
            $users = @(Get-LocalUser | Where-Object Name -like 'esgn_*' | ForEach-Object { "user:$($_.SID)" })
            $profiles = @(Get-CimInstance Win32_UserProfile | Where-Object { (Split-Path -Leaf $_.LocalPath) -like 'esgn_*' } | ForEach-Object { "profile:$($_.SID)" })
            ConvertTo-Json -InputObject ($users + $profiles) -Compress`],
          { encoding: 'utf8' },
        );
        expect(q.status, q.stderr).toBe(0);
        return JSON.parse(q.stdout) as string[];
      };
      const before = new Set(listEphemeralState());

      // Success path
      const okCmd = "$ErrorActionPreference='Stop';" +
        '"PSLocation=$((Get-Location).Path)";"ProcessCwd=$([Environment]::CurrentDirectory)";' +
        'if(!$env:SystemRoot -or !$env:windir -or !$env:ComSpec -or !$env:PATHEXT -or !$env:PSModulePath -or !$env:TEMP -or !$env:TMP){exit 41};[IO.File]::Delete([IO.Path]::GetTempFileName());' +
        '$file=Join-Path (Get-Location) workdir-test;"ok"|Set-Content -LiteralPath $file -Encoding ascii;' +
        '"WorkDirExists=$(Test-Path -LiteralPath $file)";$u=$env:USERNAME;$len=$env:ELANOUS_R4_TEST_SECRET.Length;"EPHEMERAL_OK:${u}:${len}"';
      const okRes = spawnSync(
        'pwsh',
        [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', childScript,
          '-WorkDir', root,
          '-Command', okCmd,
          '-TimeoutMs', String(policy.command_timeout_ms),
          '-DisposableHost',
        ],
        { input: stdinPayload, encoding: 'utf8', timeout: policy.command_timeout_ms },
      );
      // r19 실기 진단 한도. Mask before slicing so a truncated secret cannot leak.
      const diagnostic = (text: string) => maskSensitiveOutput(text, { ELANOUS_R4_TEST_SECRET: sentinelSecret }).slice(0, 2000);
      const details = (res: typeof okRes) => `stderr=${diagnostic(res.stderr)}\nstdout=${diagnostic(res.stdout)}`;
      const okDetails = details(okRes);
      expect(okRes.status, okDetails).toBe(0);
      const marker = join(root, 'workdir-test');
      expect(existsSync(marker), okDetails).toBe(true);
      expect(readFileSync(marker, 'utf8').trim(), okDetails).toBe('ok');
      expect(diagnostic(okRes.stdout), okDetails).toContain('WorkDirExists=True');
      expect(okRes.stdout.includes('"cleanup":{"status":"ok"}'), okDetails).toBe(true);
      expect(okRes.stdout.includes(sentinelSecret) || okRes.stderr.includes(sentinelSecret), okDetails).toBe(false);
      const match = /EPHEMERAL_OK:(esgn_[a-f0-9]+):(\d+)/.exec(okRes.stdout);
      expect(match, okDetails).not.toBeNull();
      expect(Number(match![2]), okDetails).toBe(sentinelSecret.length);
      expect(listEphemeralState().filter(entry => !before.has(entry)), okDetails).toEqual([]);

      // Failure path: child exits non-zero -> account still deleted by finally
      const failRes = spawnSync(
        'pwsh',
        [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', childScript,
          '-WorkDir', root,
          '-Command', 'exit 42',
          '-TimeoutMs', String(policy.command_timeout_ms),
          '-DisposableHost',
        ],
        { input: stdinPayload, encoding: 'utf8', timeout: policy.command_timeout_ms },
      );
      const failDetails = details(failRes);
      expect(failRes.status, failDetails).toBe(42);
      expect(diagnostic(failRes.stderr), failDetails).toMatch(/stage=CreateProcessWithLogonW exitCode=42 hex=0x0000002A shell=.+(?:powershell|pwsh)\.exe/i);
      expect(failRes.stderr.includes(sentinelSecret), failDetails).toBe(false);
      expect(failRes.stdout.includes('"cleanup":{"status":"ok"}'), failDetails).toBe(true);
      expect(listEphemeralState().filter(entry => !before.has(entry)), failDetails).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, REAL_PWSH_TIMEOUT_MS);

  for (const exitNormally of [true, false]) {
    const policy = windowsSignPolicy();
    const limit = policy.pipe_drain_timeout_max_ms;
    test.skipIf(!(HAS_PWSH && IS_WINDOWS))(`r20 Job failure kills pipe holder on ${exitNormally ? 'normal exit' : 'timeout'}`, () => {
      const root = mkdtempSync(join(tmpdir(), 'win-sign-jobfail-'));
      const pidFile = join(root, 'grandchild.pid');
      try {
        const harness = buildTreeKillHarnessScript({
          childScriptPath: join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'),
          pidFile, workDir: root, exitNormally,
          timeoutMs: policy.pipe_drain_timeout_ms, pipeDrainMs: policy.pipe_drain_timeout_min_ms,
        });
        const start = Date.now();
        const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(harness)], {
          env: { ...process.env, ELANOUS_WIN_SIGN_TEST_FORCE_JOB_FAIL: '1' }, encoding: 'utf8', timeout: limit,
        });
        expect(Date.now() - start).toBeLessThan(limit);
        expect(result.status, result.stderr).toBe(exitNormally ? 0 : 124);
        expect(result.stderr).toContain('win-sign-logon-child: AssignProcessToJobObject failed (Win32=5), using taskkill /T /F');
        expect(result.stderr.includes('ETIMEDOUT: win-sign-logon-child timed out')).toBe(!exitNormally);
        const pid = Number(readFileSync(pidFile, 'utf8').trim());
        expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      }
    }, { timeout: limit + policy.pipe_drain_timeout_max_ms });
  }

  test('timeout drain preserves 124 only for cancellation in both Windows launch paths', () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    const drain = ps1.match(/private static bool WaitForPipeDrain\([^]*?\n    }/)?.[0] ?? '';
    expect(drain).toContain('return Task.WaitAll(tasks, timeoutMs);');
    expect(drain).toMatch(/catch \(OperationCanceledException\) \{\s*if \(!timedOut\) throw;/);
    expect(drain).toMatch(/catch \(AggregateException ex\) \{\s*if \(!timedOut\) throw;\s*foreach \(var error in ex\.Flatten\(\)\.InnerExceptions\) \{\s*if \(!\(error is OperationCanceledException\)\) throw;/);
    expect(ps1.match(/return ExecuteWithJobAndPipes\(/g)).toHaveLength(2);
    const executor = ps1.slice(ps1.indexOf('private static RunResult ExecuteWithJobAndPipes'));
    expect(executor).toMatch(/CloseHandle\(hJob\);[^]*exitCode = 124;[^]*bool drained = WaitForPipeDrain\(tasks, drainMs, timedOut\);/);
    expect(executor).toMatch(/if \(!drained\)[^]*CancelAndDispose\(outRead\);\s*CancelAndDispose\(errRead\);\s*WaitForPipeDrain\(tasks, 500, timedOut\);[^]*ExitCode = \(int\)exitCode,[^]*TimedOut = timedOut,/);
  });

  test.skipIf(!(HAS_PWSH && IS_WINDOWS))('2) real pwsh Job Object tree-kill: pipe-inheriting grandchild (ping -t) terminates within timeout+margin, 0 surviving grandchildren, fallbackReason build-timeout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r4-treekill-'));
    const pidFile = join(root, 'grandchild.pid');
    try {
      const fx = createFixture(root);
      const policy = windowsSignPolicy();
      const childScriptPath = join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1');
      const treeKillBudgetMs = policy.pipe_drain_timeout_min_ms * 6; // 출처: graphs/policies/desktop-release-assets.yaml windows_sign.pipe_drain_timeout_min_ms
      const pipeDrainMs = policy.pipe_drain_timeout_min_ms * 3; // 출처: graphs/policies/desktop-release-assets.yaml windows_sign.pipe_drain_timeout_min_ms
      const harnessScript = buildTreeKillHarnessScript({
        childScriptPath,
        pidFile,
        workDir: root,
        timeoutMs: treeKillBudgetMs,
        pipeDrainMs,
      });

      const startedAt = Date.now();
      const pwshRes = spawnSync(
        'pwsh',
        ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', encodePowerShellCommand(harnessScript)],
        { encoding: 'utf8', timeout: policy.command_timeout_ms },
      );
      const elapsedMs = Date.now() - startedAt;

      // Mask before truncation, as in the ephemeral-account diagnostic.
      const diagnostic = (text: string) => maskSensitiveOutput(text ?? '', FAKE_SECRETS).slice(0, 2000);
      const detail = `stdout=${diagnostic(pwshRes.stdout)}\nstderr=${diagnostic(pwshRes.stderr)}`;
      expect(pwshRes.status, detail).toBe(124);
      expect(elapsedMs, detail).toBeLessThan(policy.command_timeout_ms);
      expect(existsSync(pidFile), detail).toBe(true);
      const grandchildPid = Number(readFileSync(pidFile, 'utf8').trim());
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0, detail).toBe(true);

      // Verify 0 surviving grandchild processes (Get-Process -Id fails with non-zero exit)
      const aliveCheck = spawnSync(
        'pwsh',
        ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', `Get-Process -Id ${grandchildPid} -ErrorAction Stop | Out-Null`],
        { encoding: 'utf8' },
      );
      expect(aliveCheck.error, detail).toBeUndefined();
      expect(aliveCheck.status, detail).not.toBeNull();
      expect(aliveCheck.status, detail).not.toBe(0);

      // Feed real timeout result into desktop-win-sign -> verify fallback reason
      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') return { status: 0, stdout: '', stderr: '' };
        if (program === 'ssh') {
          const cmd = decodeSshScript(args);
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: false, logonType: 'network', next: 'logon-child' }), stderr: '' };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            return { status: pwshRes.status, stdout: pwshRes.stdout ?? '', stderr: pwshRes.stderr ?? '' };
          }
          return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const facts = makeFacts([
        { host: 'synth-win-real-treekill', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      const nodeRes = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(nodeRes.outcome, detail).toBe('partial');
      expect(nodeRes.signed, detail).toBe(false);
      expect(nodeRes.fallback, detail).toBe('skip_windows');
      expect(nodeRes.fallbackReason, detail).toBe('build-timeout');
      expect(nodeRes.remoteCleaned, detail).toBe(true);
    } finally {
      // Recursive removal may delete the PID file before it encounters the busy root.
      const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : NaN;
      try {
        rmSync(root, { recursive: true, force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw error;
        if (Number.isSafeInteger(pid) && pid > 0) {
          spawnSync('taskkill.exe', ['/T', '/F', '/PID', String(pid), '/FI', 'IMAGENAME eq ping.exe'],
            { timeout: windowsSignPolicy().pipe_drain_timeout_ms });
        }
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      }
    }
    // desktop-release-assets.yaml windows_sign gives the outer pwsh budget plus cleanup margin.
  }, { timeout: windowsSignPolicy().command_timeout_ms + windowsSignPolicy().pipe_drain_timeout_max_ms });

  test.skipIf(!HAS_PWSH)('3) real pwsh cleanup executes generated cleanup command and deletes ONLY run folder while preserving sibling folders', () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r4-clean-pwsh-'));
    try {
      const runDir = join(root, 'run-target-11111111-1111-4111-8111-111111111111');
      const siblingRun = join(root, 'run-sibling-22222222-2222-4222-8222-222222222222');
      const siblingOther = join(root, 'elanous-win-sign-other');
      mkdirSync(join(runDir, 'src'), { recursive: true });
      mkdirSync(siblingRun, { recursive: true });
      mkdirSync(siblingOther, { recursive: true });
      writeFileSync(join(runDir, 'src', 'artifact.tmp'), 'delete-me');
      writeFileSync(join(siblingRun, 'keep.txt'), 'keep-sibling-run');
      writeFileSync(join(siblingOther, 'keep.txt'), 'keep-sibling-other');

      const cleanupScript = buildRemoteCleanupCommand(runDir);
      const cleanRes = spawnSync(
        'pwsh',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(cleanupScript)],
        { encoding: 'utf8', timeout: windowsSignPolicy().command_timeout_ms },
      );
      expect(cleanRes.status).toBe(0);
      expect(cleanRes.stdout).toContain('"event":"windows.sign.cleaned"');
      expect(existsSync(runDir)).toBe(false);
      expect(existsSync(siblingRun)).toBe(true);
      expect(readFileSync(join(siblingRun, 'keep.txt'), 'utf8')).toBe('keep-sibling-run');
      expect(existsSync(siblingOther)).toBe(true);
      expect(readFileSync(join(siblingOther, 'keep.txt'), 'utf8')).toBe('keep-sibling-other');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, REAL_PWSH_TIMEOUT_MS);
});

describe('DESKTOP-WIN-SIGN-RAIL r5-review requirements', () => {
  test('1) tree-kill harness uses literal @\'...\'@ here-string with TS-embedded pidFile literal (never expanding @"..."@ that blanks $p / $p.Id)', () => {
    const samplePidFile = 'C:\\temp\\win-sign-r5\\grandchild.pid';
    const harness = buildTreeKillHarnessScript({
      childScriptPath: 'C:\\repo\\apps\\desktop\\build\\win-sign-logon-child.ps1',
      pidFile: samplePidFile,
      workDir: 'C:\\temp\\win-sign-r5',
      timeoutMs: 3_000,
      pipeDrainMs: 1_500,
    });
    expect(harness).toContain("$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'");
    expect(harness).toContain('-OutputFormat Text');
    expect(harness).not.toContain('$childCode = @"');
    expect(harness).toContain("$childCode = @'\n");
    expect(harness).toContain("\n'@\n");
    const literalMatch = /\$childCode = @'\n([\s\S]*?)\n'@/.exec(harness);
    expect(literalMatch).not.toBeNull();
    const childBody = literalMatch![1]!;
    expect(childBody).toContain("$p = Start-Process -FilePath 'ping.exe' -ArgumentList @('-t','127.0.0.1') -NoNewWindow -PassThru");
    expect(childBody).toContain(`Set-Content -LiteralPath '${samplePidFile}' -Value $p.Id`);
    expect(childBody).not.toContain('$pidPath');
  });

  test('2a) win-sign-logon-child.ps1 has 0 Remove-Item on guessed profile dir, rejects existing profile dir collisions before New-LocalUser, and removes profile ONLY via CIM Win32_UserProfile Remove-CimInstance', () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    // Zero Remove-Item calls anywhere in win-sign-logon-child.ps1 (no guessed profile path deletion)
    expect(ps1).not.toMatch(/Remove-Item/i);

    // Pre-creation collision check & retry loop before New-LocalUser
    expect(ps1).toContain('function Select-EphemeralUserAndProfile');
    expect(ps1).toContain('Test-Path -LiteralPath $candidateDir');
    const selectCallIdx = ps1.indexOf('Select-EphemeralUserAndProfile -ProfilesRoot');
    const newLocalUserIdx = ps1.indexOf('New-LocalUser `');
    expect(selectCallIdx).not.toBe(-1);
    expect(newLocalUserIdx > selectCallIdx).toBe(true);

    // Profile deletion in finally is strictly via CIM Win32_UserProfile LocalPath + Remove-CimInstance
    const finallyIdx = ps1.lastIndexOf('} finally {');
    expect(finallyIdx).not.toBe(-1);
    const finallyBlock = ps1.slice(finallyIdx);
    expect(finallyBlock).toContain('Get-CimInstance -ClassName Win32_UserProfile');
    expect(finallyBlock).toContain('LocalPath');
    expect(finallyBlock).toContain('Remove-CimInstance -InputObject $prof');
    expect(finallyBlock).not.toMatch(/Remove-Item/i);
  });

  test.skipIf(!HAS_PWSH)('2b) real pwsh Select-EphemeralUserAndProfile rejects colliding profile folders, picks next unused name, preserves existing dirs, and throws when attempts exhausted', () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r5-profile-collision-'));
    try {
      const ps1Path = join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1');
      const collideA = join(root, 'esgn_collide001');
      const collideB = join(root, 'esgn_collide002');
      mkdirSync(collideA, { recursive: true });
      mkdirSync(collideB, { recursive: true });
      writeFileSync(join(collideA, 'user-data.txt'), 'preserve-a');
      writeFileSync(join(collideB, 'user-data.txt'), 'preserve-b');

      const probe = [
        '$ErrorActionPreference = "Stop"',
        'Set-StrictMode -Version Latest',
        `$parseErrors = $null`,
        `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$null, [ref]$parseErrors)`,
        'if ($parseErrors -and $parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }',
        `$fnAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Select-EphemeralUserAndProfile' }, $true)`,
        'if (-not $fnAst) { throw "Select-EphemeralUserAndProfile not found" }',
        'Invoke-Expression $fnAst.Extent.Text',
        '$script:idx = 0',
        '$candidates = @("esgn_collide001", "esgn_collide002", "esgn_fresh003")',
        `$sel = Select-EphemeralUserAndProfile -ProfilesRoot '${root.replace(/'/g, "''")}' -MaxAttempts 5 -NameGenerator { $c = $candidates[$script:idx]; $script:idx++; return $c } -AccountExists { param($n) $false }`,
        '$exhausted = $false',
        'try {',
        `  $null = Select-EphemeralUserAndProfile -ProfilesRoot '${root.replace(/'/g, "''")}' -MaxAttempts 2 -NameGenerator { "esgn_collide001" } -AccountExists { param($n) $false }`,
        '} catch {',
        '  $exhausted = $true',
        '}',
        '@{ userName = $sel.UserName; profileDir = $sel.ProfileDir; attemptsUsed = $script:idx; exhaustedThrew = $exhausted } | ConvertTo-Json -Compress',
      ].join('\n');

      const res = spawnSync(
        'pwsh',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(probe)],
        { encoding: 'utf8', timeout: windowsSignPolicy().command_timeout_ms },
      );
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim()) as {
        userName: string;
        profileDir: string;
        attemptsUsed: number;
        exhaustedThrew: boolean;
      };
      expect(parsed.userName).toBe('esgn_fresh003');
      expect(parsed.profileDir).toBe(join(root, 'esgn_fresh003'));
      expect(parsed.attemptsUsed).toBe(3);
      expect(parsed.exhaustedThrew).toBe(true);
      expect(readFileSync(join(collideA, 'user-data.txt'), 'utf8')).toBe('preserve-a');
      expect(readFileSync(join(collideB, 'user-data.txt'), 'utf8')).toBe('preserve-b');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, REAL_PWSH_TIMEOUT_MS);

  test('3) preflight stub .ps1 written to disk is valid PowerShell Write-Output \'<json>\' (never raw JSON)', () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r5-preflight-stub-'));
    try {
      const stubPath = join(root, 'apps', 'desktop', 'build', 'win-sign-logon-preflight.ps1');
      mkdirSync(join(root, 'apps', 'desktop', 'build'), { recursive: true });
      const payload = '{"dpapi":true,"logonType":"interactive-script","next":"direct"}';
      writeFileSync(stubPath, `Write-Output '${payload}'\n`);

      const onDisk = readFileSync(stubPath, 'utf8');
      expect(onDisk.trim().startsWith('{')).toBe(false);
      const match = /^Write-Output\s+'(\{[^\r\n']+\})'\r?\n?$/.exec(onDisk);
      expect(match).not.toBeNull();
      expect(parsePreflightReport(match![1]!)).toEqual({
        dpapi: true,
        logonType: 'interactive-script',
        next: 'direct',
      });
      if (HAS_PWSH) {
        const execRes = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', stubPath], { encoding: 'utf8' });
        expect(execRes.status).toBe(0);
        expect(parsePreflightReport(execRes.stdout)).toEqual({
          dpapi: true,
          logonType: 'interactive-script',
          next: 'direct',
        });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('DESKTOP-WIN-SIGN-RAIL r6-review requirements', () => {
  test('1) PowerShell sources have 0 unbraced variable-colon references (excluding env:/script:/global:) and okCmd braces ${u}:${len}', () => {
    const unbracedVarColonRe = /\$(?!(?:env|script|global):)[A-Za-z_]+:/gi;
    const filesToCheck = [
      join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'),
      join(import.meta.dir, './desktop-win-sign-node.ts'),
      join(import.meta.dir, './desktop-win-sign-node.test.ts'),
    ];
    for (const filePath of filesToCheck) {
      const content = readFileSync(filePath, 'utf8');
      const matches = content.match(unbracedVarColonRe) ?? [];
      expect(matches).toEqual([]);
    }
    const testSrc = readFileSync(join(import.meta.dir, './desktop-win-sign-node.test.ts'), 'utf8');
    expect(testSrc).toContain('EPHEMERAL_OK:${u}:${len}');
  });

  test('2a) finally cleanup failures (SID/CIM/LocalUser) are reported in JSON cleanup field + stderr and recorded as warnings by desktop-win-sign without losing child outcome', async () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    expect(ps1).toContain('function Invoke-EphemeralCleanup');
    expect(ps1).toContain('windows.logon_child.result');
    expect(ps1).toContain('win-sign-logon-child cleanup failed:');
    expect(ps1).toContain('sid-lookup-failed');
    expect(ps1).toContain('profile-remove-failed');
    expect(ps1).toContain('local-user-remove-failed');
    const finallyIdx = ps1.lastIndexOf('} finally {');
    expect(finallyIdx).not.toBe(-1);
    const finallyBlock = ps1.slice(finallyIdx);
    expect(finallyBlock).toContain('Invoke-EphemeralCleanup');
    expect(finallyBlock).toContain('cleanup');
    expect(finallyBlock).not.toMatch(/Get-CimInstance[\s\S]*?-ErrorAction\s+SilentlyContinue/i);
    expect(finallyBlock).not.toMatch(/Remove-LocalUser[\s\S]*?-ErrorAction\s+SilentlyContinue/i);

    const root = mkdtempSync(join(tmpdir(), 'win-sign-r6-cleanup-warn-'));
    try {
      const fx = createFixture(root);
      const signedBytes = 'SIGNED-EXE-WITH-CLEANUP-WARN';
      const signedSha = sha256Hex(signedBytes);
      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') {
          const dst = args.at(-1)!;
          fakeScp(dst, signedBytes);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'ssh') {
          const cmd = decodeSshScript(args);
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: false, logonType: 'network', next: 'logon-child' }), stderr: '' };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            return {
              status: 0,
              stdout: [
                JSON.stringify({
                  event: 'windows.installer.verified',
                  installer: `C:\\elanous-win-sign\\release\\${fx.exeName}`,
                  signature: 'valid',
                  timestamped: true,
                  sha256: signedSha,
                }),
                JSON.stringify({
                  event: 'windows.logon_child.result',
                  cleanup: {
                    status: 'failed',
                    reason: `profile-remove-failed: Remove-CimInstance denied (tok=${FAKE_SECRETS.AZURE_CLIENT_SECRET})`,
                  },
                }),
              ].join('\n'),
              stderr: `win-sign-logon-child cleanup failed: profile-remove-failed: Remove-CimInstance denied (tok=${FAKE_SECRETS.AZURE_CLIENT_SECRET})\n`,
            };
          }
          return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const facts = makeFacts([
        { host: 'synth-win-r6-clean', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      const res = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(res.outcome).toBe('ok');
      expect(res.signed).toBe(true);
      expect(res.warning).toBe(true);
      expect(res.cleanup?.status).toBe('failed');
      expect(res.cleanup?.reason).toContain('Remove-CimInstance denied');
      expect(res.warnings?.some((w) => w.includes('cleanup failed') && w.includes('Remove-CimInstance denied'))).toBe(true);
      expect(res.summary).toContain('cleanup failed');
      expect(JSON.stringify(res)).not.toContain(FAKE_SECRETS.AZURE_CLIENT_SECRET);

      // Direct parser checks: stderr-only fallback and cleanup ok
      expect(parseLogonChildCleanup('', 'win-sign-logon-child cleanup failed: sid-lookup-failed: IdentityNotMappedException')).toEqual({
        status: 'failed',
        reason: 'sid-lookup-failed: IdentityNotMappedException',
      });
      expect(parseLogonChildCleanup('{"event":"windows.logon_child.result","cleanup":{"status":"ok"}}\n', '')).toEqual({
        status: 'ok',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(!HAS_PWSH)('2b) real pwsh Invoke-EphemeralCleanup reports injected Remove-CimInstance failure and SID lookup failure as cleanup failed while still calling Remove-LocalUser', () => {
    const ps1Path = join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1');
    const probe = [
      '$ErrorActionPreference = "Stop"',
      'Set-StrictMode -Version Latest',
      '$parseErrors = $null',
      `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$null, [ref]$parseErrors)`,
      'if ($parseErrors -and $parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }',
      `$fnAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-EphemeralCleanup' }, $true)`,
      'if (-not $fnAst) { throw "Invoke-EphemeralCleanup not found" }',
      'Invoke-Expression $fnAst.Extent.Text',
      '$script:userRemoved = $false',
      '$cimFail = Invoke-EphemeralCleanup -UserName "esgn_test01" -Sid "S-1-5-21-1-2-3-9999" -WorkDir "" -AclGranted $false -MaxRetries 1 -RetryDelayMs 0 -GetProfiles { param($s) @([pscustomobject]@{ LocalPath = "D:\\Profiles\\esgn_test01"; Special = $false }) } -RemoveProfile { param($p) throw "injected Remove-CimInstance failure" } -RemoveUser { param($u) $script:userRemoved = $true }',
      '$sidFail = Invoke-EphemeralCleanup -UserName "esgn_test02" -Sid "" -SidError "injected SID lookup failure" -WorkDir "" -AclGranted $false -MaxRetries 1 -RetryDelayMs 0 -GetProfiles { param($s) @() } -RemoveProfile { param($p) } -RemoveUser { param($u) }',
      '$okRes = Invoke-EphemeralCleanup -UserName "esgn_test03" -Sid "S-1-5-21-1-2-3-9998" -WorkDir "" -AclGranted $false -MaxRetries 1 -RetryDelayMs 0 -GetProfiles { param($s) @([pscustomobject]@{ LocalPath = "D:\\Profiles\\esgn_test03"; Special = $false }) } -RemoveProfile { param($p) } -RemoveUser { param($u) }',
      '@{ cimFail = $cimFail; userRemoved = $script:userRemoved; sidFail = $sidFail; okRes = $okRes } | ConvertTo-Json -Compress -Depth 5',
    ].join('\n');
    const res = spawnSync(
      'pwsh',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(probe)],
      { encoding: 'utf8', timeout: windowsSignPolicy().command_timeout_ms },
    );
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout.trim()) as {
      cimFail: { status: string; reason?: string };
      userRemoved: boolean;
      sidFail: { status: string; reason?: string };
      okRes: { status: string; reason?: string | null };
    };
    expect(parsed.cimFail.status).toBe('failed');
    expect(parsed.cimFail.reason).toContain('injected Remove-CimInstance failure');
    expect(parsed.userRemoved).toBe(true);
    expect(parsed.sidFail.status).toBe('failed');
    expect(parsed.sidFail.reason).toContain('injected SID lookup failure');
    expect(parsed.okRes.status).toBe('ok');
  }, REAL_PWSH_TIMEOUT_MS);

  test('3a) win-sign-logon-child.ps1 resolves real profile path via LoadUserProfileW / CIM Win32_UserProfile.LocalPath (never guessed parent-relative path) and exits 77 -> skip_windows when unresolvable', async () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    expect(ps1).toContain('LoadUserProfileW');
    expect(ps1).toContain('GetUserProfileDirectoryW');
    expect(ps1).toContain('UnloadUserProfile');
    expect(ps1).toContain('function Resolve-EphemeralProfilePath');
    expect(ps1).toContain('Win32_UserProfile');
    expect(ps1).toContain('$resolvedProfileDir');
    expect(ps1).not.toContain('$ephemeralProfileDir = $selected.ProfileDir');
    expect(ps1).toContain("$childEnv['USERPROFILE'] = $resolvedProfileDir");
    expect(ps1).toContain("$childEnv['APPDATA'] = Join-Path $resolvedProfileDir");
    expect(ps1).toContain("$childEnv['TEMP'] = Join-Path $resolvedProfileDir");

    const root = mkdtempSync(join(tmpdir(), 'win-sign-r6-profile-fail-'));
    try {
      const fx = createFixture(root);
      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') return { status: 0, stdout: '', stderr: '' };
        if (program === 'ssh') {
          const cmd = decodeSshScript(args);
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: false, logonType: 'network', next: 'logon-child' }), stderr: '' };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            return {
              status: 77,
              stdout: JSON.stringify({ event: 'windows.logon_child.result', cleanup: { status: 'ok' } }) + '\n',
              stderr: 'Refusing logon-child: unable to resolve real profile path for ephemeral user (logon-child-not-allowed)\n',
            };
          }
          return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const facts = makeFacts([
        { host: 'synth-win-r6-prof', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);
      const res = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(res.outcome).toBe('partial');
      expect(res.signed).toBe(false);
      expect(res.fallback).toBe('skip_windows');
      expect(res.fallbackReason).toBe('logon-child-not-allowed');
      expect(res.remoteCleaned).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(!HAS_PWSH)('3b) real pwsh Resolve-EphemeralProfilePath resolves redirected profile root via LoadUserProfile or first-logon CIM LocalPath and returns null when unresolvable', () => {
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r6-redirected-prof-'));
    try {
      const redirectedA = join(root, 'RedirectedProfilesA', 'esgn_real01');
      const redirectedB = join(root, 'RedirectedProfilesB', 'esgn_real02');
      mkdirSync(redirectedA, { recursive: true });
      mkdirSync(redirectedB, { recursive: true });
      const ps1Path = join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1');
      const probe = [
        '$ErrorActionPreference = "Stop"',
        'Set-StrictMode -Version Latest',
        '$parseErrors = $null',
        `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$null, [ref]$parseErrors)`,
        'if ($parseErrors -and $parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }',
        `$fnAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Resolve-EphemeralProfilePath' }, $true)`,
        'if (-not $fnAst) { throw "Resolve-EphemeralProfilePath not found" }',
        'Invoke-Expression $fnAst.Extent.Text',
        `$viaLoad = Resolve-EphemeralProfilePath -UserName "esgn_real01" -Sid "S-1-5-21-1-2-3-1001" -Password "p" -WorkDir '${root.replace(/'/g, "''")}' -LoadProfile { param($u,$p) '${redirectedA.replace(/'/g, "''")}' } -FirstLogonProbe { param($u,$p,$d,$m,$dr) $false } -QueryCimLocalPath { param($s) $null }`,
        '$script:probeCalled = $false',
        `$viaCim = Resolve-EphemeralProfilePath -UserName "esgn_real02" -Sid "S-1-5-21-1-2-3-1002" -Password "p" -WorkDir '${root.replace(/'/g, "''")}' -LoadProfile { param($u,$p) throw "SeRestorePrivilege not held" } -FirstLogonProbe { param($u,$p,$d,$m,$dr) $script:probeCalled = $true; $true } -QueryCimLocalPath { param($s) '${redirectedB.replace(/'/g, "''")}' }`,
        `$unresolved = Resolve-EphemeralProfilePath -UserName "esgn_real03" -Sid "S-1-5-21-1-2-3-1003" -Password "p" -WorkDir '${root.replace(/'/g, "''")}' -LoadProfile { param($u,$p) throw "load failed" } -FirstLogonProbe { param($u,$p,$d,$m,$dr) $false } -QueryCimLocalPath { param($s) $null }`,
        '@{ viaLoad = $viaLoad; viaCim = $viaCim; probeCalled = $script:probeCalled; unresolvedIsNull = ($null -eq $unresolved) } | ConvertTo-Json -Compress',
      ].join('\n');
      const res = spawnSync(
        'pwsh',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(probe)],
        { encoding: 'utf8', timeout: windowsSignPolicy().command_timeout_ms },
      );
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim()) as {
        viaLoad: string;
        viaCim: string;
        probeCalled: boolean;
        unresolvedIsNull: boolean;
      };
      expect(parsed.viaLoad).toBe(redirectedA);
      expect(parsed.viaCim).toBe(redirectedB);
      expect(parsed.probeCalled).toBe(true);
      expect(parsed.unresolvedIsNull).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, REAL_PWSH_TIMEOUT_MS);
});

describe('DESKTOP-WIN-SIGN-RAIL r7-sweep requirements', () => {
  test('1a) startup orphan profile sweep filters by ephemeral prefix + missing account before New-LocalUser, reports orphanSweep{found,removed,failed}, keeps cleanup warning + child success, and protects non-prefix/live profiles', async () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');
    // Source assertions (run on all hosts including non-pwsh hosts)
    expect(ps1).toContain("$script:EPHEMERAL_USER_PREFIX = 'esgn_'");
    expect(ps1).toContain('function Invoke-OrphanProfileSweep');
    expect(ps1).not.toMatch(/Remove-Item/i);

    const sweepCallIdx = ps1.indexOf('Invoke-OrphanProfileSweep -Prefix $script:EPHEMERAL_USER_PREFIX');
    const selectCallIdx = ps1.indexOf('Select-EphemeralUserAndProfile -ProfilesRoot');
    const newLocalUserIdx = ps1.indexOf('New-LocalUser `');
    expect(sweepCallIdx).not.toBe(-1);
    expect(selectCallIdx).not.toBe(-1);
    expect(newLocalUserIdx).not.toBe(-1);
    expect(sweepCallIdx < selectCallIdx).toBe(true);
    expect(sweepCallIdx < newLocalUserIdx).toBe(true);

    const sweepFnStart = ps1.indexOf('function Invoke-OrphanProfileSweep');
    const sweepFnEnd = ps1.indexOf('\nfunction ', sweepFnStart + 1);
    const sweepFnBody = sweepFnEnd > sweepFnStart ? ps1.slice(sweepFnStart, sweepFnEnd) : ps1.slice(sweepFnStart);
    expect(sweepFnBody).toContain('Get-CimInstance -ClassName Win32_UserProfile');
    expect(sweepFnBody).toContain('Remove-CimInstance -InputObject');
    expect(sweepFnBody).toContain('$leaf -notmatch $namePattern');
    expect(sweepFnBody).toContain('$profSid.StartsWith($machineSidPrefix, [StringComparison]::OrdinalIgnoreCase)');
    expect(sweepFnBody).toContain('Get-LocalUser');
    expect(sweepFnBody).toContain('AccountExists');
    expect(sweepFnBody).toContain('Special');
    expect(sweepFnBody).toContain('Loaded');

    const finallyIdx = ps1.lastIndexOf('} finally {');
    expect(finallyIdx).not.toBe(-1);
    const finallyBlock = ps1.slice(finallyIdx);
    expect(finallyBlock).toContain('orphanSweep');

    // Two-run node test:
    // Run 1: injected cleanup failure -> outcome ok (child success preserved) + warning + cleanup failed + orphanSweep(0,0,0)
    // Run 2: next run startup sweeps that orphan -> outcome ok + orphanSweep(found:1, removed:1, failed:0) + non-prefix profiles untouched
    const root = mkdtempSync(join(tmpdir(), 'win-sign-r7-orphan-sweep-'));
    try {
      const fx = createFixture(root);
      const signedBytes = 'SIGNED-EXE-R7-ORPHAN-SWEEP';
      const signedSha = sha256Hex(signedBytes);
      let buildCallCount = 0;

      const runner: WinSignCommandRunner = (program, args) => {
        if (program === 'eln') return { status: 0, stdout: secretEnvStdout(FAKE_SECRETS), stderr: '' };
        if (program === 'git') {
          writeFileSync(args[args.indexOf('-o') + 1]!, 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') {
          const dst = args.at(-1)!;
          fakeScp(dst, signedBytes);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'ssh') {
          const cmd = decodeSshScript(args);
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            return { status: 0, stdout: JSON.stringify({ dpapi: false, logonType: 'network', next: 'logon-child' }), stderr: '' };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            buildCallCount++;
            const verifiedLine = JSON.stringify({
              event: 'windows.installer.verified',
              installer: `C:\\elanous-win-sign\\release\\${fx.exeName}`,
              signature: 'valid',
              timestamped: true,
              sha256: signedSha,
            });
            if (buildCallCount === 1) {
              return {
                status: 0,
                stdout: [
                  verifiedLine,
                  JSON.stringify({
                    event: 'windows.logon_child.result',
                    cleanup: { status: 'failed', reason: 'profile-remove-failed: injected Remove-CimInstance lock' },
                    orphanSweep: { found: 0, removed: 0, failed: 0 },
                  }),
                ].join('\n'),
                stderr: 'win-sign-logon-child cleanup failed: profile-remove-failed: injected Remove-CimInstance lock\n',
              };
            }
            return {
              status: 0,
              stdout: [
                verifiedLine,
                JSON.stringify({
                  event: 'windows.logon_child.result',
                  cleanup: { status: 'ok' },
                  orphanSweep: { found: 1, removed: 1, failed: 0 },
                }),
              ].join('\n'),
              stderr: '',
            };
          }
          return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
        }
        throw new Error(`Unexpected ${program}`);
      };
      const facts = makeFacts([
        { host: 'synth-win-r7-sweep', roles: [], tags: ['role:win-sign', 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'test' } as never,
      ]);

      const run1 = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(run1.outcome).toBe('ok');
      expect(run1.signed).toBe(true);
      expect(run1.warning).toBe(true);
      expect(run1.cleanup).toEqual({
        status: 'failed',
        reason: 'profile-remove-failed: injected Remove-CimInstance lock',
      });
      expect(run1.orphanSweep).toEqual({
        found: 0,
        removed: 0,
        failed: 0,
      });

      const run2 = await runDesktopWinSign(fx.context, { run: runner, facts });
      expect(run2.outcome).toBe('ok');
      expect(run2.signed).toBe(true);
      expect(run2.warning).toBeUndefined();
      expect(run2.cleanup).toEqual({ status: 'ok' });
      expect(run2.orphanSweep).toEqual({
        found: 1,
        removed: 1,
        failed: 0,
      });

      expect(parseLogonChildOrphanSweep('{"event":"windows.logon_child.result","orphanSweep":{"found":2,"removed":1,"failed":1}}\n')).toEqual({
        found: 2,
        removed: 1,
        failed: 1,
      });
      expect(parseLogonChildOrphanSweep('{"event":"windows.logon_child.result","cleanup":{"status":"ok"}}\n')).toBeNull();
      expect(parseLogonChildOrphanSweep('{"event":"windows.logon_child.result","orphanSweep":{"found":-1,"removed":0,"failed":0}}\n')).toBeNull();

      const serialized = JSON.stringify({ run1, run2 });
      for (const value of Object.values(FAKE_SECRETS)) {
        expect(serialized).not.toContain(value);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(!HAS_PWSH)('1b) real pwsh: injected cleanup failure leaves orphan profile while keeping success, then next-run Invoke-OrphanProfileSweep removes only that orphan (orphanSweep.removed=1) and leaves outside-prefix and live-account profiles untouched', () => {
    const ps1Path = join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1');
    const probe = [
      '$ErrorActionPreference = "Stop"',
      'Set-StrictMode -Version Latest',
      '$parseErrors = $null',
      `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$null, [ref]$parseErrors)`,
      'if ($parseErrors -and $parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }',
      "foreach ($varName in @('$script:EPHEMERAL_USER_PREFIX', '$script:EPHEMERAL_USER_RANDOM_BYTES', '$script:EPHEMERAL_USER_HEX_LENGTH')) {",
      '  $assignAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq $varName }, $true)',
      '  if (-not $assignAst) { throw "Missing assignment: $varName" }',
      '  Invoke-Expression $assignAst.Extent.Text',
      '}',
      `$cleanupFnAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-EphemeralCleanup' }, $true)`,
      'if (-not $cleanupFnAst) { throw "Invoke-EphemeralCleanup not found" }',
      'Invoke-Expression $cleanupFnAst.Extent.Text',
      `$sweepFnAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-OrphanProfileSweep' }, $true)`,
      'if (-not $sweepFnAst) { throw "Invoke-OrphanProfileSweep not found" }',
      'Invoke-Expression $sweepFnAst.Extent.Text',
      '$script:aliveUsers = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)',
      '[void]$script:aliveUsers.Add("esgn_a1b2c3d4e501")',
      '[void]$script:aliveUsers.Add("esgn_a1b2c3d4e502")',
      '[void]$script:aliveUsers.Add("Administrator")',
      '$script:profiles = @(',
      '  [pscustomobject]@{ SID = "S-1-5-21-1-2-3-5001"; LocalPath = "D:\\Profiles\\esgn_a1b2c3d4e501"; Special = $false; Loaded = $false },',
      '  [pscustomobject]@{ SID = "S-1-5-21-1-2-3-5002"; LocalPath = "D:\\Profiles\\esgn_a1b2c3d4e502"; Special = $false; Loaded = $false },',
      '  [pscustomobject]@{ SID = "S-1-5-21-1-2-3-500";  LocalPath = "C:\\Users\\Administrator"; Special = $false; Loaded = $false },',
      '  [pscustomobject]@{ SID = "S-1-5-21-1-2-3-5003"; LocalPath = "C:\\Users\\legacy_removed"; Special = $false; Loaded = $false },',
      '  [pscustomobject]@{ SID = "S-1-5-19";            LocalPath = "C:\\Windows\\ServiceProfiles\\LocalService"; Special = $true; Loaded = $true }',
      ')',
      '$run1Cleanup = Invoke-EphemeralCleanup -UserName "esgn_a1b2c3d4e501" -Sid "S-1-5-21-1-2-3-5001" -WorkDir "" -AclGranted $false -MaxRetries 1 -RetryDelayMs 0 -GetProfiles { param($s) @($script:profiles | Where-Object { $_.SID -eq $s }) } -RemoveProfile { param($p) throw "injected Remove-CimInstance failure" } -RemoveUser { param($u) [void]$script:aliveUsers.Remove($u) }',
      '$script:removedPaths = New-Object "System.Collections.Generic.List[string]"',
      '$run2Sweep = Invoke-OrphanProfileSweep -Prefix $script:EPHEMERAL_USER_PREFIX -HexLength $script:EPHEMERAL_USER_HEX_LENGTH -GetMachineSidPrefix { "S-1-5-21-1-2-3-" } -GetAllProfiles { @($script:profiles) } -AccountExists { param($u, $s) $script:aliveUsers.Contains($u) } -RemoveProfile { param($p) $script:removedPaths.Add($p.LocalPath); $script:profiles = @($script:profiles | Where-Object { $_.LocalPath -ne $p.LocalPath }) }',
      '$failSweep = Invoke-OrphanProfileSweep -Prefix $script:EPHEMERAL_USER_PREFIX -HexLength $script:EPHEMERAL_USER_HEX_LENGTH -GetMachineSidPrefix { "S-1-5-21-1-2-3-" } -GetAllProfiles { @([pscustomobject]@{ SID = "S-1-5-21-1-2-3-5099"; LocalPath = "D:\\Profiles\\esgn_a1b2c3d4e599"; Special = $false; Loaded = $false }) } -AccountExists { param($u, $s) $false } -RemoveProfile { param($p) throw "injected sweep remove failure" }',
      '@{ run1Cleanup = $run1Cleanup; run2Sweep = $run2Sweep; removedPaths = @($script:removedPaths); remainingPaths = @($script:profiles | ForEach-Object { $_.LocalPath }); failSweep = $failSweep } | ConvertTo-Json -Compress -Depth 5',
    ].join('\n');
    const res = spawnSync(
      'pwsh',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(probe)],
      { encoding: 'utf8', timeout: windowsSignPolicy().command_timeout_ms },
    );
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout.trim()) as {
      run1Cleanup: { status: string; reason?: string };
      run2Sweep: { found: number; removed: number; failed: number };
      removedPaths: string[];
      remainingPaths: string[];
      failSweep: { found: number; removed: number; failed: number };
    };
    expect(parsed.run1Cleanup.status).toBe('failed');
    expect(parsed.run1Cleanup.reason).toContain('injected Remove-CimInstance failure');
    expect(parsed.run2Sweep).toEqual({ found: 1, removed: 1, failed: 0 });
    expect(parsed.removedPaths).toEqual(['D:\\Profiles\\esgn_a1b2c3d4e501']);
    expect(parsed.remainingPaths).toEqual([
      'D:\\Profiles\\esgn_a1b2c3d4e502',
      'C:\\Users\\Administrator',
      'C:\\Users\\legacy_removed',
      'C:\\Windows\\ServiceProfiles\\LocalService',
    ]);
    expect(parsed.failSweep).toEqual({ found: 1, removed: 0, failed: 1 });
  }, REAL_PWSH_TIMEOUT_MS);
});

describe('DESKTOP-WIN-SIGN-RAIL r8-sid requirements', () => {
  test('1a) Invoke-OrphanProfileSweep narrows deletion to exact New-EphemeralUserName regex (^esgn_[0-9a-f]{N}$) and local machine SID prefix (S-1-5-21-<machine>-), skipping sweep when machine SID is unavailable', () => {
    const ps1 = readFileSync(join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1'), 'utf8');

    // Exact generation constants shared by New-EphemeralUserName and Invoke-OrphanProfileSweep
    expect(ps1).toContain("$script:EPHEMERAL_USER_PREFIX = 'esgn_'");
    expect(ps1).toContain('$script:EPHEMERAL_USER_RANDOM_BYTES = 6');
    expect(ps1).toContain('$script:EPHEMERAL_USER_HEX_LENGTH = $script:EPHEMERAL_USER_RANDOM_BYTES * 2');

    const genFnStart = ps1.indexOf('function New-EphemeralUserName');
    const genFnEnd = ps1.indexOf('\nfunction ', genFnStart + 1);
    const genFnBody = ps1.slice(genFnStart, genFnEnd);
    expect(genFnBody).toContain('New-Object byte[] $script:EPHEMERAL_USER_RANDOM_BYTES');

    const sweepFnStart = ps1.indexOf('function Invoke-OrphanProfileSweep');
    const sweepFnEnd = ps1.indexOf('\nfunction ', sweepFnStart + 1);
    const sweepFnBody = sweepFnEnd > sweepFnStart ? ps1.slice(sweepFnStart, sweepFnEnd) : ps1.slice(sweepFnStart);

    // (a) LocalPath folder name must match exact ^esgn_[0-9a-f]{N}$ pattern (no loose prefix StartsWith or .DOMAIN split)
    expect(sweepFnBody).toContain('[int]$HexLength = $script:EPHEMERAL_USER_HEX_LENGTH');
    expect(sweepFnBody).toContain("'^' + [regex]::Escape($Prefix) + '[0-9a-f]{' + $HexLength + '}$'");
    expect(sweepFnBody).toContain('$leaf -notmatch $namePattern');
    expect(sweepFnBody).not.toContain('StartsWith($Prefix');
    expect(sweepFnBody).not.toContain("$leaf -split '\\.'");

    // (b) Profile SID must start with this machine's local SID prefix (S-1-5-21-<machine>-) + numeric RID
    expect(sweepFnBody).toContain('[scriptblock]$GetMachineSidPrefix');
    expect(sweepFnBody).toContain('^(S-1-5-21-\\d+-\\d+-\\d+)-\\d+$');
    expect(sweepFnBody).toContain('$profSid.StartsWith($machineSidPrefix, [StringComparison]::OrdinalIgnoreCase)');
    expect(sweepFnBody).toContain("($profSid.Substring($machineSidPrefix.Length) -notmatch '^\\d+$')");

    // Fail-closed skip when machine SID cannot be determined
    expect(sweepFnBody).toContain("skipped = 'machine-sid-unavailable'");
    const skipIdx = sweepFnBody.indexOf("skipped = 'machine-sid-unavailable'");
    const getAllProfilesCallIdx = sweepFnBody.indexOf('& $GetAllProfiles');
    expect(skipIdx).not.toBe(-1);
    expect(getAllProfilesCallIdx).not.toBe(-1);
    expect(skipIdx < getAllProfilesCallIdx).toBe(true);
  });

  test.skipIf(!HAS_PWSH)('1b) real pwsh Invoke-OrphanProfileSweep preserves domain SID + esgn_ folder on Translate failure, preserves esgn_x, removes local SID + exact name orphan, and skips sweep when machine SID is unavailable', () => {
    const ps1Path = join(import.meta.dir, '../../apps/desktop/build/win-sign-logon-child.ps1');
    const probe = [
      '$ErrorActionPreference = "Stop"',
      'Set-StrictMode -Version Latest',
      '$parseErrors = $null',
      `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$null, [ref]$parseErrors)`,
      'if ($parseErrors -and $parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }',
      "foreach ($varName in @('$script:EPHEMERAL_USER_PREFIX', '$script:EPHEMERAL_USER_RANDOM_BYTES', '$script:EPHEMERAL_USER_HEX_LENGTH')) {",
      '  $assignAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq $varName }, $true)',
      '  if (-not $assignAst) { throw "Missing assignment: $varName" }',
      '  Invoke-Expression $assignAst.Extent.Text',
      '}',
      "foreach ($fnName in @('New-EphemeralUserName', 'Invoke-OrphanProfileSweep')) {",
      '  $fnAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fnName }, $true)',
      '  if (-not $fnAst) { throw "Missing function: $fnName" }',
      '  Invoke-Expression $fnAst.Extent.Text',
      '}',
      '$sampleName = New-EphemeralUserName',
      '$script:profiles = @(',
      '  [pscustomobject]@{ SID = "S-1-5-21-999-888-777-4242"; LocalPath = "C:\\Users\\esgn_a1b2c3d4e5f6"; Special = $false; Loaded = $false },',
      '  [pscustomobject]@{ SID = "S-1-5-21-111-222-333-5002"; LocalPath = "C:\\Users\\esgn_x"; Special = $false; Loaded = $false },',
      '  [pscustomobject]@{ SID = "S-1-5-21-111-222-333-5003"; LocalPath = "C:\\Users\\esgn_b2c3d4e5f601.CORP"; Special = $false; Loaded = $false },',
      '  [pscustomobject]@{ SID = "S-1-5-21-111-222-333-5001"; LocalPath = "D:\\Profiles\\esgn_0123456789ab"; Special = $false; Loaded = $false }',
      ')',
      '$script:removedPaths = New-Object "System.Collections.Generic.List[string]"',
      '$sweep = Invoke-OrphanProfileSweep -Prefix $script:EPHEMERAL_USER_PREFIX -HexLength $script:EPHEMERAL_USER_HEX_LENGTH -GetMachineSidPrefix { "S-1-5-21-111-222-333-" } -GetAllProfiles { @($script:profiles) } -AccountExists { param($u, $s) $false } -RemoveProfile { param($p) $script:removedPaths.Add($p.LocalPath); $script:profiles = @($script:profiles | Where-Object { $_.LocalPath -ne $p.LocalPath }) }',
      '$script:skippedRemoved = 0',
      '$skippedNull = Invoke-OrphanProfileSweep -Prefix $script:EPHEMERAL_USER_PREFIX -HexLength $script:EPHEMERAL_USER_HEX_LENGTH -GetMachineSidPrefix { $null } -GetAllProfiles { @([pscustomobject]@{ SID = "S-1-5-21-111-222-333-5099"; LocalPath = "D:\\Profiles\\esgn_deadbeef1234"; Special = $false; Loaded = $false }) } -AccountExists { param($u, $s) $false } -RemoveProfile { param($p) $script:skippedRemoved++ }',
      '$skippedThrow = Invoke-OrphanProfileSweep -Prefix $script:EPHEMERAL_USER_PREFIX -HexLength $script:EPHEMERAL_USER_HEX_LENGTH -GetMachineSidPrefix { throw "local sam unavailable" } -GetAllProfiles { @([pscustomobject]@{ SID = "S-1-5-21-111-222-333-5099"; LocalPath = "D:\\Profiles\\esgn_deadbeef1234"; Special = $false; Loaded = $false }) } -AccountExists { param($u, $s) $false } -RemoveProfile { param($p) $script:skippedRemoved++ }',
      '@{ sampleName = $sampleName; sweep = $sweep; removedPaths = @($script:removedPaths); remainingPaths = @($script:profiles | ForEach-Object { $_.LocalPath }); skippedNull = $skippedNull; skippedThrow = $skippedThrow; skippedRemoved = $script:skippedRemoved } | ConvertTo-Json -Compress -Depth 5',
    ].join('\n');
    const res = spawnSync(
      'pwsh',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(probe)],
      { encoding: 'utf8', timeout: windowsSignPolicy().command_timeout_ms },
    );
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout.trim()) as {
      sampleName: string;
      sweep: { found: number; removed: number; failed: number; skipped?: string };
      removedPaths: string[];
      remainingPaths: string[];
      skippedNull: { found: number; removed: number; failed: number; skipped?: string };
      skippedThrow: { found: number; removed: number; failed: number; skipped?: string };
      skippedRemoved: number;
    };
    expect(parsed.sampleName).toMatch(/^esgn_[0-9a-f]{12}$/);
    expect(parsed.sweep).toEqual({ found: 1, removed: 1, failed: 0 });
    expect(parsed.removedPaths).toEqual(['D:\\Profiles\\esgn_0123456789ab']);
    expect(parsed.remainingPaths).toEqual([
      'C:\\Users\\esgn_a1b2c3d4e5f6',
      'C:\\Users\\esgn_x',
      'C:\\Users\\esgn_b2c3d4e5f601.CORP',
    ]);
    expect(parsed.skippedNull).toEqual({ found: 0, removed: 0, failed: 0, skipped: 'machine-sid-unavailable' });
    expect(parsed.skippedThrow).toEqual({ found: 0, removed: 0, failed: 0, skipped: 'machine-sid-unavailable' });
    expect(parsed.skippedRemoved).toBe(0);
  }, REAL_PWSH_TIMEOUT_MS);
});

const validProof = `Signature Index: 0  (Primary Signature)
Signer's certificate:
    Signer #0:
    Subject: CN=Fixture Publisher,O=Fixture
    Issuer: /CN=Fixture CA
Timestamp Verified by:
    Subject: /CN=Fixture TSA
Timestamp Server Signature verification: ok
Signature verification: ok
Number of verified signatures: 1
Succeeded`;
const realProof = readFileSync(join(import.meta.dir, 'fixtures/elanous-0416-verify-msroot.txt'), 'utf8');
const failedProof = readFileSync(join(import.meta.dir, 'fixtures/elanous-0416-verify.txt'), 'utf8');
describe('Windows feed system CA bundle', () => {
  const system = loadFeedPolicy().windows_authenticode.trust_bundle.system;
  const mac = '/etc/ssl/cert.pem';
  const debian = '/etc/ssl/certs/ca-certificates.crt';
  const rpm = '/etc/pki/tls/certs/ca-bundle.crt';

  for (const path of [mac, debian, rpm]) {
    test(`selects ${path} when it alone exists`, () => {
      expect(systemCaBundle(system, candidate => candidate === path, 'linux')).toBe(path);
    });
  }
  test('skips directories and selects the first readable file', () => {
    expect(systemCaBundle([import.meta.dir, import.meta.path, join(import.meta.dir, 'fixtures/elanous-0416-verify.txt')], undefined, 'linux')).toBe(import.meta.path);
  });
  test('explains why Windows cannot discover a release host CA bundle', () => {
    expect(() => systemCaBundle(system, () => true, 'win32')).toThrow('staging runs on the release host');
  });
  test('prefers the first available candidate', () => {
    expect(systemCaBundle(system, () => true, 'linux')).toBe(mac);
    expect(systemCaBundle(system, path => path !== mac, 'linux')).toBe(debian);
  });
  test('rejects a host without any bundle', () => {
    expect(() => systemCaBundle(system, () => false, 'linux')).toThrow('No system CA bundle found');
  });
  test('accepts a legacy single path', () => {
    expect(systemCaBundle(debian, path => path === debian, 'linux')).toBe(debian);
  });
});

describe('Windows feed Authenticode at staging', () => {
  // Two cold graph CLI starts exceeded Bun's default 5s budget on Windows.
  const draftTimeoutMs = windowsSignPolicy().command_timeout_min_ms * 3;
  test('Atelier receipt in release story controls the skip line', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stage-story-'));
    try {
      const version = '0.4.18';
      const fx = createFixture(root, version);
      const next = join(root, 'next.md');
      writeFileSync(next, '# next\n\n## User\n\n- New Windows updates.\n');
      for (const present of [false, true]) {
        const outputs: GraphContext['outputs'] = { ...fx.context.outputs, publish: { outcome: 'ok' },
          ...(present ? { 'atelier-win-sign': { outcome: 'ok', version, commit: fx.commit } } : {}) };
        await runWindowsFeedNode({ ...fx.context, nodeId: 'desktop-win-feed-stage', outputs }, {
          log: () => {}, run: () => ({ status: 1, stdout: '', stderr: '' }),
          finish(node, _, result) { outputs[node] = result; return 0; },
        });
        const stage = outputs['desktop-win-feed-stage']!;
        expect(stage.notes).toEqual(present ? [] : ['atelier skipped: no receipt']);
        expect(String(stage.summary).includes('atelier skipped: no receipt')).toBe(!present);
        const child = spawnSync(process.execPath, [join(import.meta.dir, '../release-story/draft.ts'), '--graph'], {
          timeout: draftTimeoutMs, encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_RELEASE_NEXT_PATH: next,
            ELANOUS_GRAPH_CONTEXT: JSON.stringify({ input: fx.context.input, outputs }) },
        });
        expect(child.status).toBe(0);
        const report = readFileSync(join(root, 'release', version, 'story', 'announcement.md'), 'utf8');
        expect(report.match(/atelier: skipped \(no receipt\)/g) ?? []).toHaveLength(present ? 0 : 1);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, draftTimeoutMs * 2 + windowsSignPolicy().command_timeout_min_ms);

  test('logs and records missing Atelier evidence on the default route', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stage-no-atelier-'));
    try {
      const fx = createFixture(root, '0.4.18');
      const logs: string[] = [];
      let receipt: Record<string, unknown> = {};
      await runWindowsFeedNode({ ...fx.context, nodeId: 'desktop-win-feed-stage',
        outputs: { ...fx.context.outputs, 'version-release': { commit: fx.commit } } }, {
        log: line => logs.push(line),
        run: () => ({ status: 1, stdout: '', stderr: '' }),
        finish(_, __, result) { receipt = result; return 0; },
      });
      expect(logs).toEqual(['atelier skipped: no receipt']);
      expect(receipt.notes).toEqual(['atelier skipped: no receipt']);
      expect(receipt.refused).toEqual(['elanous']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  for (const [label, status, stdout, accepted, publisher = 'Fixture Publisher'] of [
    ['forged verified_event with unsigned bytes', 1, 'No signature found', false],
    ['HQ Microsoft root', 0, realProof, true, 'Elanvital AI'],
    ['HQ system bundle only', 1, failedProof, false, 'Elanvital AI'],
    ['HQ duplicate subject', 0, realProof.replace('Subject:', 'Subject: CN=Other\n\t\tSubject:'), false, 'Elanvital AI'],
    ['HQ wrong signer index', 0, realProof.replace('Signer #0:', 'Signer #1:'), false, 'Elanvital AI'],
    ['HQ TSA cannot substitute for publisher', 0, realProof, false, 'Microsoft Public RSA Time Stamping Authority'],
    ['valid installer', 0, validProof, true],
    ['missing verifier', null, '', false],
    ['wrong signer', 0, validProof.replace('Fixture Publisher', 'Other'), false],
    ['no timestamp', 0, validProof.replace('Timestamp Server Signature verification: ok', ''), false],
  ] as const) test(label, async () => {
    const root = mkdtempSync(join(tmpdir(), 'stage-auth-'));
    try {
      const version = '0.4.18';
      const fx = createFixture(root, version);
      const caBundle = join(root, 'fixture-ca.pem');
      writeFileSync(caBundle, 'fixture CA');
      const dir = join(fx.prepared, 'release-atelier');
      mkdirSync(dir);
      const installer = 'Atelier-0.4.18-windows-x64-setup.exe';
      writeFileSync(join(dir, installer), fx.unsignedExeBytes);
      writeFileSync(join(dir, 'windows.installer.verified.json'), JSON.stringify({
        event: 'windows.installer.verified', installer, commit: fx.commit, version,
        sha256: sha256Hex(fx.unsignedExeBytes), publisherCn: publisher, signature: 'valid', timestamped: true,
      }));
      const env = { ELANOUS_WINDOWS_SIGNING_PUBLISHER: publisher, ELANOUS_DESKTOP_FEED_SIGNING_KID: 'fixture',
        ELANOUS_DESKTOP_FEED_SIGNING_KEY: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
      const feedVault = feedKeyVault(env.ELANOUS_DESKTOP_FEED_SIGNING_KEY);
      let output: Record<string, unknown> = {};
      let checked: string | undefined;
      let bundle: string | undefined;
      let combined = false;
      await runWindowsFeedNode({ ...fx.context, nodeId: 'desktop-win-feed-stage', input: { version, previousVersion: '0.4.17', app: 'atelier' },
        outputs: { ...fx.context.outputs, 'version-release': { commit: fx.commit } } }, {
        trustedKeys: feedVault.trustedKeys,
        run: (_, args, __, ___, input) => {
          if (args[1] === 'desktop-update-key') return feedVault.run(args, input);
          if (args[0] === 'secret') return { status: 0, stdout: secretEnvStdout({ ELANOUS_WINDOWS_SIGNING_PUBLISHER: publisher }), stderr: '' };
          if (args[0] !== 'decisions' || args[1] !== 'raise') throw new Error('Unexpected command');
          const prior = getElanousConfigDirOverride();
          const source = getElanousConfigDirOverrideSource();
          const stateDir = join(root, 'isolated');
          setElanousConfigDir(stateDir);
          try {
            const cli = new Command();
            let stdout = '';
            registerDecisionsCommands(cli, { stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) },
              { log: line => { stdout = line; } });
            cli.parse(args, { from: 'user' });
            return { status: 0, stdout, stderr: '' };
          } finally {
            if (prior) setElanousConfigDir(prior, source);
            else resetElanousConfigDir();
          }
        },
        verifier: { platform: 'darwin', caBundle, run: (command, args) => {
          if (command === 'osslsigncode' && args[0] === 'verify' && args[1] === '-in') checked = args[2];
          bundle = args[args.indexOf('-CAfile') + 1];
          const trust = loadFeedPolicy().windows_authenticode.trust_bundle;
          const pem = readFileSync(bundle!, 'utf8');
          combined = args.includes('-CAfile') && args.includes('-TSA-CAfile') &&
            args[args.indexOf('-TSA-CAfile') + 1] === bundle &&
            pem.startsWith('fixture CA\n') &&
            pem.trimEnd().endsWith(trust.root_pem.trimEnd());
          return { status, stdout, stderr: '' };
        } },
        fetchFeed: async () => new Response(null, { status: 404 }),
        finish(_, __, result) { output = result; return 0; },
      });
      expect(combined).toBe(true);
      expect(existsSync(bundle!)).toBe(false);
      expect(checked?.endsWith(installer)).toBe(true);
      expect(checked).not.toBe(join(dir, installer));
      expect(output.outcome).toBe(accepted ? 'ok' : 'partial');
      if (accepted) {
        expect(checked).toBe(join(String(output.stagedDir), loadFeedPolicy().windows_stable_path, installer));
        expect(output.decisions).toEqual([]);
      } else {
        expect(output.feeds).toEqual([]);
        expect(output.decisions).toEqual([{ app: 'atelier', action: 'reverify', raised: true }]);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
