import { spawn } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { directoryLease } from '../version/directory-lease.js';
import { debug } from '../debug/log.js';
import { LOG_RETENTION_DEFAULTS, registerLogStoreSink } from '../mss/logging/log-store.js';
import { spotShortOfRoom } from '../kit/resource-facts/spot-room.js';
import { DELETING, pruneDevVersions } from './self-update.js';

type Plan = { root: string; current: string; previous: string; proven: string[]; keepHours: number; most: number; maxMs: number };

// The watcher can stop a deletion even if the worker is stuck in filesystem I/O.
function watch(plan: Plan): void {
  let closeLog: (() => void) | null = null;
  try { closeLog = registerLogStoreSink(sink => debug.registerSink(sink), 'cli', LOG_RETENTION_DEFAULTS); } catch { /* file log remains */ }
  const child = spawn(process.execPath, [import.meta.path, 'work', JSON.stringify(plan)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '', timedOut = false, finished = false;
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { errors = (errors + chunk).slice(-4000); });
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, plan.maxMs);
  const finish = (reason: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    const removed = output.split('\n').filter(line => line.startsWith('removed ')).length;
    const last = output.split('\n').find(line => line.startsWith('outcome '))?.slice(8);
    try { debug.log('self-update', 'dev-cleanup-finished', { removed, skipped: timedOut ? 'clean-up time ended' : last ?? reason, errors }); debug.flush(); closeLog?.(); } catch { /* install stands */ }
  };
  child.once('error', error => finish(String(error)));
  child.once('close', (code, signal) => finish(`worker exited ${code ?? signal}`));
}

export function work(plan: Plan, prune = pruneDevVersions, short = spotShortOfRoom): void {
  const dir = join(plan.root, 'versions');
  // The lock is held by the worker, so a killed watcher cannot admit another worker.
  const unlock = directoryLease(dir, true);
  if (!unlock) { console.log('outcome another clean-up is running'); return; }
  const pin = directoryLease(join(dir, plan.current), false);
  if (!pin) { unlock(); console.log('outcome installed version is being retired'); return; }
  try {
    const deadline = Date.now() + plan.maxMs;
    // A killed worker leaves these names; the worker lease makes recovery exclusive.
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (Date.now() >= deadline) { console.log('outcome clean-up time ended'); return; }
      if (entry.isDirectory() && entry.name.startsWith(DELETING)) rmSync(join(dir, entry.name), { recursive: true, force: true });
    }
    // `most` spares a server with room. A spot short of disk goes on until it has room; the time limit holds there too.
    for (let count = 0; count < plan.most || short(dir); count++) {
      if (Date.now() >= deadline) { console.log('outcome clean-up time ended'); return; }
      // A fresh process scan and the original retention rules are applied for each deletion.
      const result = prune({ ...plan, most: 1, deadline }, dir, undefined, undefined, undefined, undefined, true);
      for (const name of result.removed) console.log(`removed ${name}`);
      if (result.skipped || !result.removed.length) { console.log(`outcome ${result.skipped ?? 'finished'}`); return; }
    }
    console.log('outcome finished');
  } catch (error) { console.log(`outcome clean-up failed: ${String(error)}`); }
  finally { pin(); unlock(); }
}

if (import.meta.main) {
  const plan = JSON.parse(process.argv[3] ?? '{}') as Plan;
  if (process.argv[2] === 'watch') watch(plan);
  else if (process.argv[2] === 'work') work(plan);
}
