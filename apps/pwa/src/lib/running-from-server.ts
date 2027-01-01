import type { SessionSummary } from './sessions-service';
import type { RunningChat } from './running-chats';

/** The list is authoritative after its first successful answer, including an empty list. */
export function runningFromServer(received: boolean, sessions: readonly SessionSummary[], local: readonly RunningChat[]): readonly RunningChat[] {
  return received ? sessions.filter((s) => s.running).map((s) => ({ sessionId: s.id })) : local;
}
