// CHAIN-CUT-1 — the child plugin runtime contract: registers every default tool runtime (src/tool-runtime/index.ts),
// then exposes the runtime registry next to the plugin routes. Import this only from a composition root (Next TUI REPL)
// or a test; modules inside the app import child-plugin-routes.ts and receive this contract by injection
// (agent-cli `ChildPluginRuntimeBinding`), so the registration barrel stays out of the import tangle.
import { dispatchToolByName, getToolRuntime, listToolRuntimes, registerAllDefaultToolRuntimes } from '../tool-runtime/index.js';
import type { ToolRuntimeContext } from '../tool-runtime/types.js';
import {
  createChildPluginRoutes,
  type ChildPluginRuntimeBinding,
  type ChildPluginRuntimeContract,
  type ChildPluginRuntimeOptions,
} from './child-plugin-routes.js';

export * from './child-plugin-routes.js';

export function createChildPluginRuntimeContract(options: ChildPluginRuntimeOptions = {}): ChildPluginRuntimeContract {
  registerAllDefaultToolRuntimes({ mcpLazyBoot: true });
  const context: ToolRuntimeContext = { surface: 'tui', ...(options.verifiedOwner ? { verifiedOwner: options.verifiedOwner } : {}) };
  const routes = createChildPluginRoutes(options);
  return {
    hostTools: routes.hostTools,
    runtimeTools: listToolRuntimes('tui'),
    getToolRuntime,
    dispatchToolRuntime: (name, args, signal) => dispatchToolByName(name, args, { ...context, signal }),
    // Forward the caller’s turn signal to the graph approval boundary unchanged.
    dispatchPluginTool: (name, args, signal) => routes.dispatchPluginTool(name, args, signal),
  };
}

/** The binding agent-cli `buildCliAgentTools` takes: the options plus this module's contract factory. */
export function childPluginRuntimeBinding(options: ChildPluginRuntimeOptions = {}): ChildPluginRuntimeBinding {
  return { options, create: createChildPluginRuntimeContract };
}
