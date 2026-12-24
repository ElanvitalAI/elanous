import { existsSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';

const path = workerData as string;
let start: number | null = null;
parentPort!.postMessage({ ready: true });
function poll(): void {
  if (existsSync(path)) start ??= performance.now();
  else if (start !== null) {
    parentPort!.postMessage({ heldMs: performance.now() - start });
    return;
  }
  setTimeout(poll, 1);
}
poll();
