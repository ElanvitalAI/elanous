import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { installMdOutputsTemplate } from '../../../graph-v2/author/scenarios.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { loadGraphManifestForFile } from '../../../graph-runner/graph-manifest-loader.js';
import type { SimWorldScenario } from '../types.js';

const repository = resolve(import.meta.dir, '../../../..');
/** What stands in graphs/ is ours and may name our commands; what a plugin brings may not. */
const ours = `graphs${sep}`;

export function discoverWeaveGraphs(root: string): string[] {
  const found: string[] = [];
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.yaml') && /^apiVersion:\s*elanous\.dev\/graph\/v2\b/m.test(readFileSync(path, 'utf8'))) found.push(path);
    }
  }
  walk(join(root, 'plugins'));
  walk(join(root, 'graphs'));
  if (!found.length) throw new Error('No shipped Weave graphs found');
  return found.sort();
}

function checkGraph(file: string, label: string, trustedRecipes = false): string {
  const result = lowerGraphV2(readFileSync(file, 'utf8'), { label, trustedRecipes });
  if (result.errors.length || !result.template) throw new Error(`${label}: ${result.errors.map(e => `${e.path}: ${e.message}`).join('; ')}`);
  return result.template.graphId;
}

export async function checkShippedGraphs(root: string, state: string): Promise<{ graphs: number; plugins: number }> {
  const files = discoverWeaveGraphs(root);
  const plugins = new Map<string, string[]>();
  for (const file of files) {
    const label = relative(root, file);
    checkGraph(file, label, label.startsWith(ours));
    const parts = label.split(sep);
    if (parts[0] === 'plugins' && parts.length > 2) {
      const plugin = join(root, 'plugins', parts[1]!);
      const graphs = plugins.get(plugin) ?? [];
      graphs.push(file);
      plugins.set(plugin, graphs);
    }
  }
  mkdirSync(state, { recursive: true });
  for (const [plugin, graphs] of plugins) {
    let installed;
    try {
      const denyNetwork = () => { throw new Error('Network disabled in scene'); };
      const fetcher: typeof fetch = Object.assign(async () => denyNetwork(), { preconnect: denyNetwork });
      installed = await installPlugin(plugin, { root: state, yes: true, runRuntimeCommand: () => ({ status: 0 }), fetcher });
    } catch (error) { throw new Error(`${graphs.map(file => relative(root, file)).join(', ')}: ${String(error)}`); }
    for (const file of graphs) {
      const copy = join(installed.path, relative(plugin, file));
      const label = relative(root, file);
      try { loadGraphManifestForFile(copy, checkGraph(copy, label)); }
      catch (error) { throw new Error(`${label}: ${String(error)}`); }
    }
  }
  const template = await installMdOutputsTemplate(join(state, 'template'));
  const checks = Object.values(template.checks);
  if (checks.length !== 5 || checks.some(check => !check.pass)) throw new Error('Markdown template did not pass all five authoring checks');
  return { graphs: files.length, plugins: plugins.size };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-SHIPPED-ALL-INSTALL',
  title: 'All shipped Weave graphs install',
  engines: ['graph'],
  async run(ctx) {
    try {
      const result = await checkShippedGraphs(repository, join(ctx.universeRoot, 'state'));
      ctx.recorder.event('weave.shipped.install', result);

      // A shipped graph with one unrecognised word must be rejected before installation.
      const negativeRoot = join(ctx.universeRoot, 'unknown-word');
      const graphLabel = join('graphs', 'unknown-word.yaml');
      const word = 'scene_unknown_word';
      mkdirSync(join(negativeRoot, 'plugins'), { recursive: true });
      mkdirSync(join(negativeRoot, 'graphs'), { recursive: true });
      const shipped = discoverWeaveGraphs(repository)[0]!;
      writeFileSync(join(negativeRoot, graphLabel), `${readFileSync(shipped, 'utf8')}\n${word}: true\n`);
      let observed = 'no error';
      try {
        await checkShippedGraphs(negativeRoot, join(ctx.universeRoot, 'unknown-word-state'));
      } catch (error) {
        observed = String(error);
      }
      if (!observed.includes(graphLabel) || !observed.includes(word)) {
        throw new Error(`Expected unknown-word error naming ${graphLabel} and ${word}; observed: ${observed}`);
      }
      return { ok: true };
    } catch (error) {
      const message = String(error);
      return { ok: false, diff: message, reason: message };
    }
  },
}];
