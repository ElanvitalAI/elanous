import type { AppDecision } from './decide.js';

export interface AppLadder {
  step: 'a' | 'b' | 'c';
  why: string;
  needs: string[];
}

/** Choose the lowest place supported by the rule decision and explicit requirements. */
export function decideLadder(decision: AppDecision, requirements: readonly string[] = []): AppLadder {
  if (decision.step === 'c') return { step: 'c', why: 'The app must run while this computer is off.', needs: ['A joined computer'] };
  const durableQueue = requirements.flatMap(text => text.split(/\n+/u).map(line => line.trim()).filter(Boolean)).find(text =>
    /(?:queue|큐|알림)/iu.test(text) && /(?:restart|reboot|다시\s*켜|재시작|재부팅)/iu.test(text) &&
    /(?:surviv|persist|durab|outlive|must not lose|빠지면\s*안|잃지|유지|보존)/iu.test(text));
  if (durableQueue) return { step: 'b', why: `“${durableQueue}” requires a durable queue.`, needs: ['A local container engine', 'A durable queue and persistent storage'] };
  return { step: 'a', why: 'This computer can run the app natively.', needs: ['This computer'] };
}
