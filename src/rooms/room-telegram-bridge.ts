import type { Later } from '../members/later.js';
import type { TgCallbackQuery, TgIncoming, TelegramBot } from '../telegram.js';
import { canSeeRoom, type RoomLedger, type RoomPrincipal } from './room-ledger.js';
import type { RoomsDecisions } from './rooms-api.js';

export interface RoomTelegramBinding {
  readonly chatId: number;
  readonly topicId: number;
  readonly roomId: string;
  readonly thread: string;
  readonly users: Readonly<Record<string, string>>;
}

export interface RoomTelegramBridgeOptions {
  readonly bindings: readonly RoomTelegramBinding[];
  readonly ledger: RoomLedger;
  readonly principalFor: (address: string) => Later<Extract<RoomPrincipal, { kind: 'human' }> | null>;
  readonly bot: Pick<TelegramBot, 'sendMessage' | 'answerCallbackQuery' | 'clearMessageReplyMarkup'>;
  readonly decisions?: RoomsDecisions;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
}

export interface RoomTelegramBridge {
  receive(message: Pick<TgIncoming, 'chatId' | 'threadId' | 'userId' | 'messageId' | 'text'>): Later<void>;
  approve(query: TgCallbackQuery): Promise<void>;
  idle(): Promise<void>;
  dispose(): void;
}

export function createRoomTelegramBridge(options: RoomTelegramBridgeOptions): RoomTelegramBridge {
  const { bindings, ledger, principalFor, bot, decisions, log } = options;
  const topic = (chatId?: number, threadId?: number) =>
    bindings.find((binding) => binding.chatId === chatId && binding.topicId === threadId);
  const principal = async (binding: RoomTelegramBinding, userId: number) => {
    const address = binding.users[String(userId)];
    return address ? await principalFor(address) : null;
  };
  let pending = Promise.resolve();
  let stopped = false;

  const subscription = ledger.onMessage((message, room, origin) => {
    if (origin || message.fromKind === 'server') return;
    const binding = bindings.find((entry) => entry.roomId === room.id && entry.thread === (message.thread ?? message.id));
    if (!binding) return;
    pending = pending.then(async () => {
      if (stopped) return;
      // A bound Telegram chat must be private and restricted to this mapped audience.
      // Recheck Rooms access when queued work is sent, including suspended members.
      const readers = await Promise.all(Object.values(binding.users).map(async (address) => await principalFor(address)));
      if (room.dm || !readers.every((reader) => reader && canSeeRoom(reader, room))) {
        log('delivery-refused', { room: room.id, message: message.id });
        return;
      }
      const name = message.fromKind === 'agent' ? message.from.replace(/^agent:/, 'elan:') : message.fromName ?? message.from;
      const card = message.card;
      const open = card && !room.answers.has(message.id) && !(card.decisionRef && decisions?.closed(card.decisionRef));
      const replyMarkup = open && card ? { inline_keyboard: card.options.map(({ label, key }) =>
        [{ text: label, callback_data: `room:${message.id}:${key}` }]) } : undefined;
      const sent = await bot.sendMessage(binding.chatId, `[${name}] ${[message.body, ...(message.shared ?? []).flatMap((thing) => [thing.title, thing.url])].filter(Boolean).join('\n')}`, { threadId: binding.topicId, replyMarkup });
      log(sent ? 'message-exported' : 'delivery-failed', { room: room.id, message: message.id });
    }).catch(() => log('delivery-failed', { room: room.id, message: message.id }));
  });

  return {
    async receive(message) {
      if (stopped || !message.text.trim()) return;
      const binding = topic(message.chatId, message.threadId);
      if (!binding) return;
      const author = await principal(binding, message.userId);
      if (!author || ledger.roomState(binding.roomId)?.dm) return;
      const result = ledger.post(author, binding.roomId, { body: message.text, thread: binding.thread },
        { chatId: binding.chatId, topicId: binding.topicId, messageId: message.messageId });
      log(result.ok ? 'message-imported' : 'import-refused', { room: binding.roomId, ...(result.ok ? {} : { reason: result.error }) });
    },
    async approve(query) {
      if (stopped) return;
      const match = /^room:(rmsg-([1-9]\d*)-[a-f0-9]{6}):([a-z0-9-]{1,24})$/.exec(query.data);
      if (!match) return;
      const binding = topic(query.chatId, query.threadId);
      const author = binding && await principal(binding, query.userId);
      if (binding && author && query.messageId && !ledger.roomState(binding.roomId)?.dm) {
        const page = ledger.read(author, binding.roomId, { thread: binding.thread, after: Number(match[2]) - 1, limit: 1 });
        const card = page.ok ? page.value.messages[0] : undefined;
        if (card?.id === match[1] && card.card && !card.deleted) {
          const answer = ledger.answerCard(author, binding.roomId, card.id, match[3]!, decisions?.decide);
          const text = answer.ok ? (match[3] === 'approve' ? 'Approved' : 'Answer recorded') : answer.message;
          log(answer.ok ? 'card-answered' : 'answer-refused', { room: binding.roomId, card: card.id, ...(answer.ok ? {} : { reason: answer.error }) });
          await bot.answerCallbackQuery(query.id, { text: text.slice(0, 200) });
          if (answer.ok || answer.error === 'card-closed') {
            await bot.clearMessageReplyMarkup(binding.chatId, query.messageId).catch(() => log('keyboard-clear-failed', { card: card.id }));
          }
          return;
        }
      }
      await bot.answerCallbackQuery(query.id, { text: 'This card is unavailable here.' });
    },
    idle: () => pending,
    dispose() {
      stopped = true;
      subscription.dispose();
    },
  };
}
