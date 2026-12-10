import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadPolicy, readPerception, type ReceptorPolicy, type SignalRow } from './index.js';

const INVEST_ROUTE = 'invest' as const;
const MS_PER_MIN = 60_000;
const DEFAULT_POLICY_PATH = join(dirname(new URL(import.meta.url).pathname), '../../../graphs/policies/signal-receptors.yaml');

export interface ReadInvestPerceptionInput {
  readonly stateRoot: string;
  readonly policy?: ReceptorPolicy;
  readonly policyPath?: string;
  readonly now?: Date;
  readonly sinceMin?: number;
}

export interface InvestSignal extends SignalRow {
  readonly stale: false;
  readonly ageMin: number;
}

export interface StaleInvestSignal extends SignalRow {
  readonly stale: true;
  readonly ageMin: number;
}

export interface InvestFreshness {
  readonly receptor: string;
  readonly lastOkAt: string | null;
  readonly ageMin: number | null;
  readonly stale: boolean;
}

export interface InvestPerceptionResult {
  readonly ok: boolean;
  readonly status: 'ok' | 'missing-ledger' | 'invalid-input';
  readonly route: 'invest';
  readonly signals: readonly InvestSignal[];
  readonly staleSignals: readonly StaleInvestSignal[];
  readonly freshness: readonly InvestFreshness[];
  readonly reason: string;
  readonly nextAction: string;
  readonly policy: {
    readonly ledger: string;
    readonly windowMin: number;
    readonly defaultFreshnessSloMin: number;
  };
  readonly tradeCalls: 0;
}

const singleLine = (msg: string): string => msg.replace(/\s+/gu, ' ').trim();

function invalidResult(reason: string): InvestPerceptionResult {
  return {
    ok: false,
    status: 'invalid-input',
    route: INVEST_ROUTE,
    signals: [],
    staleSignals: [],
    freshness: [],
    reason: singleLine(reason),
    nextAction: 'Provide valid stateRoot, Date, and signal-receptors/1 policy.',
    policy: { ledger: '', windowMin: 0, defaultFreshnessSloMin: 0 },
    tradeCalls: 0,
  };
}

function isValidPolicy(value: unknown): value is ReceptorPolicy {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<ReceptorPolicy>;
  return (
    p.schema === 'signal-receptors/1'
    && typeof p.ledger === 'string'
    && p.ledger.trim().length > 0
    && Array.isArray(p.receptors)
    && p.receptors.every(r => !!r && typeof r === 'object' && typeof r.id === 'string' && Array.isArray(r.routes))
    && !!p.defaults
    && typeof p.defaults.freshness_slo_min === 'number'
    && Number.isFinite(p.defaults.freshness_slo_min)
    && p.defaults.freshness_slo_min > 0
    && (p.defaults.invest_perception_window_min === undefined
      || (typeof p.defaults.invest_perception_window_min === 'number'
        && Number.isFinite(p.defaults.invest_perception_window_min)
        && p.defaults.invest_perception_window_min > 0))
  );
}

/**
 * Read external signals routed to `invest` via `readPerception`, separating fresh signals
 * from stale ones, reporting missing-ledger or malformed-input reasons without throwing,
 * and never invoking any trade execution path.
 */
export function readInvestPerception(input: ReadInvestPerceptionInput): InvestPerceptionResult {
  if (!input || typeof input !== 'object') return invalidResult('invalid input: expected object');
  const raw = input as Partial<ReadInvestPerceptionInput>;
  if (typeof raw.stateRoot !== 'string' || raw.stateRoot.trim().length === 0) {
    return invalidResult('invalid input: stateRoot must be a non-empty string');
  }
  const now = raw.now === undefined ? new Date() : raw.now;
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    return invalidResult('invalid input: now must be a valid Date');
  }
  if (raw.sinceMin !== undefined && (typeof raw.sinceMin !== 'number' || !Number.isFinite(raw.sinceMin) || raw.sinceMin <= 0)) {
    return invalidResult('invalid input: sinceMin must be a positive finite number');
  }

  let policy: ReceptorPolicy;
  if (raw.policy !== undefined) {
    if (!isValidPolicy(raw.policy)) return invalidResult('invalid input: malformed signal-receptors policy');
    policy = raw.policy;
  } else {
    if (raw.policyPath !== undefined && (typeof raw.policyPath !== 'string' || raw.policyPath.trim().length === 0)) {
      return invalidResult('invalid input: policyPath must be a non-empty string');
    }
    try {
      policy = loadPolicy(raw.policyPath ?? DEFAULT_POLICY_PATH);
    } catch (error) {
      return invalidResult(`policy load failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const windowMin = raw.sinceMin ?? policy.defaults.invest_perception_window_min ?? policy.defaults.freshness_slo_min;
  const policySummary = {
    ledger: policy.ledger,
    windowMin,
    defaultFreshnessSloMin: policy.defaults.freshness_slo_min,
  };
  const ledgerPath = join(raw.stateRoot, policy.ledger);
  if (!existsSync(ledgerPath)) {
    const base = readPerception({ stateRoot: raw.stateRoot, policy, route: INVEST_ROUTE, now, sinceMin: windowMin });
    return {
      ok: false,
      status: 'missing-ledger',
      route: INVEST_ROUTE,
      signals: [],
      staleSignals: [],
      freshness: base.freshness,
      reason: singleLine(`signal ledger missing at ${ledgerPath}`),
      nextAction: 'Run signal-receptors tick for invest receptors before reading perception.',
      policy: policySummary,
      tradeCalls: 0,
    };
  }

  const base = readPerception({ stateRoot: raw.stateRoot, policy, route: INVEST_ROUTE, now, sinceMin: windowMin });
  const allWindowMin = Math.max(windowMin, Math.floor(now.getTime() / MS_PER_MIN));
  const full = readPerception({ stateRoot: raw.stateRoot, policy, route: INVEST_ROUTE, now, sinceMin: allWindowMin });
  const freshKeys = new Set(base.signals.map(s => s.key));

  const signals: InvestSignal[] = base.signals.map(s => ({
    ...s,
    stale: false,
    ageMin: Math.max(0, Math.round((now.getTime() - Date.parse(s.at)) / MS_PER_MIN)),
  }));
  const staleSignals: StaleInvestSignal[] = full.signals
    .filter(s => !freshKeys.has(s.key))
    .map(s => {
      const parsedAt = Date.parse(s.at);
      return {
        ...s,
        stale: true,
        ageMin: Number.isFinite(parsedAt) ? Math.max(0, Math.round((now.getTime() - parsedAt) / MS_PER_MIN)) : windowMin,
      };
    });

  const hasStale = staleSignals.length > 0 || base.freshness.some(f => f.stale);
  return {
    ok: true,
    status: 'ok',
    route: INVEST_ROUTE,
    signals,
    staleSignals,
    freshness: base.freshness,
    reason: `read ${signals.length} fresh invest signals (${staleSignals.length} stale)`,
    nextAction: hasStale
      ? 'Refresh invest signal receptors via tick; human approval required for any action.'
      : 'Signals ready for human-approved invest review (no trade action).',
    policy: policySummary,
    tradeCalls: 0,
  };
}
