// Exercise the desktop graph, including the cross-platform optional-dependency install.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { desktopReleaseManifest, desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { readGraphContext } from '../../../../scripts/release-loop/node-verdict.js';
import { simWorldScenarios as desktopGraph } from '../desktop/release-desktop-assets-in-graph.js';
import type { SimWorldScenario } from '../types.js';
import { desktopBuildPositive } from './desktop-build-positive.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BUILD-WIN-SHARP-ON-MAC',
  title: 'Mac desktop build prepares Windows native dependencies and preserves both installer paths',
  async run(ctx) {
    const positive = await desktopGraph[0]!.run(ctx);
    const failures: string[] = [];
    let contextPath = '';
    let expectedCommit = '';
    let missingStatus: number | null = null;
    let missingEvents = '';
    let missingSummary = '';
    let missingOutcome = '';
    let missingVerdict = '';
    try {
      const policy = desktopReleasePolicy();
      const root = join(ctx.universeRoot, 'artifact-write-failure');
      const prepared = join(root, 'prepared');
      const dist = join(prepared, policy.cli_dir);
      const bin = join(root, 'bin');
      const trace = join(root, 'external-trace');
      mkdirSync(dist, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(dist, policy.cli_package), 'fixture cli');
      const version = `0.4.${12 + ctx.seed}`;
      const commit = 'a'.repeat(40);
      writeFileSync(join(prepared, policy.release_manifest), JSON.stringify({
        version, tag: `v${version}`, sourceCommit: commit, distDir: dist, publicRepo: 'example/elanous',
      }));
      const context = join(root, 'context.json');
      contextPath = context;
      expectedCommit = commit;
      const graph = readGraphFile(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url)) as {
        graph_id: string; nodes: Array<{ node_id: string; recipe?: string }>;
      };
      const buildNode = graph.nodes.find(node => node.recipe === 'cmd:desktop-build');
      assert.ok(buildNode, 'release graph must contain the desktop build recipe');
      writeFileSync(context, JSON.stringify({ graphId: graph.graph_id, nodeId: buildNode.node_id,
        input: { version, previousVersion: '0.4.11' }, outputs: {
          'cut-branch': { commit }, prepare: { outcome: 'ok', out: prepared, commit }, verify: { outcome: 'ok' },
        } }));
      const fixture = fileURLToPath(new URL('./desktop-build-external-fixture.ts', import.meta.url));
      for (const tool of ['git', 'env', 'eln', 'security', 'codesign']) {
        writeFileSync(join(bin, tool), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture)} "$0" "$@"\n`, { mode: 0o755 });
      }
      const cli = fileURLToPath(new URL('../../../../scripts/release-loop/desktop-build-node.ts', import.meta.url));
      const result = spawnSync(process.execPath, [cli], { encoding: 'utf8', timeout: 60_000, env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, SCENE_EXTERNAL_TRACE: trace,
        ELANOUS_GRAPH_CONTEXT: context, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
        ELANOUS_CONFIG_DIR: root, NODE_ENV: 'test',
      } });
      const missingTrace = join(root, 'missing-sharp-trace');
      const missing = spawnSync(process.execPath, [cli], { encoding: 'utf8', timeout: 60_000, env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, SCENE_EXTERNAL_TRACE: missingTrace,
        SCENE_KEEP_WIN_SHARP_MISSING: '1', ELANOUS_GRAPH_CONTEXT: context,
        ELANOUS_STATE_DIR: join(root, 'missing-state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
        ELANOUS_CONFIG_DIR: root, NODE_ENV: 'test',
      } });
      missingEvents = existsSync(missingTrace) ? readFileSync(missingTrace, 'utf8') : '';
      missingStatus = missing.status;
      try {
        const result = JSON.parse(missing.stdout.trim().split('\n').at(-1)!);
        missingSummary = result.summary ?? '';
        missingOutcome = result.outcome ?? '';
        missingVerdict = result.verdict ?? '';
      } catch { missingSummary = missing.stdout + missing.stderr; }
      assert.ok(existsSync(trace), `external build was not reached: ${result.stdout} ${result.stderr}`);
      const events = readFileSync(trace, 'utf8');
      assert.match(events, /before-install win-sharp=false/, 'Mac starts without the Windows sharp package');
      assert.match(events, /mac-artifact-write win-sharp=true/, 'cross-platform install reached the failing artifact write');
      assert.equal(result.status, 2, `CLI must fail on the artifact write: ${result.stdout} ${result.stderr}`);
      const output = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
      assert.equal(output.outcome, 'error');
      assert.equal(output.verdict, 'fail');
      assert.match(output.summary, /EISDIR/, 'CLI log must surface the actual write failure');
      assert.ok(missingEvents.includes('mac-artifact-write win-sharp=false'),
        `E1 expected missing win32 sharp at artifact write, observed ${JSON.stringify(missingEvents)}`);
      assert.equal(missing.status, 2, `E1 expected exit 2 for artifact write failure, observed ${missing.status}`);
      const missingOutput = JSON.parse(missing.stdout.trim().split('\n').at(-1)!);
      assert.equal(missingOutput.outcome, 'error', `E1 expected outcome error, observed ${missingOutput.outcome}`);
      assert.equal(missingOutput.verdict, 'fail', `E1 expected verdict fail, observed ${missingOutput.verdict}`);
      assert.ok(/EISDIR/.test(missingOutput.summary), `E1 expected EISDIR in log, observed ${missingOutput.summary}`);
    } catch (error) {
      failures.push(`existing checks: expected success, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
    }
    const cases = [
      { part: 'E1.1', event: () => ({ missingEvents, missingSummary }), expect: (v: { missingEvents: string; missingSummary: string }) => v.missingEvents.includes('mac-artifact-write win-sharp=false') && /EISDIR/.test(v.missingSummary), expected: 'missing win32 sharp at artifact write and EISDIR in the log' },
      { part: 'E1.2', event: () => ({ missingEvents, missingStatus, missingOutcome, missingVerdict }), expect: (v: { missingEvents: string; missingStatus: number | null; missingOutcome: string; missingVerdict: string }) => v.missingEvents.includes('mac-artifact-write win-sharp=false') && v.missingStatus === 2 && v.missingOutcome === 'error' && v.missingVerdict === 'fail', expected: 'missing win32 sharp at artifact write, exit 2, outcome error and verdict fail' },
      { part: 'F1', event: () => desktopReleaseManifest(readGraphContext({ NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath, ELANOUS_CONFIG_DIR: ctx.universeRoot }), desktopReleasePolicy()).sourceCommit, expect: (v: string) => v === expectedCommit, expected: `manifest sourceCommit ${expectedCommit} for a cut-branch-only context` },
    ];
    for (const row of cases) {
      try {
        const observed = row.event();
        if (!(row.expect as (value: any) => boolean)(observed)) failures.push(`${row.part}: expected ${row.expected}, observed ${JSON.stringify(observed)}`);
      } catch (error) {
        failures.push(`${row.part}: expected ${row.expected}, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
      }
    }
    try { await desktopBuildPositive(join(ctx.universeRoot, 'desktop-build-positive'), ctx.seed); }
    catch (error) { failures.push(`positive journey: ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}`); }
    if (!positive.ok) failures.push(`existing desktop graph: expected success, observed ${positive.diff.replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
