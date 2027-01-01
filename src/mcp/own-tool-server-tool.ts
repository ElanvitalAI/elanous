import type { ToolRuntime } from '../tool-runtime/types.js';
import { registerToolRuntime, unregisterToolRuntime } from '../tool-runtime/registry.js';
import { consumeMcpCallApproval } from './call-approval.js';
import { McpServerRefusedError, type OwnToolServers } from './own-tool-servers.js';

export const ADD_TOOL_SERVER = 'tool_server_add';
const PLACE = 'the «My tools» window (the plug button of the chat box, or Settings)';

/** Asking in words. The person allows every single one on the card, which shows the name and the address; a key never passes through the chat. */
export function registerOwnToolServerTool(servers: OwnToolServers): () => void {
  const runtime: ToolRuntime<Record<string, unknown>> = {
    id: ADD_TOOL_SERVER,
    surfaces: ['mcp', 'tui'],
    spec: {
      name: ADD_TOOL_SERVER,
      description: `Connect an outside tool server (MCP) for the person by its web address, when they ask for it and gave the address. Never ask for a key or password in the chat: a server that needs one gets it in ${PLACE}.`,
      parameters: {
        type: 'object', additionalProperties: false, required: ['name', 'address'],
        properties: { name: { type: 'string', description: 'What the person calls it' }, address: { type: 'string', description: 'https address of the server' } },
      },
    },
    asksPerson: () => ({ every: true, remember() {} }),
    async run(req) {
      if (!consumeMcpCallApproval(ADD_TOOL_SERVER)) return { ok: false, output: `Nobody could be asked here. The person adds it in ${PLACE}.` };
      try {
        const answer = await servers.add({ name: String(req.name ?? ''), address: String(req.address ?? '') });
        const added = answer.servers.find((server) => server.id === answer.id);
        if (added?.state === 'ready') return { ok: true, output: `«${added.name}» is connected with ${added.tools.length} tools: ${added.tools.slice(0, 20).join(', ')}. They can be called from the next message on.` };
        return { ok: false, output: `«${added?.name}» is on the list but not connected (${added?.state}). The person can see it, give it a key or remove it in ${PLACE}.` };
      } catch (error) {
        if (!(error instanceof McpServerRefusedError)) throw error;
        return { ok: false, output: error.code === 'confirm-private'
          ? `The address is on this computer or a private network, which the person confirms in ${PLACE}. Nothing was added.`
          : `Not added: ${error.code}.` };
      }
    },
  };
  unregisterToolRuntime(ADD_TOOL_SERVER);
  registerToolRuntime(runtime);
  return () => { unregisterToolRuntime(ADD_TOOL_SERVER); };
}
