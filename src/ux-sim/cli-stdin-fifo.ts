import { execFileSync } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';

/** Feed a small fixture through the real FIFO accepted by readPipedStdin. */
export async function withCliStdinFifo<T>(fifo: string, text: string, run: (path: string) => Promise<T>): Promise<T> {
  execFileSync('mkfifo', [fifo]);
  // Keep a writer open while simCli synchronously opens its read descriptor.
  const holder = openSync(fifo, 'r+');
  let pending: Promise<T>;
  try {
    writeSync(holder, text);
    pending = run(fifo);
  } finally {
    closeSync(holder);
  }
  return pending;
}
