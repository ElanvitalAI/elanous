import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { SECURITY_REVIEW_POLICY_FILE } from './security-review-policy.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/u;
const DEFAULT_WEIGHTS = { auth: 1, secret: 1, 'remote-exec': 0.8, destroy: 0.8, unknown: 0.5 };
export const DEFAULT_SECURITY_FU_POLICY = {
  threshold: 0.6,
  weights: DEFAULT_WEIGHTS,
  ledger: 'land-graph/security-fu.jsonl',
  /** SECURITY-REVIEW-POST-LAND-ALIGN: the twice-daily security pass windows (KST HH:MM) · their length · the FU owner. */
  windowsKst: ['02:00', '14:00'] as readonly string[],
  windowMin: 120,
  fuOwner: 'TC',
  mainLookbackH: 72,
  mainLostRecordH: 720,
  scenePaths: [] as readonly string[],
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
  /** The PR author (the FU owner is the policy's fu_owner). */
  author?: string;
  /** check = the window's path/finding check score · review = a post-land review's findings score. */
  source?: 'check' | 'review';
  /** SECURITY-PRE-LAND-GATE-REMOVE: the security-4 classes the score was built from (auth · secret · remote-exec · destroy). */
  classes?: string[];
}

const unit = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

/** Read the FU settings alongside the existing post-land policy reader. */
export function loadSecurityFuPolicy(path = SECURITY_REVIEW_POLICY_FILE) {
  let raw: { score_threshold?: unknown; score_weights?: Record<string, unknown>; fu_ledger?: unknown; windows_kst?: unknown; window_min?: unknown; fu_owner?: unknown; main_lookback_h?: unknown; main_lost_record_h?: unknown; scene_paths?: unknown } = {};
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
    windowsKst: Array.isArray(raw.windows_kst) && raw.windows_kst.length && raw.windows_kst.every(w => typeof w === 'string' && HHMM.test(w))
      ? raw.windows_kst as string[] : DEFAULT_SECURITY_FU_POLICY.windowsKst,
    windowMin: typeof raw.window_min === 'number' && raw.window_min > 0 && raw.window_min <= 720 ? raw.window_min : DEFAULT_SECURITY_FU_POLICY.windowMin,
    fuOwner: typeof raw.fu_owner === 'string' && /^[A-Z][A-Z0-9-]{0,31}$/u.test(raw.fu_owner) ? raw.fu_owner : DEFAULT_SECURITY_FU_POLICY.fuOwner,
    mainLookbackH: typeof raw.main_lookback_h === 'number' && raw.main_lookback_h >= 12 && raw.main_lookback_h <= 720 ? raw.main_lookback_h : DEFAULT_SECURITY_FU_POLICY.mainLookbackH,
    mainLostRecordH: typeof raw.main_lost_record_h === 'number' && raw.main_lost_record_h >= 72 && raw.main_lost_record_h <= 2160 ? raw.main_lost_record_h : DEFAULT_SECURITY_FU_POLICY.mainLostRecordH,
    scenePaths: Array.isArray(raw.scene_paths) && raw.scene_paths.every(p => typeof p === 'string' && p.length > 0) ? raw.scene_paths as string[] : DEFAULT_SECURITY_FU_POLICY.scenePaths,
  };
}


/** Pure: is `now` inside one of the KST windows (each starts at HH:MM and lasts `windowMin`)? Windows may cross midnight. */
export function inSecurityWindow(now: Date, windowsKst: readonly string[], windowMin: number): boolean {
  const kstMin = Math.floor(((now.getTime() + 9 * 3_600_000) % 86_400_000 + 86_400_000) % 86_400_000 / 60_000);
  return windowsKst.some(w => {
    if (!HHMM.test(w)) return false;
    const start = Number(w.slice(0, 2)) * 60 + Number(w.slice(3, 5));
    return ((kstMin - start) % 1440 + 1440) % 1440 < windowMin;
  });
}

/** Pure: the security-4 hits / findings a landed row's why carries (« · security-4 auth:src/a.ts, secret:src/b.ts · …»). */
export function checkHitsFromWhy(why: string | undefined): string[] {
  const out: string[] = [];
  for (const m of (why ?? '').matchAll(/(?:^|·)\s*security-4\s+([^·]+)/gu)) {
    for (const part of m[1]!.split(',').map(x => x.trim()).filter(Boolean)) if (/^[\w-]+:/u.test(part) && !/^terra\s/u.test(part)) out.push(part);
  }
  return out;
}

const FINDING_CLASSES = new Map([
  ['auth', 'auth'], ['cross-user-data', 'auth'], ['secret', 'secret'], ['secret-leak', 'secret'],
  ['remote-exec', 'remote-exec'], ['unauth-remote', 'remote-exec'],
  ['destroy', 'destroy'], ['destructive', 'destroy'],
]);

/** The class label a finding / hit is scored under (`<label>:…` or `class:<label>:…`) · null = unknown (scored at the unknown weight). */
function findingClass(finding: string): string | null {
  const [prefix, category] = finding.toLowerCase().split(':', 2);
  const label = (prefix === 'class' ? category : prefix)?.trim() ?? '';
  return FINDING_CLASSES.get(label) ?? null;
}

/** SECURITY-PRE-LAND-GATE-REMOVE: the distinct security-4 classes behind a score — the same reading as the scorer (never a guess). */
export function securityClassesOf(findings: readonly string[]): string[] {
  return [...new Set(findings.map(f => findingClass(f.trim())).filter((c): c is string => !!c))];
}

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
