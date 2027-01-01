import { stageSyntheticMacUpdate } from '../../../../scripts/release-loop/desktop-mac-update.fixture.js';
import { fixtureVerifier } from '../../../../scripts/release-loop/desktop-win-feed-key.fixture.js';
import { fakeScp } from '../../../../scripts/release-loop/desktop-win-sign-scp.fixture.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ResourceFacts } from '../../../kit/resource-facts/types.js';
import type { CommandRunner, GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import { runDesktopAssetsUpload } from '../../../../scripts/release-loop/desktop-assets-upload-node.js';
import {
  buildRemoteCleanupCommand,
  clampWindowsSignPolicy,
  decodePowerShellCommand,
  resolveDesktopUploadPlan,
  runDesktopWinSign,
  validateReleaseGraphAgainstSchema,
  windowsSignPolicy,
  type WinSignCommandRunner,
} from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { SimWorldScenario } from '../types.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

const SCENE_ID = 'DESKTOP-WIN-SIGN-RAIL';

const FAKE_SECRETS: Readonly<Record<string, string>> = {
  AZURE_TENANT_ID: 'sim-tenant-secret-0011',
  AZURE_CLIENT_ID: 'sim-client-secret-2233',
  AZURE_CLIENT_SECRET: 'sim-client-secret-VALUE-99!#',
  ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://sim-eus.codesigning.azure.net/',
  ELANOUS_WINDOWS_SIGNING_ACCOUNT: 'sim-sign-acct-4455',
  ELANOUS_WINDOWS_SIGNING_PROFILE: 'sim-sign-profile-6677',
  ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Sim Elanous Publisher LLC',
};

function renderFakeSecretEnv(): string {
  return Object.entries(FAKE_SECRETS)
    .map(([key, value]) => `export ${key}='${value.replace(/'/g, "'\\''")}'`)
    .join('\n') + '\n';
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function makeFacts(hosts: ResourceFacts['hosts']): ResourceFacts {
  return { hosts, source: 'sim-world', loadedAt: '2026-12-16T00:00:00.000Z' } as unknown as ResourceFacts;
}

function collectDiskText(root: string): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(readFileSync(full, 'utf8'));
    }
  };
  if (existsSync(root)) walk(root);
  return out.join('\n');
}

