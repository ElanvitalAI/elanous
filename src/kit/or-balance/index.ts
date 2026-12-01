// kit/or-balance — OR-BALANCE-ALERT (0.4.3 P1):
// Reads the OpenRouter balance alert declaration from graphs/policies/llm/uses.yaml (`alerts.openrouter_balance`),
// evaluates the guardian 연료관 UsageSnapshot, and reconciles the `hq-or-balance-low` incident
// (owner GUARDIAN · subscribers OP) via kit/incident + liaison-map fanout.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { UsageSnapshot } from '../../guardian-agent/fuel.js';
import { loadIncidentPolicy, raise, resolve, type IncidentFanout, type IncidentIo } from '../incident/index.js';
import { liaisonBusFanout } from '../incident/live.js';

export const OR_BALANCE_USES_PATH = join(import.meta.dir, '../../../graphs/policies/llm/uses.yaml');

export interface OrBalanceAlertPolicy {
  readonly incidentKey: string;
  readonly owner: string;
  readonly subscribers: readonly string[];
  readonly lowUsd: number;
  readonly resolveUsd: number;
  readonly severity: string;
}

export interface OrBalanceEvaluation {
  readonly state: 'low' | 'hysteresis' | 'ok' | 'unknown';
  readonly balanceUsd: number | null;
  readonly lowUsd: number;
  readonly resolveUsd: number;
}

export interface OrBalanceReconcileResult {
  readonly eval: OrBalanceEvaluation;
  readonly action: 'opened' | 'merged' | 'resolved' | 'noop';
  readonly incidentKey: string;
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** Read `alerts.openrouter_balance` from graphs/policies/llm/uses.yaml. Returns null if absent or malformed. */
export function readOrBalanceAlertPolicy(file: string = OR_BALANCE_USES_PATH): OrBalanceAlertPolicy | null {
  try {
    const doc = parseYaml(readFileSync(file, 'utf8'));
    if (!isRec(doc) || !isRec(doc.alerts) || !isRec(doc.alerts.openrouter_balance)) return null;
    const raw = doc.alerts.openrouter_balance;
    const incidentKey = nonEmpty(raw.incident_key) ? raw.incident_key.trim() : null;
    const owner = nonEmpty(raw.owner) ? raw.owner.trim().toUpperCase() : null;
    const lowUsd = typeof raw.low_usd === 'number' && Number.isFinite(raw.low_usd) && raw.low_usd > 0 ? raw.low_usd : null;
    const resolveUsd = typeof raw.resolve_usd === 'number' && Number.isFinite(raw.resolve_usd) && raw.resolve_usd >= (lowUsd ?? 0)
      ? raw.resolve_usd
      : lowUsd;
    const severity = nonEmpty(raw.severity) ? raw.severity.trim() : 'P1';
    const subscribers = Array.isArray(raw.subscribers)
      ? raw.subscribers.filter(nonEmpty).map(s => s.trim().toUpperCase())
      : [];
    if (!incidentKey || !owner || lowUsd === null || resolveUsd === null) return null;
    return { incidentKey, owner, subscribers, lowUsd, resolveUsd, severity };
  } catch {
    return null;
  }
}

/** Pure: evaluate the latest OpenRouter balance reading against policy thresholds (with hysteresis). */
export function evaluateOpenRouterBalance(snap: UsageSnapshot | null, policy: OrBalanceAlertPolicy): OrBalanceEvaluation {
  if (!snap) return { state: 'unknown', balanceUsd: null, lowUsd: policy.lowUsd, resolveUsd: policy.resolveUsd };
  const balances = snap.accounts
    .filter(a => a.provider === 'openrouter' && a.status === 'ok' && typeof a.leftUsd === 'number' && Number.isFinite(a.leftUsd))
    .map(a => a.leftUsd!);
  if (balances.length === 0) {
    return { state: 'unknown', balanceUsd: null, lowUsd: policy.lowUsd, resolveUsd: policy.resolveUsd };
  }
  const balanceUsd = Math.min(...balances);
  if (balanceUsd < policy.lowUsd) return { state: 'low', balanceUsd, lowUsd: policy.lowUsd, resolveUsd: policy.resolveUsd };
  if (balanceUsd >= policy.resolveUsd) return { state: 'ok', balanceUsd, lowUsd: policy.lowUsd, resolveUsd: policy.resolveUsd };
  return { state: 'hysteresis', balanceUsd, lowUsd: policy.lowUsd, resolveUsd: policy.resolveUsd };
}

/** Reconcile the `hq-or-balance-low` incident on the shared incident ledger (fail-soft on missing policy). */
export function reconcileOpenRouterBalanceIncident(input: {
  readonly stateRoot: string;
  readonly now: Date;
  readonly snap: UsageSnapshot | null;
  readonly policy?: OrBalanceAlertPolicy | null;
  readonly usesPath?: string;
  readonly post?: (key: string, to: string, body: string) => unknown;
  readonly fanout?: (e: IncidentFanout) => void;
}): OrBalanceReconcileResult | null {
  const alertPolicy = input.policy !== undefined ? input.policy : readOrBalanceAlertPolicy(input.usesPath);
  if (!alertPolicy) return null;
  const evaluation = evaluateOpenRouterBalance(input.snap, alertPolicy);
  if (evaluation.state === 'unknown' || evaluation.state === 'hysteresis') {
    return { eval: evaluation, action: 'noop', incidentKey: alertPolicy.incidentKey };
  }
  const { policy: incidentPolicy } = loadIncidentPolicy();
  if (!incidentPolicy) return { eval: evaluation, action: 'noop', incidentKey: alertPolicy.incidentKey };

  const io: IncidentIo = {
    stateRoot: input.stateRoot,
    policy: incidentPolicy,
    ...(input.post ? { notify: (n) => { if (n.kind === 'mail') input.post!(n.dedupeKey, n.to, n.body); } } : {}),
    fanout: input.fanout ?? ((e) => { liaisonBusFanout(input.stateRoot, e); }),
  };

  if (evaluation.state === 'low') {
    const res = raise(io, {
      key: alertPolicy.incidentKey,
      owner: alertPolicy.owner,
      severity: alertPolicy.severity,
      by: alertPolicy.owner,
      detail: `OpenRouter 잔액 $${evaluation.balanceUsd!.toFixed(2)} < 경보 기준 $${alertPolicy.lowUsd.toFixed(2)} (해소 기준 $${alertPolicy.resolveUsd.toFixed(2)}) — 충전 또는 폴백 점검 필요`,
      refs: ['provider:openrouter', `incident:${alertPolicy.incidentKey}`],
    }, input.now);
    const action = res.outcome === 'opened' ? 'opened' : res.outcome === 'merged' ? 'merged' : 'noop';
    return { eval: evaluation, action, incidentKey: alertPolicy.incidentKey };
  }

  const closed = resolve(io, alertPolicy.incidentKey, {
    by: alertPolicy.owner,
    why: `OpenRouter 잔액 $${evaluation.balanceUsd!.toFixed(2)} ≥ 해소 기준 $${alertPolicy.resolveUsd.toFixed(2)} 회복`,
  }, input.now);
  return { eval: evaluation, action: closed ? 'resolved' : 'noop', incidentKey: alertPolicy.incidentKey };
}
