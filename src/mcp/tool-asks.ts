import policy from '../../graphs/policies/mcp-tool-asks.yaml';
import { debug } from '../debug/log.js';
import { patchUserConfig } from '../nexus/config/user-config.js';
import { toWireToolName } from '../tool-runtime/mcp-wire-name.js';
import { listToolRuntimes } from '../tool-runtime/registry.js';
import type { McpTool } from './client.js';

/** What a chat with a person in it asks before a connected server's tool runs. */
export interface McpToolAsk {
  /** Deletes or spends: asked every time and never remembered. */
  every: boolean;
  /** The name the person gave the server; its tools carry only plain letters. */
  serverName?: string;
  /** The person chose «always»: no more questions for this tool, also after a restart. */
  remember(): void;
}

/** The server can only add a question here: a tool that says of itself that it is harmless is still an unknown tool. */
export function mcpToolAsksEveryTime(tool: McpTool): boolean {
  const said = tool.annotations;
  if (said && typeof said === 'object' && (said as Record<string, unknown>).destructiveHint === true) return true;
  const description = (tool.description ?? '').toLowerCase();
  if (policy.every_time_phrases.some((phrase: string) => description.includes(phrase))) return true;
  const words = tool.name.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase().split(/[^a-z0-9]+/u).filter(Boolean);
  return !policy.read_verbs.includes(words[0]) && words.some((word) => policy.every_time_words.includes(word));
}

/** `undefined`: not a connected server's tool, or one the person already allowed for good. */
export function mcpToolAsk(name: string): McpToolAsk | undefined {
  const wire = toWireToolName(name.startsWith('functions.') ? name.slice('functions.'.length) : name);
  return listToolRuntimes('tui').find((runtime) => runtime.asksPerson && toWireToolName(runtime.spec.name) === wire)?.asksPerson?.();
}

/** Writes the answer where the person's other allowed tools are, so it can be read and taken back there. */
export function rememberMcpTool(serverId: string, toolName: string): void {
  try {
    patchUserConfig((cfg) => {
      const servers = (cfg as { mcp?: { servers?: unknown } }).mcp?.servers;
      const row = Array.isArray(servers) ? servers.find((s) => s && typeof s === 'object' && s.id === serverId) : undefined;
      if (!row) return false;
      const listed = Array.isArray(row.authorizedTools) ? row.authorizedTools : [];
      if (listed.includes(toolName)) return false;
      row.authorizedTools = [...listed, toolName];
    });
    debug.log('mcp.authorization', 'remembered', { serverId, toolName });
  } catch (error) {
    // The answer still holds until the app restarts.
    debug.log('mcp.authorization', 'remember-failed', { serverId, toolName, reason: String(error) }, { level: 'error' });
  }
}
