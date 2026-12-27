// SUBAGENT-TOOLS-PARITY: the assigned workspace keeps the CLI coding guards;
// external tools retain their existing browser door and MCP grant checks.
import { buildCliAgentTools, withConfiguredWebSearch } from './agent-cli.js';
import { browserGroup } from '../mcp/browser-group.js';
import { withoutPerson } from '../mcp/call-approval.js';
import { bootstrapMcpProxyRuntimes } from '../tool-runtime/mcp-proxy-bootstrap.js';
import { dispatchToolByName, listToolRuntimes } from '../tool-runtime/registry.js';
import type { UserConfig } from '../user-config.js';

type Catalog = ReturnType<typeof buildCliAgentTools>;
export interface BodyToolOptions {
  signal?: AbortSignal;
  browserDispatch?: Catalog['dispatch'];
}

/** Complete configured discovery before taking the immutable per-body tool snapshot. */
export async function prepareBodyTools(): Promise<void> {
  await bootstrapMcpProxyRuntimes().ready;
}

export function buildBodyToolCatalog(cfg: UserConfig, cwd: string, options: BodyToolOptions = {}): Catalog {
  const built = withConfiguredWebSearch(buildCliAgentTools(cfg, undefined, cwd), 'agent');
  // Native runtime wrappers can use the parent session cwd. Only external MCP
  // proxies belong here; file/test/git work stays on the workspace-bound CLI path.
  const proxies = listToolRuntimes('tui').filter(runtime => runtime.id.includes('.')
    && runtime.surfaces?.includes('mcp') && runtime.surfaces.includes('tui'));
  const names = new Set(built.specs.map(spec => spec.name));
  const external = new Map<string, string>();
  const specs = [...built.specs];
  for (const runtime of proxies) {
    if (names.has(runtime.spec.name)) continue;
    names.add(runtime.spec.name);
    external.set(runtime.spec.name, runtime.id);
    specs.push(runtime.spec);
  }
  if (!names.has(browserGroup.name)) specs.push({ name: browserGroup.name,
    description: browserGroup.description, parameters: browserGroup.inputSchema });
  return { ...built, specs, dispatch: async (name, args, context) => {
    const signal = context?.signal ?? options.signal;
    if (signal?.aborted) throw new Error('Body tool call cancelled');
    if (external.has(name)) return withoutPerson(() => dispatchToolByName(external.get(name)!, args, { surface: 'tui', signal }));
    if (name !== browserGroup.name) return built.dispatch(name, args, { signal });
    if (options.browserDispatch) return options.browserDispatch(name, args, { signal });
    const { handleMcpRequest } = await import('../mcp/server.js');
    const reply = await handleMcpRequest({ jsonrpc: '2.0', id: 'body-browser', method: 'tools/call',
      params: { name, arguments: args } });
    if (reply.error) return { ok: false, error: reply.error.message };
    const result = reply.result as { structuredContent?: unknown; content?: { type: string }[] };
    return result.content?.some(block => block.type === 'image') ? result : result.structuredContent;
  } };
}
