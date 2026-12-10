// Server-side stop port for the chat work view (DESKTOP-CHAT-ACTION-TIMELINE).
// Kept out of index.ts: the PWA bundles index.ts and its webpack build cannot resolve agent/stop-request (0.4.10 prepare broke on it).
import type { StopPort } from './index.js';

/** The real stop: one request through the one stop door (agent/stop-request.ts) for this body's session. */
export const stopDoorPort = (who: string): StopPort => async (sessionId, reason) => {
  const { requestStop } = await import('../../agent/stop-request.js');
  const { outcome } = await requestStop({ who, target: sessionId, reason });
  return { stopped: outcome.stopped, alreadyEnded: outcome.alreadyEnded };
};
