// MCP proxy-call intent (CHAIN-CUT-1): moved out of server.ts so non-MCP transports (the REST shim at
// /v1/tools/<id>/call in nexus/api/meta-api.ts) emit the same PFC capture event without importing the MCP server.
import { userIntentLogger } from '../user-intent/index.js';

/** Which transport handed the call in (McpServerContext.origin). */
export type McpCallOrigin = 'mcp-http' | 'mcp-stdio' | 'rest';

/** Emit a `system.mcp.proxy_call` user-intent event for a single
 *  tool dispatch. Best-effort — sink failures swallowed upstream by
 *  `userIntentLogger.emit`, and the outer try/catch keeps the
 *  JSON-RPC contract clean if the singleton itself throws.
 *
 *  Exported so non-MCP transports (REST shim at /v1/tools/<id>/call)
 *  can fan into the same PFC capture seam without duplicating the
 *  event shape. */
export function emitProxyCallIntent(
  toolName: string,
  origin: McpCallOrigin | undefined,
  success: boolean,
  errorKind?: string,
): void {
  if (!origin) return;
  try {
    userIntentLogger().emit({
      surface: 'tui',
      intent: {
        layer: 'system',
        kind: 'system.mcp.proxy_call',
        target: { kind: 'tool', id: toolName },
        value: { origin },
      },
      outcome: errorKind !== undefined ? { success, error_kind: errorKind } : { success },
    });
  } catch { /* best-effort */ }
}
