import { AsyncLocalStorage } from 'node:async_hooks';
import { fstatSync, writeSync } from 'node:fs';
import { format } from 'node:util';

// Preserve the intake JSON newline rule while waiting for the stream's write callback.
export async function writeStdoutFully(text: string): Promise<void> {
  await new Promise<void>((resolve) => { process.stdout.write(text.endsWith('\n') ? text : `${text}\n`, () => resolve()); });
}

export async function writeStderrFully(text: string): Promise<void> {
  await new Promise<void>((resolve) => { process.stderr.write(text.endsWith('\n') ? text : `${text}\n`, () => resolve()); });
}

const syncOutputCapture = new AsyncLocalStorage<(fd: 1 | 2, text: string) => void>();

/** Capture direct descriptor writes only within an in-process CLI simulation. */
export function withCapturedSyncOutput<T>(capture: (fd: 1 | 2, text: string) => void, run: () => T): T {
  return syncOutputCapture.run(capture, run);
}

const STALL_WAITS = 1_000; // not-policy: about two seconds without progress, then the stream keeps the rest in memory

/** Write every byte now. A pipe takes 64 KiB at a time; a reader that is slower than us is waited for. After a long stall the
 *  rest goes to the stream, so a paused reader (`| less`) never blocks this process and still gets everything. */
export function writeFullySync(fd: 1 | 2, text: string): void {
  const line = text.endsWith('\n') ? text : `${text}\n`;
  const capture = syncOutputCapture.getStore();
  if (capture) { capture(fd, line); return; }
  const stream = fd === 1 ? process.stdout : process.stderr;
  const bytes = Buffer.from(line, 'utf8');
  if (stream.writableLength > 0) { stream.write(bytes); return; } // keep the order of what is already queued
  for (let at = 0, waits = 0; at < bytes.length;) {
    try { at += writeSync(fd, bytes, at); waits = 0; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPIPE') return; // the reader has gone
      if (code !== 'EAGAIN') throw error;
      if (++waits > STALL_WAITS) { stream.write(bytes.subarray(at)); return; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); // not-policy: the pipe is full, give the reader a moment
    }
  }
}

const isPipe = (fd: 1 | 2): boolean => { try { const s = fstatSync(fd); return s.isFIFO() || s.isSocket(); } catch { return false; } };

/** Bun drops what `console.log` prints past the first 64 KiB of a full pipe once anything has touched `process.stdout`
 *  (12-22: `eln host list` 65,536 of 138,053 bytes · `world ls` 65,536 of 3,038,628 · `commitment list` 65,536 of 5,410,239 —
 *  every reader got broken JSON or half a list). The CLI entry installs this once; terminals and files are left alone. */
export function installPipeSafeConsole(): void {
  if (isPipe(1)) { const out = (...args: unknown[]) => writeFullySync(1, `${format(...args)}\n`); console.log = out; console.info = out; }
  if (isPipe(2)) { const err = (...args: unknown[]) => writeFullySync(2, `${format(...args)}\n`); console.error = err; console.warn = err; }
}
