// LOOP-AGENT-TICK-LOCK-STALE-1 — Real-entrypoint RED baseline probe for stalled brain calls inside runLockedTick.
// Exercises real `runLockedTick` (`src/kit/tick-lock/locked-tick.ts`) without production edits.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLockedTick, type TickHolder } from '../../../kit/tick-lock/locked-tick.js';
import type { SimWorldScenario } from '../types.js';

export interface TickLockStaleBaselineVerdict {
  readonly cell: 'LOOP-AGENT-TICK-LOCK-STALE-1';
  readonly seed: number;
  readonly degradedLastTickWrittenOnStall: boolean;
  readonly nextTickRanAfterStall: boolean;
  readonly secondSkipped: boolean;
  readonly secondStaleFlag: boolean;
  readonly secondAgeSec: number | null;
  readonly staleAlertCount: number;
  readonly c1Verdict: 'red' | 'green';
  readonly e1YoungSkipNotStale: boolean;
  readonly e1NormalAfterReleaseRan: boolean;
  readonly e1Verdict: 'green' | 'red';
}

const staleBoundSec = 1200; // 출처: graphs/policies/platform-kits-map.yaml · trigger-registry run_timeout 기준

export async function probeTickLockStaleBaseline(
  home: string,
  seed: number,
): Promise<TickLockStaleBaselineVerdict> {
  mkdirSync(home, { recursive: true });
  const t0 = Date.parse('2026-12-09T07:49:00.000Z') + seed * 60_000;
  let clockMs = t0;
  const now = () => new Date(clockMs);

  let releaseStalled!: () => void;
  const firstTick = runLockedTick(
    home,
    () =>
      new Promise<{ at: string; acted: string[]; status?: string }>((resolve) => {
        releaseStalled = () =>
          resolve({ at: new Date(clockMs).toISOString(), acted: [], status: 'released-after-stall' });
      }),
    now,
    { staleSec: staleBoundSec },
  );

  // Young active tick (10 min < 20 min bound): E1 control skips without stale flag or alert.
  clockMs = t0 + 10 * 60_000;
  const youngAlerts: TickHolder[] = [];
  const youngSecond = await runLockedTick(
    home,
    async () => ({ at: new Date(clockMs).toISOString(), acted: ['young-followup'] }),
    now,
    { staleSec: staleBoundSec, onStale: (holder) => youngAlerts.push(holder) },
  );
  const e1YoungSkipNotStale =
    'skipped' in youngSecond &&
    youngSecond.skipped === 'tick-running' &&
    youngSecond.stale === undefined &&
    youngAlerts.length === 0;

  // Stalled brain call past STALE_BOUND_SEC (21 min > 20 min bound): check last-tick.json & next tick.
  clockMs = t0 + 21 * 60_000;
  const lastTickPath = join(home, 'last-tick.json');
  let degradedLastTickWrittenOnStall = false;
  if (existsSync(lastTickPath)) {
    try {
      const parsed = JSON.parse(readFileSync(lastTickPath, 'utf8')) as { degraded?: unknown; status?: unknown };
      degradedLastTickWrittenOnStall = parsed.degraded === true || parsed.status === 'degraded';
    } catch {
      degradedLastTickWrittenOnStall = false;
    }
  }

  const staleAlerts: TickHolder[] = [];
  let nextTickExecuted = false;
  const afterStallSecond = await runLockedTick(
    home,
    async () => {
      nextTickExecuted = true;
      return { at: new Date(clockMs).toISOString(), acted: ['normal-recovery'] };
    },
    now,
    { staleSec: staleBoundSec, onStale: (holder) => staleAlerts.push(holder) },
  );

  releaseStalled();
  await firstTick;

  // E1 control: once released, subsequent healthy tick runs cleanly.
  clockMs = t0 + 22 * 60_000;
  let healthyExecuted = false;
  const healthyFollowUp = await runLockedTick(
    home,
    async () => {
      healthyExecuted = true;
      return { at: new Date(clockMs).toISOString(), acted: ['healthy'] };
    },
    now,
    { staleSec: staleBoundSec },
  );
  const e1NormalAfterReleaseRan =
    healthyExecuted &&
    !('skipped' in healthyFollowUp) &&
    existsSync(lastTickPath);

  const secondSkipped = 'skipped' in afterStallSecond && afterStallSecond.skipped === 'tick-running';
  const secondStaleFlag = 'skipped' in afterStallSecond && afterStallSecond.stale === true;
  const secondAgeSec =
    'skipped' in afterStallSecond && afterStallSecond.holder ? afterStallSecond.holder.ageSec : null;

  const c1Satisfied = degradedLastTickWrittenOnStall && nextTickExecuted && !secondSkipped;
  const e1Verdict: 'green' | 'red' = e1YoungSkipNotStale && e1NormalAfterReleaseRan ? 'green' : 'red';

  return {
    cell: 'LOOP-AGENT-TICK-LOCK-STALE-1',
    seed,
    degradedLastTickWrittenOnStall,
    nextTickRanAfterStall: nextTickExecuted,
    secondSkipped,
    secondStaleFlag,
    secondAgeSec,
    staleAlertCount: staleAlerts.length,
    c1Verdict: c1Satisfied ? 'green' : 'red',
    e1YoungSkipNotStale,
    e1NormalAfterReleaseRan,
    e1Verdict,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-AGENT-TICK-LOCK-STALE-BASELINE',
    title: 'Real-entrypoint baseline for stalled brain tick holding runLockedTick lock',
    async run(ctx) {
      const home = join(ctx.universeRoot, `tick-lock-stale-s${ctx.seed}`);
      const verdict = await probeTickLockStaleBaseline(home, ctx.seed);
      ctx.recorder.event('loop-agent-tick-lock-stale.baseline', { ...verdict });
      if (verdict.c1Verdict === 'green' && verdict.e1Verdict === 'green') return { ok: true };
      return {
        ok: false,
        reason: 'baseline-red',
        diff: `origin/main baseline red: degradedLastTick=${verdict.degradedLastTickWrittenOnStall} nextTickRan=${verdict.nextTickRanAfterStall} secondSkipped=${verdict.secondSkipped} ageSec=${verdict.secondAgeSec}`,
      };
    },
  },
];
