import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import type { JournalRow } from '../loop-agent/journal.js';
import { LOOP_STALL_MS } from './loop-watchdog.js';
import type { NextTuiCompactDeps } from './slash/compact.js';

// Use unsampled key-to-paint measurements. The telemetry stream intentionally overrepresents slow keys.
// The 1 s threshold catches the 12-05 multi-second incident without treating ordinary paint jitter as a repair signal.
const policy = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/tui-input-lag-repair.yaml'), 'utf8')) as {
  window_keys: number;
  window_ms: number;
  p90_limit_ms: number;
  retry_ms: number;
};

export type LagTrigger = { p90: number; stallMs?: number } | { p90?: undefined; stallMs: number };

export function createInputLagRepair(now = () => performance.now()) {
  let session: string | null = null;
  let keys: Array<{ at: number; ms: number }> = [];
  let stall: { at: number; ms: number } | undefined;
  let retryAt = -Infinity;

  function readTime(id: string) {
    try { return now(); } catch (error) {
      debug.log('tui.input-lag', 'measurement-read-error', { sessionId: id, error: String(error) }, { level: 'warn' });
      return null;
    }
  }

  function observe(id: string, ms: number, isStall: boolean) {
    if (!Number.isFinite(ms)) return;
    if (id !== session) { session = id; keys = []; stall = undefined; }
    const at = readTime(id);
    if (at === null || at < retryAt) return;
    if (isStall) {
      if (ms > LOOP_STALL_MS) stall = { at, ms };
      return;
    }
    keys.push({ at, ms });
    if (keys.length > policy.window_keys) keys.shift();
  }

  return {
    note: (id: string, ms: number) => observe(id, ms, false),
    noteStall: (id: string, ms: number) => observe(id, ms, true),
    claim(id: string): LagTrigger | null {
      if (id !== session) return null;
      const at = readTime(id);
      if (at === null || at < retryAt) return null;
      const stallMs = stall && at - stall.at <= policy.window_ms ? stall.ms : undefined;
      let trigger: LagTrigger | null = stallMs === undefined ? null : { stallMs };
      if (keys.length === policy.window_keys && at - keys[0]!.at <= policy.window_ms) {
        const p90 = keys.map(k => k.ms).sort((a, b) => a - b)[Math.ceil(policy.window_keys * 0.9) - 1]!;
        if (p90 > policy.p90_limit_ms) trigger = { ...trigger, p90 };
      }
      if (!trigger) return null;
      retryAt = at + policy.retry_ms;
      keys = [];
      stall = undefined;
      return trigger;
    },
  };
}

export async function repairInputLag(input: LagTrigger & {
  stateRoot: string;
  sessionId: string;
  modelId?: string | null;
}, deps: NextTuiCompactDeps & { mailPath?: string } = {}) {
  const { stateRoot, sessionId, p90, stallMs, modelId } = input;
  const { compactNextTuiSession } = await import('./slash/compact.js');
  const outcome = await compactNextTuiSession(sessionId, { force: true, modelId, stallRepair: stallMs !== undefined }, deps);
  const at = new Date().toISOString();
  const why = [
    p90 !== undefined && `Key-to-paint p90 ${p90.toFixed(1)} ms exceeded ${policy.p90_limit_ms} ms`,
    stallMs !== undefined && `Loop stall ${stallMs.toFixed(1)} ms exceeded ${LOOP_STALL_MS} ms`,
  ].filter(Boolean).join(' and ');
  const what = outcome.fired
    ? `Compacted ${outcome.before}→${outcome.after} messages`
    : `Session compaction did not complete (${outcome.reason})`;
  const row: JournalRow = {
    v: 1, at, agent: 'guardian', action: 'compact-input-lag', target: sessionId, by: 'next-tui',
    source: 'case', status: outcome.fired ? 'acted' : 'failed', what, why,
    before: String(outcome.before), after: String(outcome.after),
    evidence: [...(p90 === undefined ? [] : ['tui.input-lag']), ...(stallMs === undefined ? [] : ['tui.loop-stall'])], undo: null,
  };
  let receiptWritten = false;
  try {
    const { appendJournal } = await import('../loop-agent/journal.js');
    receiptWritten = appendJournal(join(stateRoot, 'loop-agents', 'guardian'), [row]) === 1;
  } catch (error) {
    debug.log('tui.input-lag', 'repair-journal-error', { sessionId, error: String(error) }, { level: 'warn' });
  }
  debug.log('tui.input-lag', 'repair', { ...row, p90, stallMs, receiptWritten });
  if (!outcome.fired) {
    try {
      postFailure(`tui-input-lag:${sessionId}:${at}`, `${why}. ${what}. Inspect session ${sessionId}.`, deps.mailPath);
    } catch (error) {
      debug.log('tui.input-lag', 'repair-alert-error', { sessionId, error: String(error) }, { level: 'warn' });
    }
  }
  return { ...outcome, receiptWritten };
}

function postFailure(key: string, body: string, mailPath?: string): void {
  const { liveEscalationTarget } = require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
  const { appendOnce } = require('../msg/append-once.js') as typeof import('../msg/append-once.js');
  const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
  const store = openMsgStore(mailPath);
  try {
    appendOnce(store, key, () => ({
      from: 'GUARDIAN', to: liveEscalationTarget('GUARDIAN', 'GUARDIAN'), body: `🚨 ${body}`, kind: 'alert', intent: 'decision', refs: [key],
    }));
  } finally {
    store.close();
  }
}
