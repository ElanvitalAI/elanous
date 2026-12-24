// ASK-ANSWERED-IN-THE-CHAT — a question of a running goal, answered in the window that started it. A customer's computer has no
// headquarters, so `eln decisions raise` is refused there and the question never reached the person (12-24, a class PC on Windows).
// The run lives in this process, so its open question does too: when the process ends, the run ends with it.
/** Asks in the window that started the run; `note` null = no answer (not now · time over · stopped). */
export type CopilotAnswerHere = (onOpen: (card: string) => void, signal: AbortSignal | undefined, waitMs: number) => Promise<{ card: string; note: string | null }>;

export const ASK_CARD = /^ask:(copilot-[\w-]{1,80}):(\d{1,4})$/;

const open = new Map<string, (note: string | null) => void>();

/** The asking side of one run. */
export function askHere(run: string): CopilotAnswerHere {
  let n = 0;
  return (onOpen, signal, waitMs) => new Promise((resolve) => {
    const card = `ask:${run}:${++n}`;
    const end = (note: string | null): void => {
      if (!open.delete(card)) return;
      clearTimeout(timer);
      signal?.removeEventListener('abort', gone);
      resolve({ card, note });
    };
    const gone = (): void => end(null);
    // nobody has to answer: the question closes after the policy's `human.wait_ms`
    const timer = setTimeout(gone, waitMs);
    open.set(card, end);
    signal?.addEventListener('abort', gone, { once: true });
    if (signal?.aborted) return gone();
    onOpen(card);
  });
}

/** The person's answer (null = «not now»). False: this question is not open in this process (answered, ended, another run's). */
export function answerHere(card: string, note: string | null): boolean {
  const end = open.get(card);
  if (!end) return false;
  end(note);
  return true;
}
