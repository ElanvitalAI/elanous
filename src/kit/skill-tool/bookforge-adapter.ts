import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { bookforgePdfFailure, bookforgePdfResult, createBookforgePdfRegistry, probeBookforgePdf } from '../../graph-runner/capability-providers/bookforge-app-docs.js';
import { loadGraphPluginFromDir } from '../../graph-runner/graph-manifest-loader.js';
import { lastJsonObject, runGraph } from '../../graph-runner/runner.js';
import { graphRouteHandlerAllowed } from '../../tool-router/index.js';

export { probeBookforgePdf };

const pluginRoot = resolve(import.meta.dir, '../../../plugins/bookforge');

export function bookforgeInputFailure(why: string, manuscript: unknown, folder: string) {
  const existing = typeof manuscript === 'string' && isAbsolute(manuscript)
    && statSync(manuscript, { throwIfNoEntry: false })?.isDirectory();
  return bookforgePdfFailure(why, existing ? resolve(manuscript as string) : resolve(folder, 'book'));
}

export async function runBookforgeAdapter(aiTool: string, input: Record<string, string>, outDir: string, root?: string) {
  const { graphs, plugin } = loadGraphPluginFromDir(pluginRoot);
  const handler = plugin.contributes.aiTools?.find(tool => tool.name === aiTool)?.handler;
  if (!handler || !graphRouteHandlerAllowed(handler, new Set(Object.keys(graphs)))) {
    throw new Error('Bookforge plugin graph handler is unavailable');
  }
  const graph = graphs[handler.replace(/^(?:\.\/)?graph:/, '')]!;
  // This CLI adapter is bound to the shipped Bookforge plugin.
  const state = await runGraph(graph.file, {
    input: { ...input, outDir }, quiet: true,
    deps: { root, capabilityProviders: createBookforgePdfRegistry(pluginRoot) },
  });
  const node = state.nodes.find(node => node.nodeId === graph.template.entryNode);
  const result = bookforgePdfResult(lastJsonObject(node?.output)?.result);
  return result ?? bookforgeInputFailure(node?.error ?? `Bookforge graph ${state.status}`, input.manuscript, outDir);
}
