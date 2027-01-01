// RELAY-POOL-SEATS (12-22: the relay said 6, then 16 agy seats while the process pool under it held 3; every new conversation waited
// unseen until its host cut it after 45 or 360 s). One number: hq_relay.backends.<id>.max_sessions, less what this host's memory
// holds — the same number is what the relay admits, what it reports and how many processes the pool may start.
import type { RelayPolicy } from './policy.js';

/** One backend's process pool: how many processes run now · what one may use (MB). */
export interface SeatPool { readonly workers: number; readonly memoryCapMb: number }

/** The policy with each pooled backend's seats cut to what fits in memory (never under one: a full host answers slowly, not never). */
export function fitSeats(policy: RelayPolicy, pools: Readonly<Record<string, SeatPool>>, availableMb: number): RelayPolicy {
  let left = availableMb;
  const backends = { ...policy.backends };
  for (const id of [...new Set([...policy.order, ...Object.keys(backends)])]) {
    const b = backends[id]; const pool = pools[id];
    if (!b || !pool || b.maxSessions <= 0) continue;
    const seats = Math.min(b.maxSessions, Math.max(1, pool.workers + Math.max(0, Math.floor(left / pool.memoryCapMb))));
    left -= Math.max(0, seats - pool.workers) * pool.memoryCapMb;
    backends[id] = { ...b, maxSessions: seats };
  }
  return { ...policy, backends };
}

/** Fit the live policy and give each pool exactly the seats the relay will admit. */
export function seatPools(policy: RelayPolicy): RelayPolicy {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ACP_LLM_BACKENDS } = require('../acp-llm/backends.js') as typeof import('../acp-llm/backends.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { acpLlmPoolFor } = require('../acp-llm/pool-registry.js') as typeof import('../acp-llm/pool-registry.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { hostMemory } = require('../../kit/tsc-radius/live.js') as typeof import('../../kit/tsc-radius/live.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { oneoffStoreName } = require('../acp-llm/pool.js') as typeof import('../acp-llm/pool.js');
  const pools = Object.fromEntries((Object.keys(ACP_LLM_BACKENDS) as (keyof typeof ACP_LLM_BACKENDS)[]).filter(id => policy.backends[id]).map(id => [id, acpLlmPoolFor(id)]));
  const fitted = fitSeats(policy, Object.fromEntries(Object.entries(pools).map(([id, p]) => [id, { workers: p.stats().workers, memoryCapMb: p.policy.memoryCapMb }])),
    hostMemory().availableGb * 1024);
  // S: every process of the relay loaded the list of all 78,000 conversations of the usual store and wrote it again at each change.
  // C (12-29): 900 to 1,300 MB a process and 38 MB written a second. A: the relay's questions go to a store named by the day it started.
  const store = oneoffStoreName();
  for (const [id, p] of Object.entries(pools)) {
    if (store) p.keepStore(store);
    p.resize(fitted.backends[id]!.maxSessions);
    p.policy.startProbeMs = policy.brainStartSec * 1000;
  }
  return fitted;
}
