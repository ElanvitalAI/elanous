import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { failures, isHealFailure } from '../failure-inbox/index.js';
import { policiesDir, withOpsValuesText } from '../ops-values/reader.js';

export interface SelfHealRateKpi {
  readonly rate: number | null;
  readonly pct: number | null;
  readonly closed: number;
  readonly selfHealed: number;
  readonly unattributed: number;
  readonly windowStart: string;
  readonly line: string;
}

/** How the proof of a failure begins that ended because its server left the world ledger (HEAL writes it). Such an end is neither a
 *  repair nor a failed one: it is in neither side of the rate. */
export const SERVER_GONE = 'server gone:';

/** Pure KPI calculation over closed infrastructure incidents in `[now - windowMs, now]`. */
export function computeSelfHealRate(root: string, now: number, windowMs: number): SelfHealRateKpi {
  const completed = failures(root).filter(r => isHealFailure(r) && r.submitted <= now &&
    r.closed !== undefined && r.closed >= now - windowMs && r.closed <= now && !r.proof?.startsWith(SERVER_GONE));
  const autonomous = completed.filter(r => r.closureSource === 'automatic' && r.proof?.startsWith('host ready '));
  const rate = completed.length ? autonomous.length / completed.length : null;
  const pct = rate === null ? null : Math.round(rate * 1000) / 10;
  return {
    rate,
    pct,
    closed: completed.length,
    selfHealed: autonomous.length,
    unattributed: completed.filter(r => !r.closureSource).length,
    windowStart: new Date(now - windowMs).toISOString(),
    line: `Self-healing rate: ${pct === null ? 'UNMEASURED' : `${pct}% (${autonomous.length}/${completed.length})`}`,
  };
}

/** Read heal-loop.yaml window and compute the autonomous closure KPI for `root`. */
export function selfHealRateKpi(root: string, now: number): SelfHealRateKpi {
  try {
    const p = parse(withOpsValuesText('heal-loop.yaml', readFileSync(join(policiesDir(), 'heal-loop.yaml'), 'utf8')));
    if (!Number.isFinite(p?.kpi_window_min)) throw Error('kpi_window_min must be a finite number');
    const windowMs = Math.max(1, Math.min(10080, p.kpi_window_min)) * 60000;
    return computeSelfHealRate(root, now, windowMs);
  } catch {
    return {
      rate: null,
      pct: null,
      closed: 0,
      selfHealed: 0,
      unattributed: 0,
      windowStart: new Date(now).toISOString(),
      line: 'Self-healing rate: UNMEASURED',
    };
  }
}
