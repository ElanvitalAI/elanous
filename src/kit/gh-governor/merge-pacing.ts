import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { activeCooldown, liveGhGovernorDeps } from './index.js';

/** Used only while holding the train's cross-process merge lock. The governor owns
 * spacing and the account-wide cooldown; the train owns admission and its ledger. */
export interface MergePacing {
  spacingMs: number;
  now(): number;
  cooldownUntil(): number;
  wait(ms: number, signal?: AbortSignal): Promise<void>;
}
export function liveMergePacing(): MergePacing {
  const d = liveGhGovernorDeps();
  if (!d?.policy.landing) throw new Error('landing pacing policy unavailable');
  return { spacingMs: d.policy.landing.spacingSec * 1000, now: d.now,
    cooldownUntil: () => activeCooldown(d, 'graphql')?.until ?? 0,
    wait: async (ms, signal) => { await sleep(ms, undefined, { signal }); } };
}

/** Missing state is a first departure; corrupt state is a HOLD, never an unpaced merge. */
function nextSlot(file: string): number {
  try {
    const at: unknown = JSON.parse(readFileSync(file, 'utf8')).nextAt;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) throw new Error('invalid landing slot');
    return at;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}
export async function waitForMergeSlot(file: string, p: MergePacing, deadline: number, signal?: AbortSignal): Promise<void> {
  for (;;) {
    signal?.throwIfAborted();
    const now = p.now();
    const until = Math.max(nextSlot(file), p.cooldownUntil());
    if (now >= deadline || until >= deadline) throw new Error('landing pacing exceeds merge deadline; requeue');
    if (until <= now) return;
    await p.wait(until - now, signal); // one shared expiry, not one backoff per queued PR
  }
}
export function reserveMergeSlot(file: string, p: MergePacing): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ nextAt: p.now() + p.spacingMs }) + '\n');
  renameSync(tmp, file);
}
