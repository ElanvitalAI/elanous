/**
 * LOOP-AGENT-VOICE-API thin surface adapters (els · webchat · telegram · mobile):
 * Every surface calls the exact same Nexus endpoint:
 *   - `POST /v1/agents/<id>/voice` `{ text, from, refs, surface, thread }`
 *   - `POST /v1/agents/<id>/proposals/<proposalId>/decide` `{ decision, by, surface, reason? }`
 *   - `GET  /v1/agents/<id>/voice/thread`
 * Zero duplicate agent logic per surface.
 */
import type { AgentVoiceProposalCard, AgentVoiceResponseBody } from './agent-voice-api.js';
import type { ThreadTurn } from '../../loop-agent/memory.js';

export type AgentVoiceSurface = 'els' | 'webchat' | 'telegram' | 'mobile';

export interface AgentVoiceTransport {
  readonly baseUrl: string;
  readonly authToken?: string;
  readonly fetchImpl: (request: Request) => Promise<Response>;
}

export interface AgentVoiceCallInput {
  readonly agentId: string;
  readonly text: string;
  readonly from: string;
  readonly refs?: readonly string[];
  readonly thread?: string;
}

export interface AgentVoiceDecideInput {
  readonly agentId: string;
  readonly proposalId: string;
  readonly decision: 'approved' | 'rejected';
  readonly by: string;
  readonly reason?: string;
}

export interface AgentVoiceSurfaceAdapter {
  readonly surface: AgentVoiceSurface;
  say(input: AgentVoiceCallInput): Promise<AgentVoiceResponseBody>;
  sayMention(input: { readonly message: string; readonly from: string; readonly refs?: readonly string[]; readonly thread?: string }): Promise<AgentVoiceResponseBody>;
  decideProposal(input: AgentVoiceDecideInput): Promise<AgentVoiceProposalCard>;
  readThread(agentId: string, thread?: string): Promise<readonly ThreadTurn[]>;
}

/** Parse `@guardian <text>` or `@loop:guardian <text>` into `{ agentId, text }`. */
export function parseLoopAgentMention(message: string): { readonly agentId: string; readonly text: string } | null {
  const m = /^\s*@(?:loop:)?([a-z0-9][a-z0-9-]{0,63})\s+([\s\S]+)$/iu.exec(message);
  if (!m) return null;
  const text = m[2]!.trim();
  if (!text) return null;
  return { agentId: m[1]!.toLowerCase(), text };
}

function buildHeaders(authToken?: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
  };
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/u, '');
}

/** Create a thin surface adapter bound to one surface name (`els` | `webchat` | `telegram` | `mobile`). */
export function createSurfaceVoiceAdapter(
  surface: AgentVoiceSurface,
  transport: AgentVoiceTransport,
): AgentVoiceSurfaceAdapter {
  const base = normalizeBaseUrl(transport.baseUrl);
  const headers = buildHeaders(transport.authToken);

  const say = async (input: AgentVoiceCallInput): Promise<AgentVoiceResponseBody> => {
    const cleanId = input.agentId.replace(/^loop:/iu, '').trim().toLowerCase();
    const refs = [...new Set([`surface:${surface}`, ...(input.refs ?? [])])];
    const req = new Request(`${base}/v1/agents/${encodeURIComponent(cleanId)}/voice`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text: input.text,
        from: input.from,
        refs,
        surface,
        ...(input.thread ? { thread: input.thread } : {}),
      }),
    });
    const res = await transport.fetchImpl(req);
    const data = (await res.json()) as AgentVoiceResponseBody & { error?: string };
    if (!res.ok) throw new Error(`agent-voice(${surface}) HTTP ${res.status}: ${data.error ?? 'failed'}`);
    return data;
  };

  const sayMention = async (input: {
    readonly message: string;
    readonly from: string;
    readonly refs?: readonly string[];
    readonly thread?: string;
  }): Promise<AgentVoiceResponseBody> => {
    const parsed = parseLoopAgentMention(input.message);
    if (!parsed) throw new Error(`agent-voice(${surface}): expected @<agentId> <text>`);
    return say({
      agentId: parsed.agentId,
      text: parsed.text,
      from: input.from,
      refs: input.refs,
      thread: input.thread,
    });
  };

  const decideProposal = async (input: AgentVoiceDecideInput): Promise<AgentVoiceProposalCard> => {
    const cleanId = input.agentId.replace(/^loop:/iu, '').trim().toLowerCase();
    const req = new Request(`${base}/v1/agents/${encodeURIComponent(cleanId)}/proposals/${encodeURIComponent(input.proposalId)}/decide`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        decision: input.decision,
        by: input.by,
        surface,
        ...(input.reason ? { reason: input.reason } : {}),
      }),
    });
    const res = await transport.fetchImpl(req);
    const data = (await res.json()) as { proposal?: AgentVoiceProposalCard; error?: string };
    if (!res.ok || !data.proposal) throw new Error(`agent-voice-decide(${surface}) HTTP ${res.status}: ${data.error ?? 'failed'}`);
    return data.proposal;
  };

  const readThread = async (agentId: string, thread?: string): Promise<readonly ThreadTurn[]> => {
    const cleanId = agentId.replace(/^loop:/iu, '').trim().toLowerCase();
    const qs = thread ? `?thread=${encodeURIComponent(thread)}` : '';
    const req = new Request(`${base}/v1/agents/${encodeURIComponent(cleanId)}/voice/thread${qs}`, {
      method: 'GET',
      headers,
    });
    const res = await transport.fetchImpl(req);
    const data = (await res.json()) as { turns?: readonly ThreadTurn[]; error?: string };
    if (!res.ok) throw new Error(`agent-voice-thread(${surface}) HTTP ${res.status}: ${data.error ?? 'failed'}`);
    return data.turns ?? [];
  };

  return { surface, say, sayMention, decideProposal, readThread };
}

export const createElsVoiceAdapter = (transport: AgentVoiceTransport): AgentVoiceSurfaceAdapter =>
  createSurfaceVoiceAdapter('els', transport);

export const createWebchatVoiceAdapter = (transport: AgentVoiceTransport): AgentVoiceSurfaceAdapter =>
  createSurfaceVoiceAdapter('webchat', transport);

export const createTelegramVoiceAdapter = (transport: AgentVoiceTransport): AgentVoiceSurfaceAdapter =>
  createSurfaceVoiceAdapter('telegram', transport);

export const createMobileVoiceAdapter = (transport: AgentVoiceTransport): AgentVoiceSurfaceAdapter =>
  createSurfaceVoiceAdapter('mobile', transport);
