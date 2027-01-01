export const CHAT_QUEUE_LIMIT = 5;

export interface ChatQueueEntry {
  id: number;
  text: string;
  literal?: boolean;
  /** When the person sent it: waiting here does not make it newer. */
  typedAt?: number;
  /** STOP-KEEPS-THE-WAITING-MESSAGES — the person pressed Stop: it goes only when they press «Send» on it. */
  held?: boolean;
  /** «Send» on a message that the service holds. It stays there until it is on its way. */
  heldId?: string;
  /** The id of its first sending. When nobody knows whether it arrived, it goes under the same id again, and the service takes it once. */
  sendId?: string;
  /** «Send» on a message that only this page holds: as it stood in the held list. It stands there again when it does not go out. */
  was?: ChatQueueEntry;
}

/** What still goes by itself, one after the other. */
export const nextChats = (queue: readonly ChatQueueEntry[]): ChatQueueEntry[] => queue.filter((entry) => !entry.held);

/** Stop: nothing of the queue goes by itself any more. What the service holds is still in its list, so it only leaves the queue. */
export function holdChats(queue: readonly ChatQueueEntry[]): ChatQueueEntry[] {
  return queue.filter((entry) => !entry.heldId).map((entry) => entry.was ?? { ...entry, held: true });
}

export function enqueueChat(queue: readonly ChatQueueEntry[], entry: ChatQueueEntry): { queue: ChatQueueEntry[]; error?: string } {
  if (!entry.text.trim()) return { queue: [...queue] };
  if (nextChats(queue).length >= CHAT_QUEUE_LIMIT) return { queue: [...queue], error: '줄이 찼습니다' };
  return { queue: [...queue, { ...entry, text: entry.text.trim() }] };
}

export function dequeueChat(queue: readonly ChatQueueEntry[]): { entry: ChatQueueEntry | undefined; queue: ChatQueueEntry[] } {
  const entry = nextChats(queue)[0];
  return { entry, queue: queue.filter((one) => one !== entry) };
}

export function removeChat(queue: readonly ChatQueueEntry[], id: number): ChatQueueEntry[] {
  return queue.filter((entry) => entry.id !== id);
}

export function clearChatQueue(): ChatQueueEntry[] {
  return [];
}
