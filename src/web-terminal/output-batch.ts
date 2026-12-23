/**
 * TERMINAL-OUTPUT-BATCH — sends a shell's output in few messages.
 *
 * A shell printing 5 MB hands it over in 10,000-15,000 pieces, and each became a message of its own: wrapped twice as JSON,
 * sent, parsed and drawn. Now the first piece after a pause goes at once, so a typed key is not delayed, and what follows
 * within batch_ms travels together. Order and content stay the same.
 */
import policy from '../../graphs/policies/terminal-output.yaml';

const { batch_ms: BATCH_MS } = policy as { batch_ms: number };

export interface OutputBatch {
  push(chunk: string): void;
  /** Send what is waiting now: before the shell or this viewer goes away. */
  flush(): void;
}

export function batchOutput(send: (data: string) => void): OutputBatch {
  let waiting: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (waiting.length === 0) return;
    const data = waiting.join('');
    waiting = [];
    // The next pieces wait again: a long print goes out as one message per batch_ms.
    timer = setTimeout(flush, BATCH_MS);
    send(data);
  };
  return {
    push(chunk) {
      waiting.push(chunk);
      if (!timer) flush();
    },
    flush() {
      flush();
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
