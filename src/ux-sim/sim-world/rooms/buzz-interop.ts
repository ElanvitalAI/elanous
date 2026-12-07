// Done when: a synthetic Buzz invite and owner mention reach Elan over ACP stdio.
import * as acp from '@agentclientprotocol/sdk';
import { runAcpServer } from '../../../acp/server.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import type { BuzzInteropReceipt, BuzzInvite, BuzzMention, BuzzPublication } from './buzz-interop-contract.js';

function addressedToMember(invite: BuzzInvite | undefined, event: BuzzMention): boolean {
  return invite !== undefined
    && event.channelId === invite.channelId
    && event.authorPubkey === invite.ownerPubkey
    && event.mentionPubkeys.includes(invite.memberPubkey);
}

function syntheticBuzzPublisher(authorPubkey: string) {
  const publications: BuzzPublication[] = [];
  return {
    publications,
    publish(reply: Omit<BuzzPublication, 'authorPubkey'>) {
      publications.push({ ...reply, authorPubkey });
    },
  };
}

async function runMention(
  ctx: SimWorldScenarioContext,
  event: BuzzMention,
  publish: ReturnType<typeof syntheticBuzzPublisher>['publish'],
  expectedReply: string,
): Promise<BuzzInteropReceipt> {
  const bridge = createInProcessAcpBridge();
  const turns: { sessionId: string; userText: string }[] = [];
  const chunks: { sessionId: string; text: string }[] = [];
  const server = runAcpServer({
    stdioInput: bridge.a.readable,
    stdioOutput: bridge.a.writable,
    requireSessionToolCwd: true,
    runTurn: async ({ sessionId, userText, push }) => {
      turns.push({ sessionId, userText });
      // The stand-in for the agent's Buzz CLI call reads its destination from the ACP prompt.
      const channelId = /^Channel: (.+)$/m.exec(userText)?.[1];
      const replyTo = /^Reply to: (.+)$/m.exec(userText)?.[1];
      if (!channelId || !replyTo) throw new Error('Missing Buzz publication destination in ACP prompt');
      publish({ channelId, replyTo, text: expectedReply });
      await push(expectedReply);
    },
  });
  const client = acp.client({ name: 'synthetic-buzz-acp' })
    .onNotification(acp.methods.client.session.update, ({ params: { sessionId, update } }) => {
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        chunks.push({ sessionId, text: update.content.text });
      }
    })
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  try {
    const { protocolVersion } = await client.agent.request(acp.methods.agent.initialize, {
      protocolVersion: 1, clientCapabilities: {},
    });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, {
      cwd: ctx.universeRoot, mcpServers: [],
    });
    const prompt = [
      '<buzz-event>', `Event ID: ${event.eventId}`, `From: ${event.authorPubkey}`,
      `Content: ${event.text}`, '</buzz-event>',
      '<context>', `Channel: ${event.channelId}`, `Reply to: ${event.eventId}`, '</context>',
    ].join('\n');
    const { stopReason } = await client.agent.request(acp.methods.agent.session.prompt, {
      sessionId, prompt: [{ type: 'text', text: prompt }],
    });
    if (protocolVersion !== 1 || !sessionId || stopReason !== 'end_turn'
      || turns.length !== 1 || turns[0]?.sessionId !== sessionId || turns[0].userText !== prompt
      || chunks.some((chunk) => chunk.sessionId !== sessionId)
      || chunks.map((chunk) => chunk.text).join('') !== expectedReply) {
      throw new Error('The ACP session did not complete exactly one mention turn with the expected text');
    }
    return { protocolVersion, sessionId, stopReason };
  } finally {
    client.close();
    await bridge.b.writable.close();
    await server;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOMS-INTEROP-SPIKE',
  title: 'An invited Elan receives a Buzz mention over stdio ACP',
  async run(ctx) {
    const elanIdentity = 'sim-elan';
    const publisher = syntheticBuzzPublisher(elanIdentity);
    const invite: BuzzInvite = { channelId: 'sim-room', memberPubkey: elanIdentity, ownerPubkey: 'sim-owner' };
    const mention: BuzzMention = {
      channelId: invite.channelId, authorPubkey: invite.ownerPubkey, eventId: 'sim-mention',
      mentionPubkeys: [invite.memberPubkey], text: '@Elan acknowledge this room mention.',
    };
    if (addressedToMember(undefined, mention)
      || addressedToMember(invite, { ...mention, mentionPubkeys: [] })
      || addressedToMember(invite, { ...mention, authorPubkey: 'sim-visitor' })
      || addressedToMember(invite, { ...mention, channelId: 'sim-other-room' })
      || !addressedToMember(invite, mention)) {
      return { ok: false, diff: 'The synthetic owner mention did not match the room membership contract' };
    }
    ctx.recorder.event('buzz.synthetic.invite', { ...invite });
    ctx.recorder.event('buzz.synthetic.mention', { ...mention });
    const expectedReply = 'Elan received the room mention.';
    const { sessionId, ...receipt } = await runMention(ctx, mention, publisher.publish, expectedReply);
    const [reply] = publisher.publications;
    if (publisher.publications.length !== 1 || !reply
      || reply.channelId !== mention.channelId || reply.replyTo !== mention.eventId
      || reply.authorPubkey !== invite.memberPubkey || reply.text !== expectedReply) {
      return { ok: false, diff: 'The published Buzz reply did not match the triggering mention and invited member' };
    }
    ctx.recorder.event('buzz.synthetic.published', { ...reply });
    // ACP session IDs are minted at runtime. Record a stable correlation for replay.
    ctx.recorder.event('acp.mention.completed', { ...receipt, session: 'room-session', sessionEstablished: Boolean(sessionId) });
    return { ok: true };
  },
}];