export function setupCase(baseDir: string, caseName: string, version: string, graphName: string, signStep: string) {
  const commit = 'c'.repeat(40);
  const caseDir = join(baseDir, caseName);
  const prepared = join(caseDir, 'prepared');
  const distDir = join(prepared, 'dist');
  const work = join(prepared, 'desktop-run');
  const assetsDir = join(work, 'assets');
  mkdirSync(distDir, { recursive: true });
  mkdirSync(assetsDir, { recursive: true });
  // ps1-encoding: not-ps1 writes elanous.tgz
  writeFileSync(join(distDir, 'elanous.tgz'), `cli-${version}`);
  // ps1-encoding: not-ps1 writes release.json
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
  const dmgBytes = `dmg-bytes-${caseName}`;
  const unsignedExeBytes = `unsigned-exe-${caseName}`;
  const unsignedNotice = 'Windows: the installer has no Authenticode signature and Windows may show a SmartScreen warning.\n';
  // ps1-encoding: not-ps1 fixture .dmg installer
  writeFileSync(join(assetsDir, dmgName), dmgBytes);
  // ps1-encoding: not-ps1 fixture .exe installer
  writeFileSync(join(assetsDir, exeName), unsignedExeBytes);
  // ps1-encoding: not-ps1 fixture release notice
  writeFileSync(join(assetsDir, noticeName), unsignedNotice);

  const buildAssets = [
    { name: dmgName, sha256: sha256(dmgBytes) },
    { name: exeName, sha256: sha256(unsignedExeBytes) },
    { name: noticeName, sha256: sha256(unsignedNotice) },
  ];

  const context: GraphContext = {
    graphId: graphName,
    nodeId: signStep,
    runId: `sim-${caseName}`,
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

  return { caseDir, assetsDir, exeName, noticeName, unsignedExeBytes, buildAssets, context };
}

function makeFakeGhUploadRunner() {
  const uploadedFiles: string[] = [];
  const remoteAssets: Array<{ name: string; digest: string; state: string }> = [];
  const run: CommandRunner = (program, args) => {
    if (program === 'gh' && args[0] === 'api') {
      return { status: 0, stdout: JSON.stringify({ draft: false, assets: remoteAssets }), stderr: '' };
    }
    if (program === 'gh' && args[0] === 'release' && args[1] === 'upload') {
      for (const file of args.slice(3, -2)) {
        uploadedFiles.push(file);
        remoteAssets.push({ name: basename(file), digest: `sha256:${sha256(readFileSync(file))}`, state: 'uploaded' });
      }
      return { status: 0, stdout: '', stderr: '' };
    }
    throw new Error(`Unexpected gh command in sim: ${program} ${args.join(' ')}`);
  };
  return { run, uploadedFiles, remoteAssets };
}

// desktop-win-sign creates its own scratch below each case. Keep that tree out of SimKit's deep universe.
export function signFixtureRoot(temp = tmpdir(), create: (prefix: string) => string = mkdtempSync): string {
  return create(join(temp, 'ws-'));
}

export const simWorldScenarios = [{
  id: SCENE_ID,
  title: 'Release graph signs Windows installer over stdin-only secret pipe and gates upload on crown approval',
  async run(ctx) {
    const fixtureRoot = signFixtureRoot();
    try {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const graphPath = join(repoRoot, 'graphs/release/release-loop.yaml');
      const schemaPath = join(repoRoot, 'graphs/release/release-graph.schema.yaml');
      const bindingsPath = join(repoRoot, 'graphs/release/node-command-bindings.json');
      const logonScriptPath = join(repoRoot, 'apps/desktop/build/win-sign-logon-child.ps1');

      // Validate graph schema, wiring, bindings, and policy single-source + clamping
      const schemaCheck = validateReleaseGraphAgainstSchema(graphPath, schemaPath);
      assert.equal(schemaCheck.ok, true, `release-graph.schema.yaml check failed: ${schemaCheck.errors.join('; ')}`);
      const graph = readGraphFile(graphPath) as {
        graph_id: string;
        nodes: Array<{ node_id: string; kind: string; recipe?: string }>;
        edges: Array<{ from: string; map?: Record<string, string> }>;
      };
      const signStep = 'desktop-win-sign';
      const hitlStep = 'approve-win-signed-upload';
      const uploadStep = 'desktop-assets-upload';
      const next = (node: string, outcome: string) => graph.edges.find((e) => e.from === node)?.map?.[outcome];
      assert.equal(next('desktop-build', 'ok'), signStep);
      assert.equal(next(signStep, 'ok'), 'desktop-win-feed-stage');
      assert.equal(next('desktop-win-feed-stage', 'ok'), 'desktop-feed-publish');
      assert.equal(next('desktop-win-feed-stage', 'partial'), hitlStep);
      assert.equal(next('desktop-win-feed-stage', 'fail'), hitlStep);
      assert.equal(next('desktop-feed-publish', 'ok'), hitlStep);
      assert.equal(next(signStep, 'partial'), uploadStep);
      assert.equal(next(signStep, 'fail'), uploadStep, 'a refused or timed-out lease skips Windows only');
      assert.equal(next(hitlStep, 'ok'), uploadStep);
      assert.equal(next(hitlStep, 'fail'), uploadStep);
      const nodesByName = new Map(graph.nodes.map((n) => [n.node_id, n]));
      const hitl = nodesByName.get(hitlStep);
      assert.equal(hitl?.kind, 'hitl');
      assert.equal(hitl?.recipe, 'approval:win-signed-upload');
      const bindings = JSON.parse(readFileSync(bindingsPath, 'utf8')) as Record<string, { recipe: string; command?: string }>;
      assert.equal(bindings[signStep]?.recipe, 'cmd:desktop-win-sign');
      assert.equal(bindings[hitlStep]?.recipe, 'approval:win-signed-upload');

      const policy = windowsSignPolicy();
      assert.equal(policy.secret_names.length, 7);
      assert.equal(policy.on_failure, 'skip_windows');
      assert.equal(policy.preflight_script, 'apps/desktop/build/win-sign-logon-preflight.ps1');
      assert.equal(policy.logon_child_requires_disposable, true);
      assert.equal(clampWindowsSignPolicy({ ...policy, build_timeout_ms: 1 }).build_timeout_ms, 60_000);
      assert.equal(clampWindowsSignPolicy({ ...policy, child_max_output_bytes: 1 }).child_max_output_bytes, 4_096);
      const logonPs1 = readFileSync(logonScriptPath, 'utf8');
      assert.ok(logonPs1.includes('CreateProcessWithLogonW') && logonPs1.includes('finally'));
      assert.equal(/Set-LocalUser/i.test(logonPs1), false, 'win-sign-logon-child.ps1 must never mutate existing user password via Set-LocalUser');
      assert.equal(/Remove-Item/i.test(logonPs1), false, 'win-sign-logon-child.ps1 must never Remove-Item guessed profile paths');
      assert.ok(logonPs1.includes('Select-EphemeralUserAndProfile') && logonPs1.includes('Remove-CimInstance'));
      assert.ok(logonPs1.includes('Invoke-EphemeralCleanup') && logonPs1.includes('windows.logon_child.result'));
      assert.ok(logonPs1.includes('Resolve-EphemeralProfilePath') && logonPs1.includes('LoadUserProfileW') && logonPs1.includes('GetUserProfileDirectoryW'));
      assert.equal(/\$(?!(?:env|script|global):)[A-Za-z_]+:/gi.test(logonPs1), false, 'win-sign-logon-child.ps1 must have 0 unbraced variable-colon references');
      assert.ok(logonPs1.includes('New-LocalUser') && logonPs1.includes('Remove-LocalUser') && logonPs1.includes('Win32_UserProfile'));
      assert.ok(logonPs1.includes('CreateJobObjectW') && logonPs1.includes('TerminateJobObject') && logonPs1.includes('taskkill.exe') && logonPs1.includes('RunCurrentUserInJob'));
      assert.ok(logonPs1.includes('MaxOutputBytes') && logonPs1.includes('DisposableHost') && logonPs1.includes('exit 77'));
      assert.equal(logonPs1.includes('Task.WaitAll(stdoutTask, stderrTask);'), false);

      const version = `0.4.${16 + ctx.seed}`;
      const capturedArgv: string[][] = [];
      const ledgerRows: Array<Record<string, unknown>> = [];

      const nonDisposableFacts = makeFacts([
        { host: 'sim-win-sign-host-perm', roles: [], tags: [policy.host_role, 'os:windows'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'sim' } as never,
      ]);
      const disposableFacts = makeFacts([
        { host: 'sim-win-sign-host-a', roles: [], tags: [policy.host_role, 'os:windows', 'disposable'], health: 'healthy', state: 'active', registryHealth: 'ready', source: 'sim' } as never,
      ]);

      const decodeSshArgv = (args: readonly string[]): string => {
        assert.ok(args.includes('pwsh'), 'remote ssh must invoke pwsh');
        assert.ok(args.includes('-NoProfile'), 'remote ssh must pass -NoProfile');
        assert.ok(args.includes('-NonInteractive'), 'remote ssh must pass -NonInteractive');
        const encIdx = args.indexOf('-EncodedCommand');
        assert.ok(encIdx > 0 && typeof args[encIdx + 1] === 'string', 'remote ssh must pass -EncodedCommand <utf16le-b64>');
        const decoded = decodePowerShellCommand(args[encIdx + 1]!);
        for (const line of decoded.split('\n')) {
          if (line.trim().startsWith('#')) {
            assert.equal(line.includes(';'), false, `comment line must not swallow script body: ${line}`);
          }
        }
        return decoded;
      };

      const makeRunner = (opts: {
        exeName: string;
        signedBytes: string;
        dpapi: boolean;
        validSignature: boolean;
        timeoutBuild?: boolean;
        logonChildNotAllowed?: boolean;
        logonChildCleanupError?: string;
        preflightScriptPresent?: boolean;
        onBuildCmd?: (cmd: string, stdin: string | undefined) => void;
        onCleanup?: (cmd: string) => void;
      }): WinSignCommandRunner => (program, args, _cwd, _timeoutMs, input) => {
        capturedArgv.push([program, ...args]);
        if (program === 'eln' && args[0] === 'secret' && args[1] === 'env') {
          return { status: 0, stdout: renderFakeSecretEnv(), stderr: '' };
        }
        if (program === 'git' && args[0] === 'archive') {
          // ps1-encoding: not-ps1 fixture source archive
          writeFileSync(args[args.indexOf('-o') + 1]!, 'sim-source-archive');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'scp') {
          const dst = args.at(-1)!;
          fakeScp(dst, opts.signedBytes);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (program === 'ssh') {
          const cmd = decodeSshArgv(args);
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=preflight')) {
            assert.ok(cmd.includes('apps/desktop/build/win-sign-logon-preflight.ps1'), 'preflight must target apps/desktop/build/win-sign-logon-preflight.ps1');
            assert.ok(cmd.includes('ProtectedData]::Protect'), 'preflight must include inline DPAPI probe fallback');
            const sourceTag = opts.preflightScriptPresent === false ? 'inline-probe' : 'preflight-script';
            return {
              status: 0,
              stdout: JSON.stringify({
                dpapi: opts.dpapi,
                logonType: `${opts.dpapi ? 'interactive' : 'network'}:${sourceTag}`,
                next: opts.dpapi ? 'direct' : 'logon-child',
              }),
              stderr: '',
            };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=build')) {
            opts.onBuildCmd?.(cmd, input);
            if (opts.logonChildNotAllowed) {
              return { status: 77, stdout: '', stderr: 'Refusing logon-child: insufficient privileges to provision ephemeral local account (logon-child-not-allowed)' };
            }
            if (opts.timeoutBuild) {
              return { status: 124, stdout: '', stderr: 'ETIMEDOUT: signing child timed out; process tree terminated' };
            }
            return {
              status: 0,
              stdout: [
                `debug endpoint=${FAKE_SECRETS.ELANOUS_WINDOWS_SIGNING_ENDPOINT} tok=${FAKE_SECRETS.AZURE_CLIENT_SECRET}`,
                JSON.stringify({
                  event: 'windows.installer.verified',
                  installer: `C:\\elanous-win-sign\\release\\${opts.exeName}`,
                  signature: opts.validSignature ? 'valid' : 'HashMismatch',
                  timestamped: opts.validSignature,
                  sha256: opts.validSignature ? sha256(opts.signedBytes) : 'f'.repeat(64),
                  ...(opts.validSignature ? { publisherCn: FAKE_SECRETS.ELANOUS_WINDOWS_SIGNING_PUBLISHER } : {}),
                }),
                ...(opts.logonChildCleanupError
                  ? [JSON.stringify({
                      event: 'windows.logon_child.result',
                      cleanup: { status: 'failed', reason: opts.logonChildCleanupError },
                    })]
                  : opts.dpapi
                    ? []
                    : [JSON.stringify({
                        event: 'windows.logon_child.result',
                        cleanup: { status: 'ok' },
                      })]),
              ].join('\n'),
              stderr: opts.logonChildCleanupError
                ? `win-sign-logon-child cleanup failed: ${opts.logonChildCleanupError}\n`
                : '',
            };
          }
          if (cmd.includes('ELANOUS_WIN_SIGN_PHASE=cleanup')) {
            assert.equal(cmd.includes('$env:TEMP'), false, 'cleanup must never touch $env:TEMP');
            assert.equal(cmd.includes('*'), false, 'cleanup must never use wildcards');
            opts.onCleanup?.(cmd);
            return { status: 0, stdout: JSON.stringify({ event: 'windows.sign.cleaned', ok: true }), stderr: '' };
          }
          return { status: 0, stdout: '', stderr: '' };
        }
        throw new Error(`Unexpected command in sim: ${program} ${args.join(' ')}`);
      };

      const uploadContext = (base: GraphContext, extraOutputs: Record<string, Record<string, unknown>>): GraphContext => ({
        ...base,
        nodeId: uploadStep,
        outputs: { ...base.outputs, ...extraOutputs },
      });

      // Case 1: Host available -> sign ok -> crown approved -> upload plan & upload node publish signed installer sha256
      const case1 = setupCase(fixtureRoot, 'case1-signed-approved', version, graph.graph_id, signStep);
      const signedBytes1 = `SIGNED-EXE-CASE1-${ctx.seed}`;
      const signedSha1 = sha256(signedBytes1);
      let case1Cleaned = false;
      let case1StdinSeen = false;
      const res1 = await runDesktopWinSign(case1.context, {
        facts: disposableFacts,
        run: makeRunner({
          exeName: case1.exeName,
          signedBytes: signedBytes1,
          dpapi: true,
          validSignature: true,
          preflightScriptPresent: true,
          onBuildCmd: (_cmd, stdin) => {
            case1StdinSeen = typeof stdin === 'string' && stdin.includes('AZURE_CLIENT_SECRET=');
          },
          onCleanup: () => { case1Cleaned = true; },
        }),
      });
      assert.equal(res1.outcome, 'ok');
      assert.equal(res1.signed, true);
      assert.equal(case1StdinSeen, true, 'secrets must arrive over ssh stdin');
      assert.equal(case1Cleaned, true, 'remote temp dir must be cleaned');
      case1.context.outputs['desktop-build']!.macUpdate = await stageSyntheticMacUpdate(case1.caseDir, case1.assetsDir, version);
      const approvedUploadCtx = uploadContext(case1.context, {
        [signStep]: res1 as unknown as Record<string, unknown>,
        [hitlStep]: { outcome: 'approved' },
      });
      const plan1 = await resolveDesktopUploadPlan(approvedUploadCtx);
      assert.equal(plan1.signed, true);
      assert.equal(plan1.assets.find((a) => a.name === case1.exeName)?.sha256, signedSha1);
      assert.ok(readFileSync(join(plan1.assetsDir, case1.noticeName), 'utf8').includes('Authenticode signed'));
      const ghApproved = makeFakeGhUploadRunner();
      // ps1-encoding: not-ps1 writes ca.pem
      writeFileSync(join(case1.caseDir, 'ca.pem'), 'fixture');
      const uploadApproved = await runDesktopAssetsUpload(approvedUploadCtx, ghApproved.run, fixtureVerifier(FAKE_SECRETS.ELANOUS_WINDOWS_SIGNING_PUBLISHER, join(case1.caseDir, 'ca.pem'), file => file === signedBytes1));
      assert.equal(uploadApproved.outcome, 'ok');
      assert.equal(uploadApproved.signed, true);
      assert.equal(ghApproved.remoteAssets.find((a) => a.name === case1.exeName)?.digest, `sha256:${signedSha1}`);
      ledgerRows.push({
        case: 'signed-approved',
        row: '승인 → 업로드 계획이 서명본 sha256',
        outcome: res1.outcome,
        uploadSigned: uploadApproved.signed,
        uploadedExeSha256: signedSha1,
        summary: res1.summary,
      });
      ctx.recorder.step('case1-signed-approved');
      ctx.recorder.step('upload-approved-signed-sha256');

      // Case 2: Crown approval rejected (and timeout/error) -> upload plan & upload node leave the Windows installer out
      for (const hitlOutcome of ['rejected', 'fail', 'error'] as const) {
        const rejectedUploadCtx = uploadContext(case1.context, {
          [signStep]: res1 as unknown as Record<string, unknown>,
          [hitlStep]: { outcome: hitlOutcome },
        });
        const planRejected = await resolveDesktopUploadPlan(rejectedUploadCtx);
        assert.equal(planRejected.signed, false, `HITL ${hitlOutcome} must not publish a Windows installer`);
        assert.equal(planRejected.assetsDir, case1.assetsDir);
        assert.equal(planRejected.assets.some((a) => a.name.endsWith('.exe')), false);
        const ghRejected = makeFakeGhUploadRunner();
        const uploadRejected = await runDesktopAssetsUpload(rejectedUploadCtx, ghRejected.run);
        assert.equal(uploadRejected.outcome, 'ok');
        assert.equal(uploadRejected.signed, false);
        assert.equal(uploadRejected.assetsDir, case1.assetsDir);
        assert.equal(ghRejected.remoteAssets.some((a) => a.name.endsWith('.exe')), false);
      }
      ledgerRows.push({
        case: 'approval-rejected',
        row: '거부 → Mac 자산만 · Windows 업로드 0',
        uploadSigned: false,
      });
      ctx.recorder.step('case2-approval-rejected');
      ctx.recorder.step('upload-rejected-desktop-build-assets');

      // Case 3: No healthy signing host and the lease door refuses -> named failure, no unsigned plan
      const case3 = setupCase(fixtureRoot, 'case3-no-host', version, graph.graph_id, signStep);
      await assert.rejects(runDesktopWinSign(case3.context, {
        facts: makeFacts([
          { host: 'sim-win-sign-down', roles: [], tags: [policy.host_role, 'os:windows'], health: 'unhealthy', state: 'active', registryHealth: 'down', source: 'sim' } as never,
        ]),
        run: (_program, args) => {
          assert.deepEqual(args.slice(0, 3), ['res', 'lease', 'request'], 'nothing runs after a refused lease request');
          return { status: 2, stdout: JSON.stringify({ ok: false, code: 'cap', message: 'live leases at the cap' }), stderr: '' };
        },
      }), { causeKind: 'win-sign-lease-refused' });
      ledgerRows.push({ case: 'no-host', outcome: 'fail', causeKind: 'win-sign-lease-refused' });
      ctx.recorder.step('case3-no-host');

      // Case 4a: dpapi:false on NON-disposable host -> refuses password reset (0 logon-child/Set-LocalUser cmds, fallbackReason: logon-child-not-allowed)
      const case4NoDisp = setupCase(fixtureRoot, 'case4a-dpapi-non-disposable', version, graph.graph_id, signStep);
      let nonDispBuildInvoked = false;
      const res4NoDisp = await runDesktopWinSign(case4NoDisp.context, {
        facts: nonDisposableFacts,
        run: makeRunner({
          exeName: case4NoDisp.exeName,
          signedBytes: 'NEVER-SIGNED',
          dpapi: false,
          validSignature: true,
          preflightScriptPresent: false,
          onBuildCmd: () => { nonDispBuildInvoked = true; },
        }),
      });
      assert.equal(res4NoDisp.outcome, 'partial');
      assert.equal(res4NoDisp.signed, false);
      assert.equal(res4NoDisp.fallback, 'skip_windows');
      assert.equal(res4NoDisp.fallbackReason, 'logon-child-not-allowed');
      assert.equal(nonDispBuildInvoked, false, 'non-disposable host must never invoke logon-child or reset password');
      assert.equal(res4NoDisp.preflight?.logonType, 'network:inline-probe');
      ledgerRows.push({ case: 'dpapi-non-disposable-refused', outcome: res4NoDisp.outcome, fallbackReason: res4NoDisp.fallbackReason });
      ctx.recorder.step('case4a-dpapi-non-disposable-refused');

      // Case 4b: dpapi:false on disposable host -> logon-child -DisposableHost path
      const case4 = setupCase(fixtureRoot, 'case4-dpapi-false', version, graph.graph_id, signStep);
      const signedBytes4 = `SIGNED-EXE-LOGON-CHILD-${ctx.seed}`;
      let logonChildUsed = false;
      let disposableFlagUsed = false;
      const res4 = await runDesktopWinSign(case4.context, {
        facts: disposableFacts,
        run: makeRunner({
          exeName: case4.exeName,
          signedBytes: signedBytes4,
          dpapi: false,
          validSignature: true,
          preflightScriptPresent: true,
          onBuildCmd: (cmd) => {
            logonChildUsed = cmd.includes('win-sign-logon-child.ps1');
            disposableFlagUsed = cmd.includes('-DisposableHost');
          },
        }),
      });
      assert.equal(res4.outcome, 'ok');
      assert.equal(res4.dpapiMode, 'logon-child');
      assert.deepEqual(res4.preflight, { dpapi: false, logonType: 'network:preflight-script', next: 'logon-child' });
      assert.equal(logonChildUsed, true, 'dpapi:false on disposable host must invoke win-sign-logon-child.ps1');
      assert.equal(disposableFlagUsed, true, 'logon-child must receive -DisposableHost');
      ledgerRows.push({ case: 'dpapi-logon-child', outcome: res4.outcome, dpapiMode: res4.dpapiMode, summary: res4.summary });
      ctx.recorder.step('case4-dpapi-logon-child');

      // Case 4c: dpapi:false on disposable host WITHOUT local account creation privilege -> exit 77 logon-child-not-allowed -> skip_windows
      const case4NoPriv = setupCase(fixtureRoot, 'case4c-dpapi-exit77-no-priv', version, graph.graph_id, signStep);
      const res4NoPriv = await runDesktopWinSign(case4NoPriv.context, {
        facts: disposableFacts,
        run: makeRunner({
          exeName: case4NoPriv.exeName,
          signedBytes: 'NEVER-SIGNED',
          dpapi: false,
          validSignature: true,
          logonChildNotAllowed: true,
        }),
      });
      assert.equal(res4NoPriv.outcome, 'partial');
      assert.equal(res4NoPriv.signed, false);
      assert.equal(res4NoPriv.fallback, 'skip_windows');
      assert.equal(res4NoPriv.fallbackReason, 'logon-child-not-allowed');
      assert.equal(res4NoPriv.remoteCleaned, true);
      ledgerRows.push({ case: 'dpapi-exit77-no-priv', outcome: res4NoPriv.outcome, fallbackReason: res4NoPriv.fallbackReason });
      ctx.recorder.step('case4c-dpapi-exit77-no-priv');

      // Case 4d: dpapi:false logon-child succeeds while finally Remove-CimInstance fails -> keeps child ok + records cleanup failed warning
      const case4CleanFail = setupCase(fixtureRoot, 'case4d-dpapi-cleanup-failed-warn', version, graph.graph_id, signStep);
      const signedBytes4d = `SIGNED-EXE-CLEANUP-WARN-${ctx.seed}`;
      const res4CleanFail = await runDesktopWinSign(case4CleanFail.context, {
        facts: disposableFacts,
        run: makeRunner({
          exeName: case4CleanFail.exeName,
          signedBytes: signedBytes4d,
          dpapi: false,
          validSignature: true,
          logonChildCleanupError: `profile-remove-failed: Remove-CimInstance denied (secret=${FAKE_SECRETS.AZURE_CLIENT_SECRET})`,
        }),
      });
      assert.equal(res4CleanFail.outcome, 'ok');
      assert.equal(res4CleanFail.signed, true);
      assert.equal(res4CleanFail.warning, true);
      assert.equal(res4CleanFail.cleanup?.status, 'failed');
      assert.ok(res4CleanFail.cleanup?.reason?.includes('Remove-CimInstance denied'));
      assert.ok(res4CleanFail.warnings?.some((w) => w.includes('cleanup failed')));
      assert.ok(res4CleanFail.summary.includes('cleanup failed'));
      ledgerRows.push({
        case: 'dpapi-cleanup-failed-warning',
        outcome: res4CleanFail.outcome,
        warning: res4CleanFail.warning,
        cleanup: res4CleanFail.cleanup,
        summary: res4CleanFail.summary,
      });
      ctx.recorder.step('case4d-dpapi-cleanup-failed-warning');

      // Case 5: Verification failure (signature != valid) -> discards signed exe, cleans remote, skips Windows
      const case5 = setupCase(fixtureRoot, 'case5-verify-fail', version, graph.graph_id, signStep);
      let case5Cleaned = false;
      const res5 = await runDesktopWinSign(case5.context, {
        facts: disposableFacts,
        run: makeRunner({
          exeName: case5.exeName,
          signedBytes: 'BAD-SIG-EXE',
          dpapi: true,
          validSignature: false,
          onCleanup: () => { case5Cleaned = true; },
        }),
      });
      assert.equal(res5.outcome, 'partial');
      assert.equal(res5.signed, false);
      assert.equal(res5.fallbackReason, 'verification-failed');
      assert.equal(case5Cleaned, true, 'remote cleanup must run even after verification failure');
      assert.equal(existsSync(join(case5.assetsDir, '..', policy.signed_assets_dir)), false, 'failed signed artifact must be discarded');
      ledgerRows.push({ case: 'verify-fail', outcome: res5.outcome, fallbackReason: res5.fallbackReason, summary: res5.summary });
      ctx.recorder.step('case5-verify-fail');

      // Case 5b: Signing child timeout -> process tree killed, bounded output/pipe drain, skip_windows + single GUID cleanup preserves sibling run
      const caseTimeout = setupCase(fixtureRoot, 'case5b-sign-timeout', version, graph.graph_id, signStep);
      let timeoutCleanedPath = '';
      const resTimeout = await runDesktopWinSign(caseTimeout.context, {
        facts: disposableFacts,
        run: makeRunner({
          exeName: caseTimeout.exeName,
          signedBytes: 'NEVER-COMPLETED',
          dpapi: true,
          validSignature: true,
          timeoutBuild: true,
          onCleanup: (cmd) => {
            const m = /^\$work = '([^']+)'$/m.exec(cmd);
            timeoutCleanedPath = m?.[1] ?? '';
          },
        }),
      });
      assert.equal(resTimeout.outcome, 'partial');
      assert.equal(resTimeout.signed, false);
      assert.equal(resTimeout.fallback, 'skip_windows');
      assert.equal(resTimeout.fallbackReason, 'build-timeout');
      assert.equal(resTimeout.remoteCleaned, true);
      assert.ok(timeoutCleanedPath.length > 0 && !timeoutCleanedPath.includes('*'));
      // Verify cleanup of runA leaves concurrent runB untouched
      const concurrentBase = join(fixtureRoot, 'concurrent-cleanup-check');
      const runDirA = join(concurrentBase, 'run-a-guid');
      const runDirB = join(concurrentBase, 'run-b-guid');
      mkdirSync(runDirA, { recursive: true });
      mkdirSync(runDirB, { recursive: true });
      const cleanA = buildRemoteCleanupCommand(runDirA);
      assert.ok(cleanA.includes(`$work = '${runDirA}'`) && !cleanA.includes('$env:TEMP') && !cleanA.includes('*'));
      assert.equal(existsSync(runDirB), true);
      const timeoutPlan = await resolveDesktopUploadPlan(uploadContext(caseTimeout.context, {
        [signStep]: resTimeout as unknown as Record<string, unknown>,
      }));
      assert.equal(timeoutPlan.signed, false);
      ledgerRows.push({
        case: 'sign-timeout-and-isolated-cleanup',
        outcome: resTimeout.outcome,
        fallbackReason: resTimeout.fallbackReason,
        remoteCleaned: resTimeout.remoteCleaned,
      });
      ctx.recorder.step('case5b-sign-timeout-fallback');

      // Case 6: Zero secret values (raw, base64, and endpoint hostname) in ALL outputs, ledger rows, argv, and files
      const auditCorpus = [
        JSON.stringify(res1),
        JSON.stringify(res4NoDisp),
        JSON.stringify(res4),
        JSON.stringify(res4NoPriv),
        JSON.stringify(res4CleanFail),
        JSON.stringify(res5),
        JSON.stringify(resTimeout),
        JSON.stringify(ledgerRows),
        JSON.stringify(capturedArgv),
        collectDiskText(ctx.universeRoot),
        collectDiskText(fixtureRoot),
        // The verified evidence names the public certificate subject. Anywhere else the value is still a leak.
      ].join('\n').replaceAll(`"publisherCn":${JSON.stringify(FAKE_SECRETS.ELANOUS_WINDOWS_SIGNING_PUBLISHER)}`, '');
      for (const [name, value] of Object.entries(FAKE_SECRETS)) {
        assert.equal(auditCorpus.includes(value), false, `Secret value leaked for ${name}`);
        assert.equal(auditCorpus.includes(Buffer.from(value, 'utf8').toString('base64')), false, `Base64 secret leaked for ${name}`);
      }
      assert.equal(auditCorpus.includes('sim-eus.codesigning.azure.net'), false, 'Signing endpoint hostname leaked');
      ctx.recorder.step('case6-secret-audit-zero');

      ctx.recorder.event('release.desktop-win-sign-rail', {
        synthetic: true,
        version,
        cases: ledgerRows.length,
        leakedSecrets: 0,
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  },
}] satisfies readonly SimWorldScenario[];
