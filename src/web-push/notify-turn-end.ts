// A finished answer calls the person through the one door (ONE-DOOR-FOR-NOTICES): the door knows whether they are reading this very chat,
// which device they are at and whether it is night. Called by both ends of a turn:
//   - REST  /v1/prompt   → src/boot/daemon-prompt-turn.ts (after runCoreTurn returns)
//   - ACP WS runTurn     → src/boot/daemon-runtime.ts createDaemonRunTurn onTurnComplete
import { chatNotice } from '../notices/chat-notices.js';

/** Nothing for a turn the person stopped, or one without words. */
export async function notifyAgentTurnEnd(opts: { sessionId: string; finalText: string; stopReason?: string }): Promise<void> {
  if (opts.stopReason === 'aborted' || !opts.finalText.trim()) return;
  chatNotice('answer_done', opts.sessionId);
}
