import { join } from 'node:path';
import { createRoomLedger, type RoomPrincipal, type RoomResult } from '../../../rooms/room-ledger.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { createRoomTelegramBridge } from '../../../rooms/room-telegram-bridge.js';
import { TelegramBot } from '../../../telegram.js';
import type { SimWorldScenario } from '../types.js';

function value<T>(result: RoomResult<T>): T {
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOMS-TG-FORUM-BRIDGE',
  title: 'Telegram forum topic and Rooms thread exchange messages and answer an agent card',
  async run(ctx) {
    const ledger = createRoomLedger({ dir: join(ctx.universeRoot, 'rooms'), policy: readRoomsPolicy() });
    const owner: Extract<RoomPrincipal, { kind: 'human' }> = { kind: 'human', address: 'human:owner', spaces: ['personal:owner'] };
    const agent = { kind: 'agent', address: 'elan:design' } as const;
    const room = value(ledger.createRoom(owner, { title: 'Design review', space: 'personal:owner' }));
    value(ledger.invite(owner, room.id, agent.address));
    const root = value(ledger.post(owner, room.id, { body: 'Review thread' })).message.id;
    const target = { chatId: -101, threadId: 42 };
    const sent: { chatId: number; topicId?: number; text: string; data?: string }[] = [];
    const acknowledgments: string[] = [];
    const inbound = { ...target, userId: 7, messageId: 11, text: 'Can we ship?' };
    const raw = { message_id: inbound.messageId, text: inbound.text, chat: { id: target.chatId, type: 'supergroup' },
      from: { id: 7 }, message_thread_id: target.threadId, is_topic_message: true };
    const updates: { update_id: number; message?: unknown; callback_query?: unknown }[] = [
      { ...raw, is_topic_message: false }, { ...raw, message_thread_id: 99 },
      { ...raw, from: { id: 8 } }, raw, raw,
    ].map((message, index) => ({ message, update_id: index + 1 }));
    const bot = new TelegramBot({
      token: '1:synthetic', allowedUsers: [7], onMessage: async () => undefined, perChatGapMs: 0,
      onForumText: (message) => bridge.receive(message), log: () => {},
      fetchImpl: Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const method = String(input).split('/').at(-1);
        if (method === 'getUpdates') {
          if (updates.length) return Response.json({ ok: true, result: updates.splice(0) });
          bot.stop();
          return Response.json({ ok: true, result: [] });
        }
        const body = JSON.parse(String(init?.body));
        if (method === 'sendMessage') {
          sent.push({ chatId: body.chat_id, topicId: body.message_thread_id, text: body.text, data: body.reply_markup?.inline_keyboard[0]?.[0]?.callback_data });
          return Response.json({ ok: true, result: { message_id: sent.length } });
        }
        if (method === 'answerCallbackQuery') acknowledgments.push(body.text);
        return Response.json({ ok: true, result: true });
      }, { preconnect: fetch.preconnect }),
    });
    const bridge = createRoomTelegramBridge({
      ledger, bindings: [{ chatId: target.chatId, topicId: target.threadId, roomId: room.id, thread: root, users: { '7': owner.address } }],
      principalFor: (address) => address === owner.address ? owner : null,
      log: (event, fields) => ctx.recorder.event(event, fields),
      bot,
    });
    const unsubscribe = bot.onCallbackQuery((query) => bridge.approve(query));
    try {
      await bot.start();
      value(ledger.post(owner, room.id, { body: 'Unrelated room message' }));
      const card = value(ledger.post(agent, room.id, { thread: root, body: 'Ship the design?', card: {
        options: [{ key: 'approve', label: 'Approve' }, { key: 'reject', label: 'Reject' }],
      } })).message;
      await bridge.idle();
      const tap = { ...target, id: 'tap', messageId: 1, userId: 7, data: sent[0]?.data ?? '' };
      await bridge.approve({ ...tap, threadId: 99 });
      await bridge.approve({ ...tap, userId: 8 });
      const before = value(ledger.read(owner, room.id, { thread: root }));
      const callback_query = { id: tap.id, from: { id: tap.userId }, data: tap.data,
        message: { chat: raw.chat, message_id: tap.messageId, message_thread_id: target.threadId } };
      // Re-enter the poller with the two inline taps, including an attempted second answer.
      updates.push({ update_id: 6, callback_query }, { update_id: 7, callback_query });
      await bot.start();
      const after = value(ledger.read(owner, room.id, { thread: root }));
      const inboundLines = after.messages.filter((message) => message.body === inbound.text);
      const ok = inboundLines.length === 1 && inboundLines[0]?.from === owner.address
        && sent.length === 1 && sent[0]?.chatId === target.chatId && sent[0]?.topicId === target.threadId
        && sent[0]?.text === '[elan:design] Ship the design?' && !before.cards[card.id]
        && after.cards[card.id]?.choice === 'approve' && after.cards[card.id]?.by === owner.address
        && acknowledgments.filter((text) => text === 'Approved').length === 1;
      const proof = { inbound: inboundLines.length, outbound: sent, answer: after.cards[card.id] ?? null, acknowledgments };
      ctx.recorder.event('rooms.telegram.done-when', proof);
      return ok ? { ok } : { ok, reason: 'Forum bridge contract failed', diff: JSON.stringify(proof) };
    } finally {
      unsubscribe();
      bot.stop();
      bridge.dispose();
      ledger.dispose();
    }
  },
}];
