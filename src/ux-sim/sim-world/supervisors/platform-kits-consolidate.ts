// SIM-WORLD supervisors · SUP-PLATFORM-KITS-TICK-LOCK (0.4.2 P0 · PLATFORM-KITS-CONSOLIDATE):
// Verifies the 17-capability duplication map (`graphs/policies/platform-kits-map.yaml`) and exercises the extracted
// rank #1 `src/kit/tick-lock/index.ts` alongside its migrated `src/judge-butler/tick-lock.ts` delegation across
// seeds 1..5 and both engines (legacy + graph), including all 4 mandatory failure paths.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { acquireTickLock as butlerAcquireTickLock } from '../../../judge-butler/tick-lock.js';
import { acquireTickLock, loadPlatformKitsMap, TICK_LOCK_STALE_MS } from '../../../kit/tick-lock/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runPlatformKitsTickLock(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // 1. Validate 17-capability map & rank #1 extraction metadata.
  const map = loadPlatformKitsMap(REPO);
  if (map.capabilities.length !== 17 || map.capabilities[0]?.id !== 'tick-lock' || map.capabilities[0]?.status !== 'extracted-this-pr') {
    return fail('platform-kits-map-invalid', { count: map.capabilities.length, top: map.capabilities[0] });
  }
  for (const cap of map.capabilities) {
    if (!existsSync(join(REPO, cap.canonicalKit))) {
      return fail('canonical-kit-missing', { id: cap.id, path: cap.canonicalKit });
    }
  }

  const now = new Date(Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000);
  const home = join(ctx.universeRoot, `tick-lock-${ctx.engine}-s${ctx.seed}`);
  mkdirSync(home, { recursive: true });

  // 2. Concurrent contention: kit vs migrated butler wrapper share the exact same O_EXCL lock semantics.
  const pidA = 1000 + ctx.seed * 10 + 1;
  const pidB = 1000 + ctx.seed * 10 + 2;
  const [first, second] = await Promise.all([
    Promise.resolve().then(() => acquireTickLock(home, now, { pid: pidA, isAlive: () => true })),
    Promise.resolve().then(() => butlerAcquireTickLock(home, now, { pid: pidB, isAlive: () => true })),
  ]);
  if (first.held === second.held) {
    return fail('concurrent-lock-both-same-state', { first, second });
  }
  const winner = first.held ? second : first;
  const winnerPid = first.held ? pidB : pidA;

  // 3. Restart takeover after crash (dead PID) + stale release protection.
  const pidC = 1000 + ctx.seed * 10 + 3;
  const restarted = acquireTickLock(home, new Date(now.getTime() + 5_000), { pid: pidC, isAlive: (p) => p === pidC });
  if (restarted.held) {
    return fail('restart-takeover-failed', restarted);
  }
  if (!winner.held) winner.release();
  const afterStaleRelease = JSON.parse(readFileSync(join(home, 'tick.lock'), 'utf8')) as { pid?: number };
  if (afterStaleRelease.pid !== pidC) {
    return fail('stale-release-clobbered-active-lock', { expected: pidC, got: afterStaleRelease });
  }

  // 4. Stale age takeover + oversized corrupt payload recovery + empty home refusal.
  const pidD = 1000 + ctx.seed * 10 + 4;
  const aged = acquireTickLock(home, new Date(now.getTime() + TICK_LOCK_STALE_MS + 10_000), { pid: pidD, isAlive: () => true });
  if (aged.held) return fail('stale-age-takeover-failed', aged);
  if (!aged.held) aged.release();

  writeFileSync(join(home, 'tick.lock'), 'Z'.repeat(70_000), 'utf8');
  const recovered = acquireTickLock(home, now, { pid: pidD, isAlive: () => true });
  if (recovered.held) return fail('oversized-corrupt-recovery-failed', recovered);
  if (!recovered.held) recovered.release();

  let emptyRejected = false;
  try {
    acquireTickLock('   ', now);
  } catch {
    emptyRejected = true;
  }
  if (!emptyRejected) return fail('empty-home-not-rejected', {});

  ctx.recorder.event('platform-kits-consolidate', {
    seed: ctx.seed,
    engine: ctx.engine,
    capabilitiesMapped: map.capabilities.length,
    winnerPid,
    restartPid: pidC,
    emptyRejected,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-PLATFORM-KITS-TICK-LOCK',
    title: 'PLATFORM-KITS-CONSOLIDATE: 17-capability duplication map + rank #1 tick-lock extraction & caller parity + 4 fault paths',
    run: runPlatformKitsTickLock,
  },
];
