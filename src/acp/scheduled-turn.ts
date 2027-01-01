// CHAT-SCHEDULE-OWN-CLOCK — one turn the service sends into a conversation by itself. It goes through the same door a window uses
// (an ACP connection, inside the process), so the answer, the tools, the saved history and the approvals are those of the chat.
// Nobody may be looking: a step that needs the person's approval is refused here, and the answer says what waits for them.
import * as acp from '@agentclientprotocol/sdk';
import { debug } from '../debug/log.js';
import { automationFacts } from '../domains/automation-facts.js';
import { endToldElsewhere } from '../notices/chat-notices.js';
import { updateSessionMeta } from '../session/index.js';
import { writeInputSourceMeta } from './input-source-meta.js';
import type { AcpConnectionHandler } from './transport/types.js';

export interface ScheduledTurnInput { jobId: string; sessionId: string | null; text: string; /** Values from outside, already marked as information. They follow the text in a part of their own. */ data?: string; maxMs: number; /** The confirmed card named an organ and its mission. */ organ?: boolean; /** The person pressed Stop. */ signal?: AbortSignal; /** Whoever began it tells its end, so the conversation does not ring as well. */ quiet?: boolean }

export async function runScheduledTurn(onConnection: AcpConnectionHandler, input: ScheduledTurnInput): Promise<{ sessionId: string; stopReason: string; /** The answer in words, for who wants more than the conversation. */ said: string }> {
  let said = '';
  const up = new TransformStream<Uint8Array, Uint8Array>();
  const down = new TransformStream<Uint8Array, Uint8Array>();
  const app = acp.client({ name: 'elanous-automations' })
    .onNotification(acp.methods.client.session.update, ({ params: { update } }) => { // the windows of the conversation draw it
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') said += update.content.text;
    })
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
      debug.log('chat.clock', 'approval-needed', { sessionId: params.sessionId, tool: params.toolCall.title ?? null });
      return { outcome: { outcome: 'cancelled' as const } };
    });
  // Owner's own service, web chat rules: exactly what the person's window has when they type the same line.
  const served = Promise.resolve(onConnection({
    readable: up.readable, writable: down.writable, peerId: 'service:automations', audience: 'operator', webClient: true, close: async () => { /* both ends live here */ },
  }));
  served.catch(() => { /* the request below fails with the reason */ });
  const conn = app.connect(acp.ndJsonStream(up.writable, down.readable));
  let begun = '';
  let limit: ReturnType<typeof setTimeout> | undefined, loud: (() => void) | undefined;
  try {
    await conn.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientInfo: { name: 'elanous-automations', version: '1' }, clientCapabilities: {} });
    let sessionId = '';
    if (input.sessionId) {
      // One that cannot be opened fails here: an answer never goes to another conversation.
      await conn.agent.request(acp.methods.agent.session.load, { sessionId: input.sessionId, cwd: '/', mcpServers: [] });
      sessionId = input.sessionId;
    } else sessionId = (await conn.agent.request(acp.methods.agent.session.new, { cwd: '/', mcpServers: [] })).sessionId;
    if (!input.sessionId) begun = sessionId;
    if (input.quiet) loud = endToldElsewhere(sessionId);
    const facts = automationFacts(input.text); // of the owner's own sentence, never of what came in with an event
    const turn = conn.agent.request(acp.methods.agent.session.prompt, {
      sessionId, prompt: [{ type: 'text', text: input.text }, ...[input.data, facts].flatMap((text) => text ? [{ type: 'text' as const, text }] : [])], _meta: { ...writeInputSourceMeta({ kind: 'scheduled', jobId: input.jobId }), ...(input.organ ? { elanousAutomationOrgan: true } : {}), ...(facts ? { elanousFactsGiven: true } : {}) },
    });
    const cancel = (): void => { void conn.agent.notify(acp.methods.agent.session.cancel, { sessionId }); };
    if (input.signal?.aborted) cancel(); else input.signal?.addEventListener('abort', cancel, { once: true });
    const tooLong = new Promise<never>((_, reject) => {
      // nobody is there to press Stop: a run ends at the Automation's own time limit
      limit = setTimeout(() => {
        cancel();
        reject(new Error(`stopped after ${Math.round(input.maxMs / 60_000)} minutes`));
      }, input.maxMs);
    });
    const { stopReason } = await Promise.race([turn, tooLong]);
    return { sessionId, stopReason, said };
  } finally {
    clearTimeout(limit); loud?.();
    // The list says that the person's Automation began it. A conversation the person began keeps its own beginning.
    if (begun) try { updateSessionMeta(begun, (m) => { m.begunBy = 'automation'; }); } catch (error) { debug.log('chat.clock', 'mark-failed', { sessionId: begun, error: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); }
    conn.close();
  }
}
