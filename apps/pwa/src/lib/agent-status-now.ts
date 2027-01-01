import type { ChatMessage } from './chat-message-types';
import type { DaemonClient } from './daemon-client';
import { debugLog } from './debug';

/** What an agent does now, by its name, as the service has it. */
export type AgentsNow = ReadonlyMap<string, { readonly status: string; readonly lastEvent?: string }>;

const SHOWN: Record<string, 'running' | 'queued' | 'done' | 'error'> = { working: 'running', awaiting: 'queued', done: 'done', err: 'error' };

/** Asked once after the news of it was missed. No answer counts as «nobody works»: the next step says so again by itself. */
export async function agentsNow(client: Pick<DaemonClient, 'fetchJson'>): Promise<AgentsNow> {
  try {
    const { agents } = await client.fetchJson<{ agents: { agentId: string; status: string; lastEvent?: string }[] }>('/v1/agent-status');
    return new Map(agents.map((agent) => [agent.agentId, agent]));
  } catch (error) {
    debugLog('webterm.agent-status.now-failed', { error: String(error) });
    return new Map();
  }
}

/** A status that still says «at work» is brought to what is true now; only the newest answer can be at work. Ended ones stay. */
export function settleAgentStatuses(messages: ChatMessage[], now: AgentsNow): ChatMessage[] {
  const newest = messages.map((message) => message.role).lastIndexOf('assistant');
  let changed = false;
  const next = messages.map((message, at) => {
    if (!message.blocks?.some((block) => block.kind === 'agent_status' && (block.status === 'running' || block.status === 'queued'))) return message;
    changed = true;
    return { ...message, blocks: message.blocks.flatMap((block) => {
      if (block.kind !== 'agent_status' || (block.status !== 'running' && block.status !== 'queued')) return [block];
      const agent = now.get(block.agentId), status = agent && SHOWN[agent.status];
      if (!agent || !status || (at !== newest && (status === 'running' || status === 'queued'))) return [];
      const { lastEvent: _then, ...rest } = block;
      return [{ ...rest, status, ...(agent.lastEvent !== undefined ? { lastEvent: agent.lastEvent } : {}) }];
    }) };
  });
  return changed ? next : messages;
}
