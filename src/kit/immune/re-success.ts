import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { agentHome } from '../../loop-agent/memory.js';
import { pregateLaneDir, scanPregateLaneSummaries } from '../receipt/index.js';

export interface ReSuccessKpi {
  readonly re_success_ratio: number | null;
  readonly recovered: number;
  readonly settled: number;
  readonly target: number | null;
  readonly state: 'met' | 'breached' | 'unmeasured';
  readonly line: string;
}

const unmeasured = (target: number | null = null, reason = 'policy or evidence unavailable'): ReSuccessKpi => ({
  re_success_ratio: null,
  recovered: 0,
  settled: 0,
  target,
  state: 'unmeasured',
  line: `re_success_ratio · unmeasured (${reason})`,
});

function readOpenRedMarks(stateRoot: string, now: number): Map<number, number> | null {
  const path = join(agentHome(stateRoot, 'run-doctor'), 'state.json');
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Map() : null;
  }
  try {
    const state: unknown = JSON.parse(raw);
    if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
    const marks = (state as { marks?: unknown }).marks;
    if (marks !== undefined && (!marks || typeof marks !== 'object' || Array.isArray(marks))) return null;
    const mark = (marks as Record<string, unknown> | undefined)?.['doctor:open-red'];
    if (mark === undefined) return new Map();
    if (typeof mark !== 'string') return null;
    const entries = JSON.parse(mark) as unknown;
    if (!Array.isArray(entries)) return null;
    const first = new Map<number, number>();
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length < 2) return null;
      const [pr, at] = entry;
      if (!Number.isSafeInteger(pr) || pr <= 0 || typeof at !== 'number' || !Number.isFinite(at)) return null;
      if (at <= now) first.set(pr, Math.min(first.get(pr) ?? at, at));
    }
    return first;
  } catch { return null; }
}

/** Measure settled RED PR recovery ratio from run-doctor policy, open-red marks, and pregate receipts. */
export function reSuccessRatioKpi(
  stateRoot: string,
  seatState: string,
  now: number,
  policyUrl: URL = new URL('../../../graphs/loop-agents/run-doctor/policies.yaml', import.meta.url),
): ReSuccessKpi {
  if (!Number.isFinite(now)) return unmeasured();
  try {
    const policy = parse(readFileSync(policyUrl, 'utf8')) as {
      re_success_ratio_min?: unknown;
      window_h?: unknown;
      settle_min?: unknown;
    } | null;
    const rawTarget = policy?.re_success_ratio_min;
    const rawWindow = policy?.window_h;
    const rawSettle = policy?.settle_min;
    if (typeof rawTarget !== 'number' || !Number.isFinite(rawTarget) || rawTarget < 0 || rawTarget > 1 ||
        typeof rawWindow !== 'number' || !Number.isFinite(rawWindow) || rawWindow <= 0 ||
        typeof rawSettle !== 'number' || !Number.isFinite(rawSettle) || rawSettle < 0) {
      return unmeasured();
    }
    const target = Math.min(Math.max(rawTarget, 0), 1);
    const windowH = Math.min(rawWindow, 7 * 24);
    const settleMin = Math.min(rawSettle, windowH * 60);
    const windowMs = windowH * 3_600_000; // not-policy: unit conversion
    const settleMs = settleMin * 60_000; // not-policy: unit conversion

    const first = readOpenRedMarks(stateRoot, now);
    if (!first) return unmeasured(target, 'run-doctor state unreadable or damaged');
    const reds = scanPregateLaneSummaries(pregateLaneDir('PREGATE-RED', seatState), now - windowMs, { strict: true });
    const greens = scanPregateLaneSummaries(pregateLaneDir('PREGATE-GREEN', seatState), now - 2 * windowMs, { strict: true });
    if (!reds || !greens) return unmeasured(target, 'seat-state pregate lanes missing, unreadable or damaged');

    for (const g of reds) {
      if (g.pr === null || !Number.isSafeInteger(g.pr) || g.pr <= 0 || !Number.isFinite(g.at) || g.at > now) continue;
      first.set(g.pr, Math.min(first.get(g.pr) ?? g.at, g.at));
    }
    const newestGreen = new Map<number, number>();
    for (const g of greens) {
      if (g.pr === null || !Number.isSafeInteger(g.pr) || g.pr <= 0 || !Number.isFinite(g.at) || g.at > now) continue;
      newestGreen.set(g.pr, Math.max(newestGreen.get(g.pr) ?? -Infinity, g.at));
    }

    const settled = [...first].filter(([, at]) => now - at >= settleMs);
    if (!settled.length) return unmeasured(target, 'no settled RED PRs');
    const recovered = settled.filter(([pr, at]) => (newestGreen.get(pr) ?? -Infinity) > at).length;
    const ratio = recovered / settled.length;
    const state = ratio >= target ? 'met' : 'breached';
    return {
      re_success_ratio: ratio,
      recovered,
      settled: settled.length,
      target,
      state,
      line: `re_success_ratio · ${ratio.toFixed(3)} · ${recovered}/${settled.length} settled RED PRs recovered (open RED marks of any age plus RED receipts in last ${windowH}h; GREEN receipts in last ${2 * windowH}h; settled >= ${settleMin}min) (target >= ${target} · ${state})`,
    };
  } catch { return unmeasured(); }
}
