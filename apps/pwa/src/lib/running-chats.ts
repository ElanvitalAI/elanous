// DESKTOP-SIMPLE-MODE · Running (대표 12-06 18:0x · the Antigravity rail's «Running» list) — the conversations with a turn in
// flight from this page, for the chat list's «Running» section (a dot per conversation · gone when the turn ends).
//
// One small store: ChatLayout marks a turn's conversation running when the turn starts and done in the turn's `finally`
// (success · error · Stop alike), so a row can never outlive its turn. The list reads it with useRunningChats().
// 세 얼굴: 관측 = data-elanous-running-chats (count) · data-elanous-running-chat (each id) on the list — the turn's own
//          webterm.chat.runturn.* lines already log its start and end /
//          판단 근거 = the session ids in the store / 수복과 인계 = the turn's finally always clears its row.

import { useSyncExternalStore } from 'react';

export interface RunningChat { sessionId: string }

/** Turns in flight per conversation (two overlapping turns of one chat keep its row until the last one ends). */
const turns = new Map<string, number>();
let running: readonly RunningChat[] = [];
const listeners = new Set<() => void>();
const publish = () => {
  running = [...turns.keys()].map((sessionId) => ({ sessionId }));
  for (const l of listeners) l();
};

/** A turn of `sessionId` started. */
export function markChatRunning(sessionId: string): void {
  if (!sessionId) return;
  const n = turns.get(sessionId) ?? 0;
  turns.set(sessionId, n + 1);
  if (n === 0) publish();
}

/** A turn of `sessionId` ended (any way); the row goes with the last one. */
export function markChatDone(sessionId: string): void {
  const n = turns.get(sessionId);
  if (n === undefined) return;
  if (n > 1) { turns.set(sessionId, n - 1); return; }
  turns.delete(sessionId);
  publish();
}

export function runningChats(): readonly RunningChat[] { return running; }

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const EMPTY: readonly RunningChat[] = [];
/** The running conversations, in the order their first turn started. */
export function useRunningChats(): readonly RunningChat[] {
  return useSyncExternalStore(subscribe, runningChats, () => EMPTY);
}
