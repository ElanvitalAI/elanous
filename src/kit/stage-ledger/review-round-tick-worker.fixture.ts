// Test worker: synchronize two real tick processes on the same ledger.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runReviewLoopTick } from './review-live.js';

const [root, worker] = process.argv.slice(2);
if (!root || !worker) throw new Error('root and worker required');
writeFileSync(join(root, `ready-${worker}`), 'ready');
const deadline = Date.now() + 10_000;
while (!existsSync(join(root, 'start'))) {
  if (Date.now() > deadline) throw new Error('start timed out');
  // Yield while the parent synchronizes both workers before the concurrent tick.
  await Bun.sleep(5);
}
const result = runReviewLoopTick(root, new Date('2026-12-12T04:00:00.000Z'), { tickId: 'parallel' });
console.log(JSON.stringify(result));
if (!result.ok) process.exitCode = 1;
