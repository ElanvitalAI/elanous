// Exercise the desktop graph, including the cross-platform optional-dependency install.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { simWorldScenarios as desktopGraph } from '../desktop/release-desktop-assets-in-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BUILD-WIN-SHARP-ON-MAC',
  title: 'Mac desktop build prepares Windows native dependencies and preserves both installer paths',
  async run(ctx) {
    const positive = await desktopGraph[0]!.run(ctx);
    if (!positive.ok) return positive;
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
      const graph = parse(readFileSync(new URL('../../../../graphs/release/release-loop.yaml', import.meta.url), 'utf8')) as {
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
      assert.ok(existsSync(trace), `external build was not reached: ${result.stdout} ${result.stderr}`);
      const events = readFileSync(trace, 'utf8');
      assert.match(events, /before-install win-sharp=false/, 'Mac starts without the Windows sharp package');
      assert.match(events, /mac-artifact-write win-sharp=true/, 'cross-platform install reached the failing artifact write');
      assert.equal(result.status, 2, `CLI must fail on the artifact write: ${result.stdout} ${result.stderr}`);
      const output = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
      assert.equal(output.outcome, 'error');
      assert.equal(output.verdict, 'fail');
      assert.match(output.summary, /EISDIR/, 'CLI log must surface the actual write failure');
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
