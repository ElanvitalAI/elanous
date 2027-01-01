/** The chat answers this process is writing now, scheduled ones included: how many (UPDATE-WITHOUT-ASKING: a restart would end them), and in which
 *  chats (CHATS-RUNNING-MARK-FROM-SERVER: every device's list says «working»). In memory only: after a new start nobody writes. */
const running = new Map<object, string>();
const listeners = new Set<(sessionId: string) => void>();
const changed = (sessionId: string): void => {
  for (const told of listeners) try { told(sessionId); } catch { /* one listener cannot hold a turn */ }
};

export function beginRunningTurn(sessionId: string): () => void {
  const turn = {};
  running.set(turn, sessionId);
  changed(sessionId);
  return () => { if (running.delete(turn)) changed(sessionId); };
}
export const runningTurns = (): number => running.size;
export const turnRunsIn = (sessionId: string): boolean => { for (const id of running.values()) if (id === sessionId) return true; return false; };
/** Told each time a turn of a chat begins or ends. */
export function onRunningTurn(listener: (sessionId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const waiting = new Map<object, string>();
/** A permission or question is open until its disposer is called. */
export function beginWaitingForYou(sessionId: string): () => void {
  const question = {}; waiting.set(question, sessionId); changed(sessionId);
  return () => { if (waiting.delete(question)) changed(sessionId); };
}
export function turnWaitsIn(sessionId: string): boolean {
  for (const id of waiting.values()) if (id === sessionId) return true;
  return false;
}
