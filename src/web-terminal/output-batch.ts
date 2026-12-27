/**
 * TERMINAL-OUTPUT-BATCH — sends a shell's output in few messages.
 *
 * A shell printing 5 MB hands it over in 10,000-15,000 pieces, and each became a message of its own: wrapped twice as JSON,
 * sent, parsed and drawn. Now the first piece after a pause goes at once, so a typed key is not delayed, and what follows
 * within batch_ms travels together. Order and content stay the same.
 *
 * TERMINAL-WINDOWS-BIG-OUTPUT: a print that keeps going widens its window — batch_ms doubling up to max_batch_ms — so the
 * stream leaves as a few wide messages instead of one per batch_ms. No single message holds much more than flush_kb: a
 * burst that fills that much goes at once rather than waiting for the window. Fewer, wider messages: the app spends its
 * per-message cost (wrap, parse, draw) on a dozen instead of several hundred.
 */
import policy from '../../graphs/policies/terminal-output.yaml';

const { batch_ms: BATCH_MS, max_batch_ms: MAX_BATCH_MS, flush_kb: FLUSH_KB } = policy as {
  batch_ms: number;
  max_batch_ms: number;
  flush_kb: number;
};
const FLUSH_KB_CHARS = FLUSH_KB * 1024; // a message carries at most this much (in pieces' own units)

export interface OutputBatch {
  push(chunk: string): void;
  /** Send what is waiting now: before the shell or this viewer goes away. */
  flush(): void;
}

export function batchOutput(send: (data: string) => void): OutputBatch {
  let waiting: string[] = [];
  let waitingChars = 0;
  let windowMs = BATCH_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (waiting.length === 0) return;
    const data = waiting.join('');
    waiting = [];
    waitingChars = 0;
    // The stream keeps going: this window is what it was, the next one is twice as wide (up to max_batch_ms).
    const arm = windowMs;
    windowMs = Math.min(windowMs * 2, MAX_BATCH_MS);
    timer = setTimeout(flush, arm);
    // No single message holds much more than flush_kb: what piled up wider than that goes as a few wide messages.
    for (let i = 0; i < data.length; i += FLUSH_KB_CHARS) send(data.slice(i, i + FLUSH_KB_CHARS));
  };
  return {
    push(chunk) {
      waiting.push(chunk);
      waitingChars += chunk.length;
      if (!timer) {
        // A pause came before this piece: it goes at once, and the window starts narrow again.
        windowMs = BATCH_MS;
        flush();
        return;
      }
      // A burst faster than the window does not wait for it: filled to flush_kb, it goes now.
      if (waitingChars >= FLUSH_KB_CHARS) flush();
    },
    flush() {
      flush();
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}