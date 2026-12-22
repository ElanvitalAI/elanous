import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { withOpsValues } from '../kit/ops-values/live.js';

export interface TimeoutClock {
  now(): number;
  schedule(fn: () => void, ms: number): () => void;
}
export const timeoutClock: TimeoutClock = {
  now: () => performance.now(),
  schedule(fn, ms) { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
};
export interface SubagentTimeoutReason {
  readonly type: 'subagent-timeout';
  readonly clock: 'idle' | 'wall';
  readonly policyKey: string;
  readonly elapsedMs: number;
  readonly workspace: string;
  readonly resumable: true;
}
const file = 'subagent-timeout.yaml';
export function subagentTimeoutBudget(verb?: string, size?: string) {
  const doc = withOpsValues(file, parse(readFileSync(new URL('../../graphs/policies/subagent-timeout.yaml', import.meta.url), 'utf8'))) as {
    bounds: { min_ms: number; max_ms: number }; default_verb: string; default_size: string;
    profiles: Record<string, Record<string, { idle_ms: number; wall_ms: number }>>;
  };
  verb ??= doc.default_verb;
  size ??= doc.default_size;
  const row = doc.profiles[verb]?.[size];
  if (!row) throw new Error(`Unknown subagent timeout profile: ${verb}/${size}`);
  const clamp = (n: number) => {
    if (!Number.isFinite(n)) throw new Error('Invalid subagent timeout value');
    return Math.max(doc.bounds.min_ms, Math.min(doc.bounds.max_ms, Math.floor(n)));
  };
  return { idleMs: clamp(row.idle_ms), wallMs: clamp(row.wall_ms), key: `${file}#profiles.${verb}.${size}` };
}

/** One wall deadline; only observed activity moves the idle deadline. No polling or automatic heartbeat. */
export function watchSubagentTimeout(budget: ReturnType<typeof subagentTimeoutBudget>, workspace: string,
  abort: (reason: SubagentTimeoutReason) => void, clock: TimeoutClock = timeoutClock) {
  const started = clock.now();
  let last = started;
  let closed = false;
  let cancel = () => {};
  const check = () => {
    if (closed) return;
    cancel();
    const now = clock.now();
    const wall = now - started >= budget.wallMs;
    if (wall || now - last >= budget.idleMs) {
      closed = true;
      abort({ type: 'subagent-timeout', clock: wall ? 'wall' : 'idle',
        policyKey: `${budget.key}.${wall ? 'wall' : 'idle'}_ms`, elapsedMs: now - (wall ? started : last), workspace, resumable: true });
    } else cancel = clock.schedule(check, Math.min(budget.wallMs - (now - started), budget.idleMs - (now - last)));
  };
  check();
  return {
    progress() { check(); if (!closed) { last = clock.now(); check(); } },
    dispose() { closed = true; cancel(); },
  };
}
