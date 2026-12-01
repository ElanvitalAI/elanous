// BUTLER-TICK-CADENCE — thin delegation to canonical `src/kit/tick-lock/index.ts` (PLATFORM-KITS-CONSOLIDATE).
export {
  acquireTickLock,
  TICK_LOCK_STALE_MS,
  type LockHeld,
  type LockTaken,
} from '../kit/tick-lock/index.js';
