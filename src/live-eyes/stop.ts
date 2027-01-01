// LIVE-EYES-STOP-IS-OURS — neither a failed local request nor a failed desktop request is confirmation.
import { requestHandStop } from '../rtcu/hand-stop.js';

export type HandStopAnswer = { stopped: boolean; unsure?: true };

export async function stopHand(root: string, app: () => Promise<HandStopAnswer>): Promise<HandStopAnswer> {
  let written = true;
  try { requestHandStop(root, 'tray'); } catch { written = false; }
  let answer: HandStopAnswer;
  try { answer = await app(); } catch { return { stopped: false, unsure: true }; }
  if (!written || answer.unsure || !answer.stopped) return { stopped: false, unsure: true };
  return answer;
}
