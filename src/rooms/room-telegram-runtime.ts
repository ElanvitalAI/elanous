import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { TelegramBot } from '../telegram.js';
import { tryAcquireTelegramPollLock } from '../telegram-poll-lock.js';
import { createRoomTelegramBridge, type RoomTelegramBinding, type RoomTelegramBridgeOptions } from './room-telegram-bridge.js';

export function readRoomTelegramBindings(path: string): RoomTelegramBinding[] {
  const entries: unknown = parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(entries) || !entries.length) throw new Error('Expected a list of Rooms Telegram bindings');
  const topics = new Set<string>();
  const threads = new Set<string>();
  const audiences = new Map<number, string>();
  return entries.map((entry: Partial<RoomTelegramBinding> | null) => {
    const { chatId, topicId, roomId, thread, users } = entry ?? {};
    if (typeof chatId !== 'number' || !Number.isSafeInteger(chatId) || chatId >= 0 ||
        typeof topicId !== 'number' || !Number.isSafeInteger(topicId) || topicId <= 0 ||
        typeof roomId !== 'string' || !/^rm-[a-f0-9]{12}$/.test(roomId) ||
        typeof thread !== 'string' || !/^rmsg-[1-9]\d*-[a-f0-9]{6}$/.test(thread) ||
        !users || typeof users !== 'object' || Array.isArray(users) || !Object.keys(users).length ||
        Object.entries(users).some(([id, address]) =>
          !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || typeof address !== 'string' || !/^human:[^\s]+$/.test(address))) {
      throw new Error('Invalid Rooms Telegram binding');
    }
    const topicKey = `${chatId}:${topicId}`;
    const threadKey = `${roomId}:${thread}`;
    if (topics.has(topicKey) || threads.has(threadKey)) throw new Error('Rooms Telegram bindings must be one-to-one');
    const audience = JSON.stringify(Object.entries(users).sort(([a], [b]) => a.localeCompare(b)));
    if (audiences.has(chatId) && audiences.get(chatId) !== audience) throw new Error('Topics in a Telegram chat must have the same audience');
    audiences.set(chatId, audience);
    topics.add(topicKey);
    threads.add(threadKey);
    return { chatId, topicId, roomId, thread, users };
  });
}

export async function startRoomTelegramBridge(
  token: string,
  options: Omit<RoomTelegramBridgeOptions, 'bot' | 'log'>,
): Promise<() => void> {
  const log: RoomTelegramBridgeOptions['log'] = (event, fields) => debug.log('rooms.telegram', event, fields);
  for (const binding of options.bindings) {
    const room = options.ledger.roomState(binding.roomId);
    const principal = await options.principalFor(Object.values(binding.users)[0]!);
    const seq = Number(binding.thread.split('-')[1]);
    const page = principal && options.ledger.read(principal, binding.roomId, { after: seq - 1, limit: 1 });
    const root = page && page.ok ? page.value.messages[0] : undefined;
    if (!room || room.dm || root?.id !== binding.thread || root.thread || root.deleted) {
      throw new Error('Rooms Telegram binding requires an existing room thread root');
    }
  }
  const lock = tryAcquireTelegramPollLock(token, 'rooms-telegram');
  if (!lock.ok) {
    log('poll-lock-unavailable', {});
    return () => {};
  }
  try {
    const bot = new TelegramBot({
      token,
      allowedUsers: [...new Set(options.bindings.flatMap((binding) => Object.keys(binding.users).map(Number)))],
      onMessage: async () => undefined,
      conflictAlert: async () => false,
      onForumText: async (message) => await bridge.receive(message),
    });
    const bridge = createRoomTelegramBridge({ ...options, bot, log });
    const unsubscribe = bot.onCallbackQuery((query) => bridge.approve(query));
    void bot.start().catch(() => log('poller-failed', {})).finally(lock.release);
    log('poller-started', { bindings: options.bindings.length });
    return () => {
      unsubscribe();
      bridge.dispose();
      bot.stop();
    };
  } catch (error) {
    lock.release();
    throw error;
  }
}
