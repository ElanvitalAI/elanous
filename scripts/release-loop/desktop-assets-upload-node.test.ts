import { stageSyntheticMacUpdate } from './desktop-mac-update.fixture.js';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { decideGraphApproval, runGraph } from '../../src/graph-runner/runner.js';
import { runDesktopAssetsUpload } from './desktop-assets-upload-node.js';
import type { CommandRunner, GraphContext } from './node-verdict.js';

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

async function createUploadFixture(root: string, version = '0.4.17') {
  const commit = 'd'.repeat(40);
  const prepared = join(root, 'prepared');
  const distDir = join(prepared, 'dist');
  const work = join(prepared, 'desktop-work');
  const unsignedDir = join(work, 'assets');
  const signedDir = join(work, 'assets-signed');
  mkdirSync(distDir, { recursive: true });
  mkdirSync(unsignedDir, { recursive: true });
  mkdirSync(signedDir, { recursive: true });
  writeFileSync(join(distDir, 'elanous.tgz'), 'fake-cli');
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

  const dmgBytes = `dmg-bytes-${version}`;
  const unsignedExeBytes = `unsigned-exe-${version}`;
  const signedExeBytes = `signed-authenticode-exe-${version}`;
  const unsignedNotice = 'Windows: the installer has no Authenticode signature and Windows may show a SmartScreen warning.\n';
  const signedNotice = 'Windows: the installer is Authenticode signed with an RFC 3161 timestamp via Azure Artifact Signing.\n';

  writeFileSync(join(unsignedDir, dmgName), dmgBytes);
  writeFileSync(join(unsignedDir, exeName), unsignedExeBytes);
  writeFileSync(join(unsignedDir, noticeName), unsignedNotice);

  writeFileSync(join(signedDir, dmgName), dmgBytes);
  writeFileSync(join(signedDir, exeName), signedExeBytes);
  writeFileSync(join(signedDir, noticeName), signedNotice);

  const unsignedAssets = [
    { name: dmgName, sha256: sha256Hex(dmgBytes) },
    { name: exeName, sha256: sha256Hex(unsignedExeBytes) },
    { name: noticeName, sha256: sha256Hex(unsignedNotice) },
  ];
  const signedAssets = [
    { name: dmgName, sha256: sha256Hex(dmgBytes) },
    { name: exeName, sha256: sha256Hex(signedExeBytes) },
    { name: noticeName, sha256: sha256Hex(signedNotice) },
  ];

  const baseOutputs: Record<string, Record<string, unknown>> = {
    'cut-branch': { commit },
    prepare: { outcome: 'ok', out: prepared, commit },
    verify: { outcome: 'ok' },
    'desktop-build': {
      outcome: 'ok',
      verdict: 'pass',
      version,
      commit,
      macUpdate: await stageSyntheticMacUpdate(root, unsignedDir, version),
      assetsDir: unsignedDir,
      assets: unsignedAssets,
      signing: 'mac-ad-hoc/windows-unsigned',
    },
  };

  const signedSignOutput: Record<string, unknown> = {
    outcome: 'ok',
    verdict: 'pass',
    version,
    commit,
    signed: true,
    signing: 'mac-ad-hoc/windows-signed',
    assetsDir: signedDir,
    unsignedAssetsDir: unsignedDir,
    assets: signedAssets,
    unsignedAssets,
  };

  return {
    version,
    commit,
    prepared,
    unsignedDir,
    signedDir,
    dmgName,
    exeName,
    noticeName,
    unsignedExeSha: sha256Hex(unsignedExeBytes),
    signedExeSha: sha256Hex(signedExeBytes),
    unsignedAssets,
    signedAssets,
    baseOutputs,
    signedSignOutput,
  };
}

function createFakeGhRunner() {
  const uploadedFiles: string[] = [];
  const remoteAssets: Array<{ name: string; digest: string; state: string }> = [];
  const run: CommandRunner = (program, args) => {
    if (program === 'gh' && args[0] === 'api') {
      return { status: 0, stdout: JSON.stringify({ draft: false, assets: remoteAssets }), stderr: '' };
    }
    if (program === 'gh' && args[0] === 'release' && args[1] === 'upload') {
      for (const filePath of args.slice(3, -2)) {
        uploadedFiles.push(filePath);
        const digest = sha256Hex(readFileSync(filePath));
        remoteAssets.push({ name: basename(filePath), digest: `sha256:${digest}`, state: 'uploaded' });
      }
      return { status: 0, stdout: '', stderr: '' };
    }
    throw new Error(`Unexpected gh command: ${program} ${args.join(' ')}`);
  };
  return { run, uploadedFiles, remoteAssets };
}

