// WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO: the open-PR facts note of one `eln work next` pull and its --json line. Lives in the
// work-pull kit (not the supervisor path) so the CLI and the stale-snapshot scenes share one function.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { WorkNextContext } from './board-walk-live.js';
import { prFactsLine } from './stale-pr-facts.js';

/** The open-PR facts note of one pull (null = fresh) · appends the ledger row when degraded or unreadable. Never throws. */
export function workPullPrFactsNote(ctx: Pick<WorkNextContext, 'prFacts' | 'prFactsError' | 'waitFacts'>, seat: string, code: number, stateRoot: string = effectiveInstanceRoot()): string | null {
  try {
    const state = ctx.prFacts?.() ?? null;
    if (state?.mode === 'fresh') return null;
    if (!state && (code !== 3 || ctx.waitFacts() !== null)) return null; // not an empty answer, or PR facts never read
    const why = ctx.prFactsError?.() ?? null;
    const note = state ? prFactsLine(state) : 'open-PR facts unreadable · every cell awaiting-verdict (snapshot too old, incomplete, or read failed)' + (why ? `: ${why}` : '');
    const row = { at: new Date().toISOString(), seat, code, mode: state?.mode ?? 'unreadable', ageSec: state?.ageSec ?? null, reason: state?.reason ?? why,
      signal: 'open-pr-snapshot-producer-check', to: ['GATE-DESK', 'GUARDIAN'] };
    try { mkdirSync(join(stateRoot, 'gh-governor'), { recursive: true }); appendFileSync(join(stateRoot, 'gh-governor', 'work-pull-pr-facts.jsonl'), `${JSON.stringify(row)}\n`); } catch { /* the note still prints */ }
    return note;
  } catch { return null; }
}

/** `eln work next --json` — the result ⊕ (when degraded / unreadable) `prFacts: { note, mode, ageSec, reason }`. */
export function workNextJsonLine(result: object, note: string | null, ctx: Pick<WorkNextContext, 'prFacts'>): string {
  return JSON.stringify(note ? { ...result, prFacts: { note, ...(ctx.prFacts?.() ?? { mode: 'unreadable' }) } } : result);
}
