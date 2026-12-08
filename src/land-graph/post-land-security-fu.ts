import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { SECURITY_REVIEW_POLICY_FILE } from './security-review-policy.js';

const DEFAULT_WEIGHTS = { auth: 1, secret: 1, 'remote-exec': 0.8, destroy: 0.8, unknown: 0.5 };
export const DEFAULT_SECURITY_FU_POLICY = {
  threshold: 0.6,
  weights: DEFAULT_WEIGHTS,
  ledger: 'land-graph/security-fu.jsonl',
};

export interface SecurityFuRow {
  at: string;
  pr: number;
  head: string;
  score: number;
  findingsRef: string;
  owner: string;
  cc: 'OP';
  state: 'open';
}

const unit = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

/** Read the FU settings alongside the existing post-land policy reader. */
export function loadSecurityFuPolicy(path = SECURITY_REVIEW_POLICY_FILE) {
  let raw: { score_threshold?: unknown; score_weights?: Record<string, unknown>; fu_ledger?: unknown } = {};
  try { raw = parse(readFileSync(path, 'utf8'))?.post_land_review ?? {}; } catch { /* use defaults */ }
  const weights = { ...DEFAULT_WEIGHTS };
  for (const cls of Object.keys(weights) as Array<keyof typeof weights>) {
    const value = raw.score_weights?.[cls];
    if (unit(value)) weights[cls] = value;
  }
  return {
    threshold: unit(raw.score_threshold) ? raw.score_threshold : DEFAULT_SECURITY_FU_POLICY.threshold,
    weights,
    ledger: typeof raw.fu_ledger === 'string' && /^land-graph\/[\w.-]+\.jsonl$/u.test(raw.fu_ledger)
      ? raw.fu_ledger : DEFAULT_SECURITY_FU_POLICY.ledger,
  };
}

const FINDING_CLASSES = new Map([
  ['auth', 'auth'], ['cross-user-data', 'auth'], ['secret', 'secret'], ['secret-leak', 'secret'],
  ['remote-exec', 'remote-exec'], ['unauth-remote', 'remote-exec'],
  ['destroy', 'destroy'], ['destructive', 'destroy'],
]);

/** Each distinct finding adds its class weight against the remaining score headroom. */
export function scorePostLandReview(review: { securityFindings: readonly string[] }, weights: Readonly<Record<string, number>>): number {
  let remaining = 1;
  for (const finding of new Set(review.securityFindings.map(text => text.trim()).filter(Boolean))) {
    const [prefix, category] = finding.toLowerCase().split(':', 2);
    const label = (prefix === 'class' ? category : prefix)?.trim() ?? '';
    const weight = weights[FINDING_CLASSES.get(label) ?? 'unknown'];
    remaining *= 1 - (unit(weight) ? weight : unit(weights.unknown) ? weights.unknown : DEFAULT_WEIGHTS.unknown);
  }
  return 1 - remaining;
}

function readLatestRows(path: string): Map<string, SecurityFuRow> {
  const latest = new Map<string, SecurityFuRow>();
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return latest;
    throw e;
  }
  for (const line of text.split('\n').filter(Boolean)) {
    try {
      const row = JSON.parse(line) as SecurityFuRow | null;
      if (row && Number.isInteger(row.pr) && typeof row.head === 'string' && unit(row.score)) {
        latest.set(`${row.pr}@${row.head}`, row);
      }
    } catch { /* skip malformed ledger lines */ }
  }
  return latest;
}

/** Called under the land graph lock. A retry after the FU append keeps one row per head. */
export function appendSecurityFu(stateRoot: string, row: SecurityFuRow, ledger = loadSecurityFuPolicy().ledger): void {
  const path = join(stateRoot, ledger);
  if (readLatestRows(path).has(`${row.pr}@${row.head}`)) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(row) + '\n');
}

export function readSecurityFuQueue(stateRoot: string, ledger = loadSecurityFuPolicy().ledger): SecurityFuRow[] {
  return [...readLatestRows(join(stateRoot, ledger)).values()]
    .filter(row => row.state === 'open')
    .sort((a, b) => b.score - a.score);
}