describe('desktop-assets-upload-node upload plan wiring', () => {
  test('signed + crown approval uploads assets-signed and verifies signed exe sha256', async () => {
    for (const approvalOutcome of ['approved', 'ok'] as const) {
      const root = mkdtempSync(join(tmpdir(), 'desktop-upload-signed-'));
      try {
        const fx = await createUploadFixture(root);
        const gh = createFakeGhRunner();
        const context: GraphContext = {
          graphId: 'release-loop',
          nodeId: 'desktop-assets-upload',
          runId: `upload-signed-${approvalOutcome}`,
          input: { version: fx.version, previousVersion: '0.4.16' },
          outputs: {
            ...fx.baseOutputs,
            'desktop-win-sign': fx.signedSignOutput,
            'approve-win-signed-upload': { outcome: approvalOutcome },
          },
        };

        const result = await runDesktopAssetsUpload(context, gh.run);
        expect(result.outcome).toBe('ok');
        expect(result.signed).toBe(true);
        expect(result.assetsDir).toBe(fx.signedDir);
        expect(gh.uploadedFiles.every(file => file.startsWith(
          /\.(zip|blockmap|yml)$/.test(file) ? fx.unsignedDir : fx.signedDir))).toBe(true);
        expect(gh.remoteAssets.find((asset) => asset.name === fx.exeName)?.digest).toBe(`sha256:${fx.signedExeSha}`);
        expect(readFileSync(join(fx.signedDir, fx.noticeName), 'utf8')).toContain('Authenticode signed');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test('rejection, timeout/error, fallback, or absent sign receipt uploads unsigned desktop-build assets', async () => {
    const cases: Array<{
      name: string;
      outputs: (fx: Awaited<ReturnType<typeof createUploadFixture>>) => Record<string, Record<string, unknown>>;
      expectedReason: string;
    }> = [
      {
        name: 'rejected-hitl',
        outputs: (fx) => ({
          ...fx.baseOutputs,
          'desktop-win-sign': fx.signedSignOutput,
          'approve-win-signed-upload': { outcome: 'rejected' },
        }),
        expectedReason: 'crown-approval-rejected',
      },
      {
        name: 'failed-hitl',
        outputs: (fx) => ({
          ...fx.baseOutputs,
          'desktop-win-sign': fx.signedSignOutput,
          'approve-win-signed-upload': { outcome: 'fail' },
        }),
        expectedReason: 'crown-approval-rejected',
      },
      {
        name: 'timeout-hitl',
        outputs: (fx) => ({
          ...fx.baseOutputs,
          'desktop-win-sign': fx.signedSignOutput,
          'approve-win-signed-upload': { outcome: 'error' },
        }),
        expectedReason: 'crown-approval-timeout-or-error',
      },
      {
        name: 'no-host-fallback',
        outputs: (fx) => ({
          ...fx.baseOutputs,
          'desktop-win-sign': {
            outcome: 'partial',
            verdict: 'flaky',
            version: fx.version,
            commit: fx.commit,
            signed: false,
            fallback: 'unsigned_fallback',
            fallbackReason: 'no-healthy-signing-host',
            assetsDir: fx.unsignedDir,
            assets: fx.unsignedAssets,
          },
        }),
        expectedReason: 'win-sign-fallback:no-healthy-signing-host',
      },
      {
        name: 'absent-sign-receipt',
        outputs: (fx) => ({ ...fx.baseOutputs }),
        expectedReason: 'unsigned-default',
      },
    ];

    for (const item of cases) {
      const root = mkdtempSync(join(tmpdir(), `desktop-upload-${item.name}-`));
      try {
        const fx = await createUploadFixture(root);
        const gh = createFakeGhRunner();
        const context: GraphContext = {
          graphId: 'release-loop',
          nodeId: 'desktop-assets-upload',
          runId: `upload-${item.name}`,
          input: { version: fx.version, previousVersion: '0.4.16' },
          outputs: item.outputs(fx),
        };

        const result = await runDesktopAssetsUpload(context, gh.run);
        expect(result.outcome).toBe('ok');
        expect(result.signed).toBe(false);
        expect(result.uploadReason).toBe(item.expectedReason);
        expect(result.assetsDir).toBe(fx.unsignedDir);
        expect(gh.uploadedFiles.every((file) => file.startsWith(fx.unsignedDir))).toBe(true);
        expect(gh.remoteAssets.find((asset) => asset.name === fx.exeName)?.digest).toBe(`sha256:${fx.unsignedExeSha}`);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test('real runGraph pauses at approve-win-signed-upload HITL and routes approved vs rejected into desktop-assets-upload', async () => {
    const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
    for (const decision of ['approved', 'rejected'] as const) {
      const root = mkdtempSync(join(tmpdir(), `desktop-upload-graph-${decision}-`));
      try {
        const fx = await createUploadFixture(root);
        const gh = createFakeGhRunner();
        const runBash = async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
          const ctx = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as GraphContext;
          if (ctx.nodeId === 'cut-branch') {
            return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', commit: fx.commit }) + '\n', stderr: '' };
          }
          if (ctx.nodeId === 'cutoff') {
            return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', cutoff: { sha: fx.commit } }) + '\n', stderr: '' };
          }
          if (ctx.nodeId === 'prepare') {
            return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', out: fx.prepared, commit: fx.commit }) + '\n', stderr: '' };
          }
          if (ctx.nodeId === 'gate-cutover-switch') {
            return { exitCode: 0, stdout: JSON.stringify({ outcome: 'legacy', verdict: 'pass' }) + '\n', stderr: '' };
          }
          if (ctx.nodeId === 'pod-reuse-prep' || ctx.graphId === 'pod-reuse-prep') {
            return { exitCode: 0, stdout: JSON.stringify({ outcome: 'legacy', verdict: 'legacy', reason: 'fixture', receiptPath: '' }) + '\n', stderr: '' };
          }
          if (ctx.nodeId === 'desktop-build') {
            return { exitCode: 0, stdout: JSON.stringify(fx.baseOutputs['desktop-build']) + '\n', stderr: '' };
          }
          if (ctx.nodeId === 'desktop-win-sign') {
            return { exitCode: 0, stdout: JSON.stringify(fx.signedSignOutput) + '\n', stderr: '' };
          }
          if (ctx.nodeId === 'desktop-assets-upload') {
            const uploaded = await runDesktopAssetsUpload(ctx, gh.run);
            return { exitCode: 0, stdout: JSON.stringify(uploaded) + '\n', stderr: '' };
          }
          return { exitCode: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: 'fixture' }) + '\n', stderr: '' };
        };

        const paused = await runGraph(graphPath, {
          input: { version: fx.version, previousVersion: '0.4.16', cutSha: fx.commit, candidatePath: 'fixture:win-sign' },
          deps: { root, runBash },
          quiet: true,
        });
        expect(paused.status).toBe('awaiting-approval');
        expect(paused.pending?.nodeId).toBe('approve-win-signed-upload');
        expect(gh.uploadedFiles).toHaveLength(0);

        decideGraphApproval(paused.graphId, paused.runId, decision, 'crown-test', root);
        const resumed = await runGraph(graphPath, {
          resumeRunId: paused.runId,
          deps: { root, runBash },
          quiet: true,
        });
        expect(resumed.status).toBe('done');
        expect(resumed.path).toContain('desktop-win-sign');
        expect(resumed.path).toContain('approve-win-signed-upload');
        expect(resumed.path).toContain('desktop-assets-upload');
        const expectedSha = decision === 'approved' ? fx.signedExeSha : fx.unsignedExeSha;
        const expectedDir = decision === 'approved' ? fx.signedDir : fx.unsignedDir;
        expect(gh.uploadedFiles.every(file => file.startsWith(
          /\.(zip|blockmap|yml)$/.test(file) ? fx.unsignedDir : expectedDir))).toBe(true);
        expect(gh.remoteAssets.find((asset) => asset.name === fx.exeName)?.digest).toBe(`sha256:${expectedSha}`);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 60_000);
});
