import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  desktopBuildErrorResult,
  desktopReleasePolicy,
  runDesktopBuild,
} from '../../../../scripts/release-loop/desktop-build-node.js';
import { runDesktopWinSign, type WinSignCommandRunner } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { GraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50400-1',
  title: 'A symbolic link in desktop-build stops the release before desktop-win-sign leases a Windows VM',
  async run(ctx) {
    const policy = desktopReleasePolicy();
    const version = '0.4.24';
    const commit = 'a'.repeat(40);
    const out = join(ctx.universeRoot, 'prepared');
    const distDir = join(out, policy.cli_dir);
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, policy.cli_package), 'fixture');
    writeFileSync(join(out, policy.release_manifest), JSON.stringify({
      version,
      tag: `v${version}`,
      sourceCommit: commit,
      distDir,
      publicRepo: 'fixture/release',
    }));

    const graph = readGraphFile(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url)) as {
      graph_id: string;
      edges: Array<{ from: string; map?: Record<string, string> }>;
    };

    const baseContext = (nodeId: string, desktopBuild?: Record<string, unknown>): GraphContext => ({
      graphId: graph.graph_id,
      nodeId,
      input: { version, previousVersion: '0.4.23' },
      outputs: {
        'version-release': { commit },
        prepare: { outcome: 'ok', out, commit },
        verify: { outcome: 'ok' },
        ...(desktopBuild ? { 'desktop-build': desktopBuild } : {}),
      },
    });

    // 1. Real desktop-build entry: git ls-tree returns a symbolic link.
    const linkListing = [
      '100644 blob 1\tgraphs/policies/ok.yaml',
      '120000 blob 2\tgraphs/policies/heal-loop.yaml',
    ].join('\n');

    let caught: unknown;
    try {
      await runDesktopBuild(baseContext('desktop-build'), (program, args) => {
        if (program === 'git') {
          if (args[0] === 'clone') mkdirSync(args.at(-1)!);
          return { status: 0, stdout: args[0] === 'ls-tree' ? linkListing : '', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: 'unexpected command after symlink preflight' };
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error, 'desktop-build must throw on symbolic link');

    // 2. Real node error classification + release-loop.yaml edge routing.
    const buildReceipt = desktopBuildErrorResult(caught);
    const buildMap = graph.edges.find(e => e.from === 'desktop-build')?.map;
    assert.ok(buildMap, 'desktop-build edge must exist in release-loop.yaml');
    assert.equal(buildMap[buildReceipt.outcome], 'traffic-failed-restore',
      `expected desktop-build outcome=${buildReceipt.outcome} to route to traffic-failed-restore, got ${buildMap[buildReceipt.outcome]}`);
    // Mac-only error must still route to desktop-win-sign (#48996).
    assert.equal(buildMap.error, 'desktop-win-sign');

    // 3. Real desktop-win-sign entry: must refuse a failed or link-rejected desktop-build receipt before any host selection or VM lease.
    let leaseCalls = 0;
    const winRun: WinSignCommandRunner = (program, args) => {
      if (program === 'eln' && args[1] === 'lease') leaseCalls++;
      return { status: 1, stdout: '', stderr: 'unexpected external call' };
    };

    await assert.rejects(
      runDesktopWinSign(baseContext('desktop-win-sign', buildReceipt), { run: winRun, facts: { hosts: [] } as never }),
      /symbolic link|Desktop build/i,
    );
    await assert.rejects(
      runDesktopWinSign(
        baseContext('desktop-win-sign', { outcome: 'error', summary: 'The release source holds 1 symbolic link(s): graphs/policies/heal-loop.yaml' }),
        { run: winRun, facts: { hosts: [] } as never },
      ),
      /symbolic link|Desktop build/i,
    );
    assert.equal(leaseCalls, 0, 'must not request a Windows VM lease when desktop-build failed or refused symlinks');

    // 4. Non-symlink Mac signing error is NOT blocked by desktop-win-sign (proceeds to host/lease selection).
    await assert.rejects(
      runDesktopWinSign(
        baseContext('desktop-win-sign', { outcome: 'error', summary: 'Mac signing verification failed' }),
        { run: winRun, facts: { hosts: [] } as never },
      ),
      (err: Error) => !/Desktop build refused/i.test(err.message),
    );
    assert.ok(leaseCalls > 0, 'non-symlink Mac error should still reach Windows lease selection');

    ctx.recorder.event('corefix-50400-1', { outcome: buildReceipt.outcome, next: buildMap[buildReceipt.outcome], leaseCalls });
    return { ok: true };
  },
}];
