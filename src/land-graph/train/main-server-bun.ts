import type { ShardResult } from './body.js';
import type { RatchetRun } from './ratchet-baseline.js';

/** A red is evidence about main only if its actual host still has the pinned Bun.
 * Unknown or stale runtime is unmeasured, never a green or red. A server that says it has another Bun is not asked: its minutes would prove nothing. */
export async function mainWithServerBun(
  hosts: readonly string[],
  check: (host: string) => Promise<{ result: ShardResult; run?: RatchetRun }>,
  version: (host: string) => Promise<string | null>,
  wanted: string,
): Promise<RatchetRun | undefined> {
  const bunOf = async (host: string) => { try { return await version(host); } catch { return null; } }; // null: no answer
  for (const host of [...new Set(hosts)]) {
    const before = await bunOf(host);
    if (before !== null && before !== wanted) continue;
    const { result, run } = await check(host);
    if (result.verdict === 'green') return run;
    if (result.verdict !== 'red') continue;
    // A dispatcher may fall back internally; never guess which machine failed.
    if (result.measuredHost !== host) continue;
    if (await bunOf(host) === wanted) return run;
  }
  return undefined;
}
