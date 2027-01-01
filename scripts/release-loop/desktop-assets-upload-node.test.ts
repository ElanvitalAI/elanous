import { stageSyntheticMacUpdate } from './desktop-mac-update.fixture.js';
import { fixtureVerifier } from './desktop-win-feed-key.fixture.js';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { decideGraphApproval, runGraph } from '../../src/graph-runner/runner.js';
import { runDesktopAssetsUpload } from './desktop-assets-upload-node.js';
import { runDesktopWinVerdict } from './desktop-win-sign-node.js';
import type { CommandRunner, GraphContext } from './node-verdict.js';

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/** The signature tool answers for the file: only the bytes of the signing step are signed. */
function signedOnly(root: string, signed = (bytes: string) => bytes.startsWith('signed-authenticode-exe-')) {
  const ca = join(root, 'ca.pem');
  writeFileSync(ca, 'fixture');
  return fixtureVerifier('Fixture Publisher', ca, signed);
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
  writeFileSync(join(unsignedDir, exeName + '.unsigned'), unsignedExeBytes);
  writeFileSync(join(unsignedDir, noticeName), unsignedNotice);

  writeFileSync(join(signedDir, dmgName), dmgBytes);
  writeFileSync(join(signedDir, exeName), signedExeBytes);
  writeFileSync(join(signedDir, noticeName), signedNotice);

  const unsignedAssets = [
    { name: dmgName, sha256: sha256Hex(dmgBytes) },
    { name: exeName + '.unsigned', sha256: sha256Hex(unsignedExeBytes) },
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
    verification: { signature: 'valid', timestamped: true, publisherCn: 'Fixture Publisher', sha256: sha256Hex(signedExeBytes) },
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

        const result = await runDesktopAssetsUpload(context, gh.run, signedOnly(root));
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

  test('rejection, timeout/error, fallback, or unproven signature publishes the Mac assets and no Windows installer', async () => {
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
            fallback: 'skip_windows',
            fallbackReason: 'preflight-failed',
            assetsDir: fx.unsignedDir,
            assets: fx.unsignedAssets,
          },
        }),
        expectedReason: 'win-sign-failed:preflight-failed',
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

        const result = await runDesktopAssetsUpload(context, gh.run, signedOnly(root));
        expect(result.outcome).toBe('ok');
        expect(result.signed).toBe(false);
        expect(result.uploadReason).toBe(item.expectedReason);
        expect(result.assetsDir).toBe(fx.unsignedDir);
        expect(gh.uploadedFiles.every((file) => file.startsWith(fx.unsignedDir))).toBe(true);
        expect(gh.remoteAssets.map(asset => asset.name).filter(name => name === fx.noticeName || name.endsWith('.exe'))).toEqual([]);
        expect(gh.remoteAssets.some(asset => asset.name === fx.dmgName)).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test('an approved but unproven signature is not a skip', async () => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-upload-unproven-'));
    try {
      const fx = await createUploadFixture(root); const gh = createFakeGhRunner();
      await expect(runDesktopAssetsUpload({ graphId: 'release-loop', nodeId: 'desktop-assets-upload', runId: 'unproven',
        input: { version: fx.version, previousVersion: '0.4.16' }, outputs: { ...fx.baseOutputs,
          'desktop-win-sign': { ...fx.signedSignOutput, verification: undefined }, 'approve-win-signed-upload': { outcome: 'ok' } } }, gh.run)).rejects.toThrow('Signed Windows receipt');
      expect(gh.uploadedFiles).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a missing signing record cannot be treated as a skip', async () => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-upload-missing-'));
    try {
      const fx = await createUploadFixture(root);
      const gh = createFakeGhRunner();
      await expect(runDesktopAssetsUpload({ graphId: 'release-loop', nodeId: 'desktop-assets-upload', runId: 'missing',
        input: { version: fx.version, previousVersion: '0.4.16' }, outputs: fx.baseOutputs }, gh.run)).rejects.toThrow('Missing or unreadable desktop-win-sign');
      expect(gh.uploadedFiles).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('an installer whose own signature does not hold is not uploaded, whatever the signing receipt says', async () => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-upload-unsigned-'));
    try {
      const fx = await createUploadFixture(root);
      const gh = createFakeGhRunner();
      const context: GraphContext = { graphId: 'release-loop', nodeId: 'desktop-assets-upload', runId: 'upload-unsigned', input: { version: fx.version, previousVersion: '0.4.16' },
        outputs: { ...fx.baseOutputs, 'desktop-win-sign': fx.signedSignOutput, 'approve-win-signed-upload': { outcome: 'approved' } } };
      await expect(runDesktopAssetsUpload(context, gh.run, signedOnly(root, () => false))).rejects.toThrow('Installer verification');
      expect(gh.uploadedFiles).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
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
            const uploaded = await runDesktopAssetsUpload(ctx, gh.run, signedOnly(root));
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
        const expectedDir = decision === 'approved' ? fx.signedDir : fx.unsignedDir;
        expect(gh.uploadedFiles.every(file => file.startsWith(
          /\.(zip|blockmap|yml)$/.test(file) ? fx.unsignedDir : expectedDir))).toBe(true);
        expect(gh.remoteAssets.find((asset) => asset.name === fx.exeName)?.digest).toBe(decision === 'approved' ? `sha256:${fx.signedExeSha}` : undefined);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 60_000);

  test('a failed signature skips Windows only; the rest of the release runs and a resume uploads Windows only', async () => {
    const graphPath = join(import.meta.dir, '../../graphs/release/release-loop.yaml');
    for (const failure of [
      { outcome: 'fail', verdict: 'fail', signed: false, causeKind: 'win-sign-lease-timeout' },
      { outcome: 'partial', verdict: 'flaky', signed: false, signing: 'mac-ad-hoc/windows-unsigned', fallbackReason: 'verification-failed' },
    ]) {
      const root = mkdtempSync(join(tmpdir(), 'desktop-upload-resume-'));
      try {
        const fx = await createUploadFixture(root);
        const gh = createFakeGhRunner();
        let signed = false, visits: string[] = [];
        const runBash = async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
          const ctx = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as GraphContext;
          visits.push(ctx.nodeId!);
          const outputs: Record<string, () => unknown> = {
            'cut-branch': () => ({ outcome: 'ok', verdict: 'pass', commit: fx.commit }),
            cutoff: () => ({ outcome: 'ok', verdict: 'pass', cutoff: { sha: fx.commit } }),
            prepare: () => ({ outcome: 'ok', verdict: 'pass', out: fx.prepared, commit: fx.commit }),
            'gate-cutover-switch': () => ({ outcome: 'legacy', verdict: 'pass' }),
            'pod-reuse-prep': () => ({ outcome: 'legacy', verdict: 'legacy', reason: 'fixture', receiptPath: '' }),
            'desktop-build': () => fx.baseOutputs['desktop-build'],
            'desktop-win-sign': () => signed ? fx.signedSignOutput
              : { ...failure, version: fx.version, commit: fx.commit, assetsDir: fx.unsignedDir, assets: fx.unsignedAssets },
            'desktop-assets-upload': () => runDesktopAssetsUpload(ctx, gh.run, signedOnly(root)),
            'desktop-win-verdict': () => runDesktopWinVerdict(ctx),
          };
          const output = await (outputs[ctx.graphId === 'pod-reuse-prep' ? 'pod-reuse-prep' : ctx.nodeId!]
            ?? (() => ({ outcome: 'ok', verdict: 'pass', summary: 'fixture' })))() as { outcome: string };
          return { exitCode: output.outcome === 'fail' ? 1 : 0, stdout: JSON.stringify(output) + '\n', stderr: '' };
        };
        const first = await runGraph(graphPath, {
          input: { version: fx.version, previousVersion: '0.4.16', cutSha: fx.commit, candidatePath: 'fixture:win-sign' },
          deps: { root, runBash }, quiet: true,
        });
        const names = () => gh.uploadedFiles.map(file => basename(file)).sort();
        const macNames = names();
        expect(macNames).toContain(fx.dmgName);
        expect(macNames.filter(name => name === fx.noticeName || name.endsWith('.exe'))).toEqual([]);
        expect(visits).toEqual(expect.arrayContaining(['desktop-feed-release', 'traffic-verify-complete', 'pwa-formal-update', 'ops-upgrade', 'release-showcase']));
        expect(visits).not.toContain('traffic-failed-restore');
        expect(visits).not.toContain('desktop-feed-publish');
        expect(first.status).toBe('failed');
        const verdict = String(first.nodes.find(node => node.nodeId === 'desktop-win-verdict')?.output);
        expect(verdict).toContain(failure.causeKind ?? 'win-sign-failed:verification-failed');
        expect(verdict).toContain(`eln release resume --run ${first.runId} --from desktop-win-sign`);

        signed = true; visits = []; gh.uploadedFiles.length = 0;
        const paused = await runGraph(graphPath, { resumeRunId: first.runId, fromNodeId: 'desktop-win-sign', deps: { root, runBash }, quiet: true });
        expect(paused.pending?.nodeId).toBe('approve-win-signed-upload');
        decideGraphApproval(paused.graphId, paused.runId, 'approved', 'crown-test', root);
        const resumed = await runGraph(graphPath, { resumeRunId: first.runId, deps: { root, runBash }, quiet: true });
        expect(resumed.status).toBe('done');
        expect(visits).toEqual(['desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish', 'desktop-assets-upload', 'desktop-win-verdict']);
        expect(names()).toEqual([fx.noticeName, fx.exeName].sort());
        expect(gh.remoteAssets.find(asset => asset.name === fx.exeName)?.digest).toBe(`sha256:${fx.signedExeSha}`);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 60_000);
});
