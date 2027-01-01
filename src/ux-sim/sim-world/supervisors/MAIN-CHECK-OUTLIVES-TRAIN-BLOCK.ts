// MAIN-CHECK-OUTLIVES-TRAIN-BLOCK — SimKit scene for `sh()` timeout enforcement (overdue child at 250ms vs 200ms -> rc 124,
// finished child during blocked loop -> rc 0) and `childMainStatus()` restart/stop lifecycle.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sh } from '../../../land-graph/train/live.js';
import { childMainStatus } from '../../../land-graph/train/main-refresh.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const until = async (ok: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await Bun.sleep(25);
  return ok();
};
const lines = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : []);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-CHECK-OUTLIVES-TRAIN-BLOCK',
  title: 'sh() kills an overdue child at 250ms against timeoutMs=200 with rc 124 while keeping a finished child rc 0 across a loop block',
  async run(ctx) {
    // 1. Overdue child (250ms) against timeoutMs=200 must be killed with rc 124 (not given 100ms extra runtime).
    const overdue = await sh('sleep', ['0.25'], { timeoutMs: 200, killGraceMs: 200 });
    if (overdue.rc !== 124) {
      return simWorldFailure('overdue child at 250ms against timeoutMs=200 did not return rc 124', `rc=${overdue.rc}`);
    }

    // 2. Child that already finished while the event loop was blocked keeps rc 0 and full stdout.
    const blockedRun = sh('bash', ['-c', 'head -c 60000 /dev/zero | tr "\\0" x; exit 0'], { timeoutMs: 300 });
    Bun.sleepSync(700);
    const finished = await blockedRun;
    if (finished.rc !== 0 || finished.out.length !== 60_000) {
      return simWorldFailure('finished child during blocked loop lost its result', `rc=${finished.rc} len=${finished.out.length}`);
    }

    // 3. childMainStatus restarts a crashed child, records the ledger row, and stops cleanly on stop().
    const workDir = join(ctx.universeRoot, `main-check-${ctx.seed}`);
    mkdirSync(workDir, { recursive: true });
    const outFile = join(workDir, 'out');
    const binFile = join(workDir, 'bin.ts');
    writeFileSync(binFile, `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(outFile)}, process.argv.slice(2).join('-') + ' ' + process.pid + '\\n');
setTimeout(() => process.exit(7), 20);
`);
    const rows: Record<string, unknown>[] = [];
    const stop = childMainStatus({ retryMs: 50, ledger: r => rows.push(r), bin: binFile });
    try {
      if (!(await until(() => lines(outFile).length >= 2))) {
        return simWorldFailure('childMainStatus did not restart crashed child', `lines=${lines(outFile).length}`);
      }
      await stop();
      if (rows[0]?.event !== 'train.main-status-child-ended' || rows[0]?.why !== 'code 7') {
        return simWorldFailure('missing expected ledger row after child crash', JSON.stringify(rows[0] ?? null));
      }
      const countAfterStop = lines(outFile).length;
      await Bun.sleep(200);
      if (lines(outFile).length !== countAfterStop) {
        return simWorldFailure('childMainStatus restarted after stop()', `before=${countAfterStop} after=${lines(outFile).length}`);
      }
    } finally {
      await stop();
    }

    return { ok: true };
  },
}];
