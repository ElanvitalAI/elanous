// CLASS-RELAY-REVOKE-FEEDBACK — the desktop chat runs through the ACP turn (daemon-runtime → core-turn bridge). After the instructor
// withdrew a class code (12-12 retest on a clean Win11 VM and a Mac), the refused turn threw CoreTurnAuthRejectedError and the
// student read «응답 오류» · «openrouter HTTP 401». This wraps that turn: a failure that is a refused class key that ended
// (withdrawn · expired · spent — kit/compute-grant/class-ended.ts asks the relay and clears the seat from this device) answers with
// one plain sentence instead; any other failure is thrown on unchanged. Language: Hangul in the person's words → ko, else LANG,
// else the machine locale.
import { classCreditTurnNotice, classNoticeLocale } from '../kit/compute-grant/class-ended.js';
import { debug } from '../debug/log.js';

type Notice = (failure: string, locale: string | null) => Promise<string | null>;
interface TurnLike { sessionId: string; userText: string; isAborted(): boolean; push(chunk: string): Promise<void> }

export function withClassCreditNotice<T extends TurnLike>(run: (turn: T) => Promise<void>, opts: { notice?: Notice; machineLocale?: () => string | undefined } = {}): (turn: T) => Promise<void> {
  const notice = opts.notice ?? classCreditTurnNotice;
  const machineLocale = opts.machineLocale ?? (() => Intl.DateTimeFormat().resolvedOptions().locale);
  return async (turn: T): Promise<void> => {
    try {
      await run(turn);
    } catch (err) {
      if (turn.isAborted()) throw err;
      const failure = `${String((err as { status?: unknown } | null)?.status ?? '')} ${err instanceof Error ? `${err.name} ${err.message}` : String(err)}`;
      const text = await notice(failure, classNoticeLocale(turn.userText, process.env, machineLocale())).catch(() => null);
      if (!text) throw err;
      try { debug.log('acp.turn', 'class-credit-ended', { sessionId: turn.sessionId }); } catch { /* observation */ }
      await turn.push(text);
    }
  };
}
