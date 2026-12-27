// QUEUE-WRITE-BOUND (12-26 TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-U1 deep-dive): every serve-loop queue write runs a
// synchronous `flock` child under the queue lock, on the worker's only thread. A lock that never frees (a wedged
// writer · a fork-starved host) froze the whole worker mid-park: the ledger had already said `train.parked`, the
// file never got the line, and no requeue-refused row ever fired — the thread was stuck inside the write, past the
// scene's whole wait. The write must refuse into the loop's giveBack retry (the no-car-lost design) instead.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';
import { fileQueueStore } from './queue.js';

const queueModule = JSON.stringify(fileURLToPath(new URL('./queue.ts', import.meta.url)));
const parkedNote = 'parked: repair-lane head=' + 'a'.repeat(40) + ' (train-culprit)';

test('a queue write that cannot take the lock refuses into the retry instead of freezing the loop', async () => {
  if (!Bun.which('flock')) return; // no real flock to wedge — the freeze shape cannot be driven here
  const dir = mkdtempSync(join(tmpdir(), 'queue-write-bound-'));
  const file = join(dir, 'queue');
  const lock = `${file}.lk`;
  const result = join(dir, 'result');
  const release = join(dir, 'release');
  writeFileSync(file, '201|park-first\n');
  writeFileSync(lock, '');
  // The write runs in its own child: a synchronous hang must be observed from outside, not freeze the test thread.
  const child = `
import { writeFileSync } from 'node:fs';
import { fileQueueStore } from ${queueModule};
const [file, lock, result] = process.argv.slice(2);
try {
  fileQueueStore(file, lock, { writeLockWaitSec: 1 }).requeue([{ pr: 202, note: ${JSON.stringify(parkedNote)} }]);
  writeFileSync(result, 'written');
} catch (e) { writeFileSync(result, 'refused: ' + String(e)); }
`;
  const script = join(dir, 'writer.mjs');
  writeFileSync(script, child);
  // Another process holds the queue lock until the test frees it — the wedged-writer shape.
  const holder = Bun.spawn(
    ['flock', lock, 'sh', '-c', 'while [ ! -e "$1" ]; do sleep 0.02; done', 'hold', release],
    { stdout: 'ignore', stderr: 'ignore' },
  );
  const writer = Bun.spawn([process.execPath, script, file, lock, result], { stdout: 'ignore', stderr: 'ignore' });
  try {
    const settled = await Promise.race([writer.exited, Bun.sleep(4_000).then(() => 'hung')]);
    expect(settled).not.toBe('hung'); // before the fix the child never exits: the write waits on the lock forever
    const outcome = readFileSync(result, 'utf8');
    expect(outcome).toMatch(/^refused: .*queue .*rc=/); // the refusal names the queue file
    // The refused write left the queue intact (tmp+mv writes are atomic) — 202 is still only in memory, retryable.
    expect(readFileSync(file, 'utf8')).toBe('201|park-first\n');
    // Once the wedge clears, the retry the serve loop already runs every tick lands the line — no car is lost.
    writeFileSync(release, '');
    await holder.exited;
    fileQueueStore(file, lock, { writeLockWaitSec: 1 }).requeue([{ pr: 202, note: parkedNote }]);
    expect(readFileSync(file, 'utf8')).toBe(`202|${parkedNote}\n201|park-first\n`);
  } finally {
    try { holder.kill(); } catch { /* already exited */ }
    try { writer.kill(); } catch { /* already exited */ }
  }
});
