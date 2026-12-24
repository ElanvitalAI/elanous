import { negotiateMcpProtocolVersion, type JsonRpcResponse } from '../../mcp/protocol.js';
import { studioMcpPolicy, studioServerKey } from './connect.js';
import type { StudioCommand, StudioContext } from './registry.js';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createStudioServer(registry: ReadonlyMap<string, StudioCommand>, ctx: StudioContext) {
  let chat = false;
  return async (request: unknown): Promise<JsonRpcResponse | undefined> => {
    const id = record(request) && (typeof request.id === 'number' || typeof request.id === 'string') ? request.id : null;
    const error = (code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });
    const ok = (result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });
    if (!record(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string'
      || (request.id !== undefined && request.id !== null && id === null)) return error(-32600, 'Invalid Request');
    if (request.id === undefined) return undefined;
    if (request.params !== undefined && !record(request.params)) return error(-32602, 'Invalid params');

    const locale = ctx.locale ?? 'en';
    const params = request.params;
    switch (request.method) {
      case 'initialize':
        chat = record(params?.clientInfo) && params.clientInfo.name === studioMcpPolicy.chat_client;
        return ok({
          protocolVersion: negotiateMcpProtocolVersion(params?.protocolVersion),
          capabilities: { tools: {} },
          serverInfo: { name: studioServerKey, version: '1.0.0' },
        });
      case 'tools/list':
        return ok({ tools: Array.from(registry.values(), ({ id, title, input }) => ({
          name: id, title: title[locale], inputSchema: input,
          ...(studioMcpPolicy.chat[id] ? { description: `${studioMcpPolicy.chat[id].changes[locale]} ${studioMcpPolicy.chat[id].undo[locale]}` } : ((id === 'booth.edit' || id === 'booth.state') ? { description: title[locale] } : {})),
        })) });
      case 'tools/call': {
        const command = typeof params?.name === 'string' ? registry.get(params.name) : undefined;
        if (!command) return error(-32602, 'Unknown tool');
        const args = params?.arguments === undefined ? {} : params.arguments;
        if (!record(args)) return error(-32602, 'Invalid tool arguments');
        try {
          const structuredContent = await command.run({ ...ctx, chat }, args);
          const text = typeof structuredContent.message === 'string' ? structuredContent.message : JSON.stringify(structuredContent);
          return ok({ content: [{ type: 'text', text }], structuredContent, isError: false });
        } catch {
          return error(-32603, 'Internal error');
        }
      }
      default:
        return error(-32601, 'Method not found');
    }
  };
}
