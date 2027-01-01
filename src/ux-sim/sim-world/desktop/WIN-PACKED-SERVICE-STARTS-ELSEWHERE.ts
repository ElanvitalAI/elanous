// Exercise the release node with packed fixture services, not a model of its verdict.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runPackedServiceNode } from '../../../../scripts/release-loop/packed-service-node.js';
import { packedServiceSmoke } from '../../../../scripts/release-loop/packed-service-smoke.js';
import { errorResult } from '../../../../scripts/release-loop/node-verdict.js';
import type { SimWorldScenario } from '../types.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PACKED-SERVICE-STARTS-ELSEWHERE',
  title: 'Release refuses a Windows service that cannot answer away from its build folder',
  engines: ['legacy', 'graph'],
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'win-packed-scene-'));
    try {
      const out = join(root, 'prepared'), host = join(root, 'host');
      mkdirSync(join(out, 'dist'), { recursive: true });
      mkdirSync(join(host, '@img', `sharp-${process.platform === 'darwin' ? 'darwin' : process.platform}-${process.arch}`), { recursive: true });
      writeFileSync(join(out, 'dist', 'elanous.tgz'), 'fixture package');
      const releaseGraph = readGraphFile(join(repo, 'graphs/release/release-loop.yaml'));
      const packedNode = releaseGraph.nodes.find((node: { recipe: string }) => node.recipe === 'cmd:packed-service');
      if (!packedNode) throw new Error('packed service node missing from release graph');
      const context = { graphId: releaseGraph.graph?.id ?? releaseGraph.graph_id, nodeId: packedNode.id ?? packedNode.node_id, input: { version: '1.0.0', previousVersion: '0.9.0' }, outputs: { prepare: { out } } };
      const failures: string[] = [];
      for (const graphName of ['release-loop.yaml', 'release-loop-fanout.yaml']) {
        const graph = parse(await Bun.file(join(repo, 'graphs/release', graphName)).text());
        const edge = (from: string) => graph.edges.find((e: { from: string }) => e.from === from)?.map;
        if (edge('prepare')?.ok !== 'packed-service' || edge('packed-service')?.ok !== 'upgrade' || edge('packed-service')?.fail !== 'traffic-failed-restore' || edge('packed-service')?.error !== 'traffic-failed-restore') failures.push(`${graphName} does not gate publication`);
      }
      for (const mode of ['good', 'build-path', 'exits', 'slow'] as const) {
        let buildFolder = '';
        let removedBeforeStart = false;
        const build = (_pkg: string, work: string, required: boolean) => {
          if (!required) throw new Error('one-file service must be required');
          buildFolder = join(work, 'build');
          const serviceDir = join(buildFolder, 'node_modules', 'elanous', 'service');
          mkdirSync(serviceDir, { recursive: true });
          const code = mode === 'good'
            ? `Bun.serve({port:Number(process.argv.at(-1)), hostname:'127.0.0.1', fetch:()=>new Response('ok')});`
            : mode === 'build-path'
              ? `console.error('build folder reference'); require('node:fs').readFileSync(${JSON.stringify(join(buildFolder, 'private-file'))});`
              : mode === 'exits' ? `console.error('service fatal fixture'); process.exit(7);`
                : `console.error('slow fixture still booting'); setInterval(()=>{}, 1000);`;
          writeFileSync(join(serviceDir, 'elanous.js'), code);
          const archive = join(work, 'elanous-tree.tgz');
          const tar = spawnSync('tar', ['-czf', archive, '-C', buildFolder, 'node_modules'], { encoding: 'utf8' });
          if (tar.status !== 0) throw new Error(`fixture packing failed: ${tar.stderr}`);
          return archive;
        };
        const smoke: typeof packedServiceSmoke = async archive => {
          removedBeforeStart = !existsSync(buildFolder);
          if (!removedBeforeStart) throw new Error('build folder still exists');
          await packedServiceSmoke(archive, { hostModules: host, timeoutMs: mode === 'slow' ? 700 : 5000 });
        };
        try {
          const result = await runPackedServiceNode(context, { build, smoke });
          if (mode !== 'good' || result.outcome !== 'ok' || !removedBeforeStart) failures.push(`${mode} unexpectedly passed`);
          ctx.recorder.event('desktop.packed-service', { mode, outcome: result.outcome, removedBeforeStart });
        } catch (error) {
          const result = errorResult(error), message = result.summary;
          const expected = mode === 'build-path' ? 'private-file' : mode === 'exits' ? 'service fatal fixture' : 'slow fixture still booting';
          if (mode === 'good' || !removedBeforeStart || !message.includes(expected) || (mode === 'slow' && !message.includes('still running')) || existsSync(join(out, 'elanous-tree.tgz'))) failures.push(`${mode} failed incorrectly: ${message}`);
          ctx.recorder.event('desktop.packed-service', { mode, outcome: result.outcome, removedBeforeStart, summary: message });
        }
      }
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } catch (error) { return { ok: false, diff: `scene could not run: ${String(error)}` }; }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
