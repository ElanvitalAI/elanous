import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ChecklistItem } from './checklist.js';
import { BUTLER_SEAT } from '../judge-butler/memory.js';
import type { PrCellBinding } from '../land-graph/cell-link.js';
import { bindingOf, boundPrs, liveBindingContext, readPrMetaCache, type BindingContext, type PrMetaIn } from '../land-graph/pr-binding.js';
import { noFocusedStage, preexistingOnly } from '../land-graph/receipt-rules.js';
import { loadJudgeStandards, strictRefusal, type EvidenceStandard } from '../kit/judge-standards/index.js';
import { pregateGreenDir } from '../commitment/pregate-receipt-dir.js';
import { freshButlerQueue, loadJudgeQueuePolicy, type ButlerQueueSnapshot, type QueueReason } from '../kit/judge-queue/index.js';
import { isSupplyExcludedKind } from '../kit/supply-ready/index.js';

/**
 * GREEN-TRIAGE (OP 11-24): one deterministic call that sorts every 🟡 cell into what to do next.
 *   judge    — a cited PR is merged on origin/main AND a receipt for that PR is on file → judge now
 *   evidence — a cited PR is merged, no receipt → produce evidence (sim/test/ops world + synthetic events)
 *   supply   — no cited PR is merged → supply (implement / land)
 * No LLM and no network: merged state = local `git log origin/main` squash subjects «… (#N)»;
 * receipts = a receipt path in the cell evidence bound to that PR, or a pregate GREEN lane directory `<PR>-<head12>-<host>`.
 * JUDGE-GREEN-PR-BINDING-LEGACY (11-28 · «judge 37» here while the butler said «no merged PR of …»): «a cited PR» = a PR bound to
 * the cell by the ONE rule the judge butler signs on (src/land-graph/pr-binding.ts boundPrs · graphs/policies/pr-binding.yaml)
 * over the same facts (the butler's merged-PR cache · cell-link.jsonl · the evidence trail). Unbound PRs are named, not counted.
 * Only a source without `binding` (test fixtures) keeps the bare mention rule.
 * JUD-LOOP-SIGN (대표 11-29 · «judge now 18» while the butler could sign none): with the judge butler's fresh queue (its last
 * tick · src/kit/judge-queue) a «judge» row shows who can close it. The butler signs security-4 after clearance,
 * and HOLD/veto rows keep their existing routing; a row whose gap is evidence (an E4 cell's own run · a sim receipt · a same-head receipt of
 * another bound PR) moves to «produce evidence» with the butler's reason. One rule for both lanes; no queue → as before.
 */
export type GreenTriageBucket = 'judge' | 'evidence' | 'supply';
/** GREEN-TRIAGE-READY-SEMANTICS: separates candidate path existence from verified signing readiness. */
export type GreenTriageReadiness =
  | 'verified-pass'
  | 'preexisting-only'
  | 'head-mismatch'
  | 'independent-fail'
  | 'unverified';

export const isVerifiedSignable = (readiness: GreenTriageReadiness): boolean =>
  readiness === 'verified-pass' || readiness === 'preexisting-only';

export interface GreenTriageReceiptProbe {
  readonly state: 'parsed' | 'path-only' | 'empty' | 'read-error';
  readonly expectedHead?: string | null;
  readonly receiptHead?: string | null;
  readonly grade?: string;
  readonly focusedCount?: number;
  readonly focusedExit?: number | null;
  readonly focusedBaseline?: { readonly mine: number; readonly newFailures: readonly string[] } | null;
  readonly securityStatus?: string | null;
  readonly rawOutputMissing?: boolean;
  readonly priorVerdict?: 'fail' | 'partial' | null;
  readonly error?: string;
}

export interface GreenTriageReadinessCounts {
  readonly candidates: number;
  readonly verifiedSignable: number;
  readonly verifiedPass: number;
  readonly preexistingOnly: number;
  readonly unverified: number;
  readonly headMismatch: number;
  readonly independentFail: number;
}

export interface GreenTriageRow { id: string; owner: string | null; bucket: GreenTriageBucket; prs: number[]; mergedPrs: number[]; receipt: string | null; reason: string;
  /** JUD-LOOP-SIGN: who closes a «judge now» row (the butler's queue lane) · absent = no fresh butler queue. */
  judge?: 'butler' | 'JUD';
  /** JUD-LOOP-SIGN: the butler's structured reason for the row (its queue). */
  butlerReason?: QueueReason;
  /** GREEN-TRIAGE-READY-SEMANTICS: verified readiness classification when inspected (or independent fail observed). */
  readiness?: GreenTriageReadiness;
  /** GREEN-TRIAGE-READY-SEMANTICS: concise reason for the readiness classification. */
  readinessDetail?: string;
  /** Merged PRs the cell cites that are not its own (binding) — named, never judged. */
  notMine?: string[] }
/** JUDGE-GREEN-PR-BINDING: the facts a PR's binding is built from (the same ones the judge butler reads). */
export interface GreenTriageBinding {
  /** PR title/body/branch (the butler's merged-PR cache) · undefined = not read yet → binding unknown. */
  readonly meta: (pr: number) => PrMetaIn | undefined;
  /** Sweep rows ⊕ evidence trails ⊕ policy for the release's items. */
  readonly context: (items: readonly ChecklistItem[]) => BindingContext;
}
export interface GreenTriageResult {
  version: string;
  counts: Record<GreenTriageBucket, number>;
  rows: Record<GreenTriageBucket, GreenTriageRow[]>;
  warnings: string[];
  /** GREEN-TRIAGE-READY-SEMANTICS: breakdown of judge candidates vs verified-signable / unverified / blocked. */
  readinessCounts?: GreenTriageReadinessCounts;
}
export interface GreenTriageSources {
  /** PR number → merge commit sha on origin/main. */
  merged: ReadonlyMap<number, string>;
  /** Pregate GREEN lane directory names (`<PR>-<head12>-<host>`). */
  greenLanes: readonly string[];
  /** Where the merge log came from; a shallow history can miss old merges (they then read as supply). */
  history?: { repo: string; shallow: boolean };
  /** PR ↔ cell binding facts (every live reader passes them · readGreenTriageSources). Absent → a merged mention counts. */
  binding?: GreenTriageBinding;
  /** JUD-LOOP-SIGN: the judge butler's fresh queue (last-tick.json) · absent/stale → judge rows are not split by lane. */
  butlerQueue?: ButlerQueueSnapshot | null;
  /** Why the butler queue was not applied (stale · absent) — shown as a warning. */
  butlerQueueNote?: string | null;
  /** GREEN-TRIAGE-READY-SEMANTICS: optional receipt payload probe for judge candidates (pure/isolated or disk). */
  receiptProbe?: (pr: number, receiptPath: string, item: ChecklistItem) => GreenTriageReceiptProbe | null;
  /** JUDGE-STANDARD-ONE-YAML: judge-standards.yaml evidence_standard — not_required gaps never fail · a refusal marker stands only
   *  with a policy key (else «이의»). Absent → the older strict reading (every marker = independent-fail). */
  evidenceStandard?: EvidenceStandard | null;
}

/** JUDGE-STANDARD-ONE-YAML: the live evidence standard — unreadable policy → null (the older strict reading, said nowhere silently: the butler reports it). */
const liveEvidenceStandard = (): EvidenceStandard | null => { try { return loadJudgeStandards().evidence; } catch { return null; } };

export const GREEN_TRIAGE_ROW_LIMIT = 20;
export const PREGATE_GREEN_DIR = join(homedir(), 'elanous-hq/seat-state/RES/evidence/PREGATE-GREEN');

const MERGE_SUBJECT = /\(#(\d{1,7})\)\s*$/u;
/** `git log --format=%H%x09%s` → PR number → merge sha. Only the trailing «(#N)» of the subject (squash-merge form) counts. */
export function parseMergeLog(text: string): Map<number, string> {
  const merged = new Map<number, string>();
  for (const line of text.split(/\r?\n/u)) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const sha = line.slice(0, tab), subject = line.slice(tab + 1);
    const match = MERGE_SUBJECT.exec(subject);
    if (match && /^[0-9a-f]{40}$/u.test(sha) && !merged.has(Number(match[1]))) merged.set(Number(match[1]), sha);
  }
  return merged;
}

// A colour (`#2563EB`) is no pull request (12-31: a cell waited for the review of #2563).
const PR_TOKEN = /(?<![A-Za-z0-9_&#/])#(\d{3,7})(?![0-9A-Za-z_])|\bpull\/(\d{1,7})\b|(?<![\w:-])(?:pr|merged):(\d{1,7})\b/giu;
/** Every PR-shaped ref in the evidence (`#N`, `PR #N`, `(#N)`, `pull/N`). A ref that is not a merged PR (e.g. a mail id) simply never matches the merge log. */
export function evidencePrRefs(evidence: string): number[] {
  return [...new Set([...evidence.matchAll(PR_TOKEN)].map((match) => Number(match[1] ?? match[2] ?? match[3])))];
}

const RECEIPT_PATH = /[\w~./-]*(?:PREGATE-GREEN\/\d+-[0-9a-f]{12}-[\w.-]+|receipt[\w.-]*\.json|headTestRun[\w.-]*\.json)/giu;
function refOnLine(line: string, pr: number): boolean {
  return new RegExp(`(?<![A-Za-z0-9_&/])#${pr}(?![0-9])|\\bpull/${pr}\\b|PREGATE-GREEN/${pr}-`, 'u').test(line);
}
/** BOARD-READ-ONCE: PR number → its last-named GREEN lane, read off the folder's names once for the whole board. */
export function newestLanes(names: readonly string[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const name of names) {
    const pr = /^(\d+)-[0-9a-f]{12}-/u.exec(name)?.[1];
    if (pr && name > (out.get(pr) ?? '')) out.set(pr, name);
  }
  return out;
}
/** A receipt for `pr`: an evidence receipt path on a line that cites the PR, else the newest-named pregate GREEN lane of that PR. */
export function receiptFor(pr: number, evidence: string, greenLanes: readonly string[] | ReadonlyMap<string, string>): string | null {
  for (const line of evidence.split(/\r?\n|⏎/u)) {
    if (!refOnLine(line, pr)) continue;
    const path = [...line.matchAll(RECEIPT_PATH)].map((match) => match[0]).find((token) => !token.includes('PREGATE-GREEN/') || token.includes(`PREGATE-GREEN/${pr}-`));
    if (path) return path;
  }
  const lane = ('get' in greenLanes ? greenLanes : newestLanes(greenLanes)).get(String(pr));
  return lane ? `PREGATE-GREEN/${lane}` : null;
}

const INDEPENDENT_FAIL_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  { label: 'JUD focused exit 1', re: /focused\s+exit\s*1\b/iu },
  { label: 'security FAIL', re: /(?:security\s+fail|보안\s*FAIL)/iu },
  { label: '원출력 결손', re: /원출력\s*결손|raw\s+output\s+missing/iu },
  { label: 'B2 미증명', re: /B2\s*미증명/iu },
  { label: '독립 FAIL/PARTIAL', re: /(?:독립\s*(?:판정\s*)?FAIL|\bJUD\b[^\n]*\b(?:FAIL|PARTIAL)\b|\bPARTIAL\b[^\n]*(?:미완|유지|yellow))/iu },
];

/** Detect explicit unresolved independent JUD FAIL/PARTIAL/security FAIL/missing-raw-output markers in cell evidence. */
export function detectEvidenceIndependentFail(evidence: string): string | null {
  for (const { label, re } of INDEPENDENT_FAIL_PATTERNS) {
    if (re.test(evidence)) return label;
  }
  return null;
}

/** Parse one on-disk receipt.json into a structured readiness probe without ever assuming path existence equals PASS. */
export function parseReceiptProbeFromFile(receiptFile: string, expectedHead?: string | null): GreenTriageReceiptProbe {
  let rawText: string;
  try {
    rawText = readFileSync(receiptFile, 'utf8');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { state: 'read-error', expectedHead: expectedHead ?? null, error: msg.slice(0, 120) };
  }
  if (!rawText.trim()) return { state: 'empty', expectedHead: expectedHead ?? null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { state: 'read-error', expectedHead: expectedHead ?? null, error: `malformed JSON: ${msg.slice(0, 100)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { state: 'empty', expectedHead: expectedHead ?? null };
  }
  const obj = parsed as Record<string, unknown>;
  if (Object.keys(obj).length === 0) return { state: 'empty', expectedHead: expectedHead ?? null };
  const receiptHead = typeof obj.head === 'string' && obj.head.trim() ? obj.head.trim() : null;
  const grade = typeof obj.grade === 'string' ? obj.grade : undefined;
  const focusedList = Array.isArray(obj.focused) ? obj.focused : [];
  const steps = Array.isArray(obj.steps) ? obj.steps as Array<Record<string, unknown>> : [];
  const focusedStep = steps.find((s) => s && typeof s === 'object' && s.name === 'focused');
  const focusedExit = typeof obj.focusedExit === 'number'
    ? obj.focusedExit
    : focusedStep && typeof focusedStep.exit === 'number'
      ? focusedStep.exit
      : focusedStep && typeof focusedStep.exitCode === 'number'
        ? focusedStep.exitCode
        : null;
  const rawFb = obj.focusedBaseline && typeof obj.focusedBaseline === 'object'
    ? obj.focusedBaseline as Record<string, unknown>
    : null;
  const focusedBaseline = rawFb && typeof rawFb.mine === 'number' && Array.isArray(rawFb.newFailures)
    ? { mine: rawFb.mine, newFailures: rawFb.newFailures.filter((x): x is string => typeof x === 'string') }
    : null;
  const securityStatus = typeof obj.security === 'string' ? obj.security : null;
  const rawOutputMissing = obj.rawOutputMissing === true || focusedStep?.rawMissing === true;
  const rawPrior = typeof obj.priorVerdict === 'string' ? obj.priorVerdict.trim().toLowerCase() : null;
  const priorVerdict = rawPrior === 'fail' || rawPrior === 'partial' ? rawPrior : null;
  return {
    state: 'parsed',
    expectedHead: expectedHead ?? null,
    receiptHead,
    ...(grade ? { grade } : {}),
    focusedCount: focusedList.length,
    focusedExit,
    focusedBaseline,
    securityStatus,
    rawOutputMissing,
    ...(priorVerdict ? { priorVerdict } : {}),
  };
}

/** Build a disk receipt probe for `PREGATE-GREEN/<lane>/receipt.json` paths (preserves path-only when no file exists). */
export function createDiskReceiptProbe(
  pregateGreenDir: string = PREGATE_GREEN_DIR,
  expectedHeadForPr?: (pr: number) => string | null,
): (pr: number, receiptPath: string) => GreenTriageReceiptProbe {
  return (pr: number, receiptPath: string): GreenTriageReceiptProbe => {
    const laneMatch = /PREGATE-GREEN\/([^/\s]+)/u.exec(receiptPath);
    // The lane name `<pr>-<head12>-<host>` is the head the pregate claims to have run; with no better source it is the
    // expected head, so a receipt.json naming another head (stale · copied) is a head-mismatch, never a same-head PASS.
    const laneHead = laneMatch ? new RegExp(`^${pr}-([0-9a-f]{12})-`, 'u').exec(laneMatch[1]!)?.[1] ?? null : null;
    const expectedHead = (expectedHeadForPr ? expectedHeadForPr(pr) : null) ?? laneHead;
    const file = laneMatch
      ? join(pregateGreenDir, laneMatch[1]!, 'receipt.json')
      : receiptPath.endsWith('.json') && existsSync(receiptPath)
        ? receiptPath
        : null;
    if (!file || !existsSync(file)) {
      return { state: 'path-only', expectedHead };
    }
    return parseReceiptProbeFromFile(file, expectedHead);
  };
}

function headsMatch(expected: string, actual: string): boolean {
  const a = expected.trim().toLowerCase();
  const b = actual.trim().toLowerCase();
  if (!a || !b) return false;
  const n = Math.min(12, a.length, b.length);
  return a.slice(0, n) === b.slice(0, n);
}

/**
 * GREEN-TRIAGE-READY-SEMANTICS: classify a candidate `(merged PR + receipt path)` without ever turning
 * path existence, read errors, empty receipts, HEAD mismatches, or prior independent FAIL/PARTIAL into PASS.
 * Preserves approved `preexisting-only` baseline exceptions and existing JUD authority (no new security/full gate).
 */
export function assessGreenTriageReadiness(input: {
  readonly evidence: string;
  readonly receiptPath: string | null;
  readonly probe?: GreenTriageReceiptProbe | null;
  /** JUDGE-STANDARD-ONE-YAML: the evidence standard (judge-standards.yaml) — absent = the older strict reading. */
  readonly standard?: EvidenceStandard | null;
}): { readonly readiness: GreenTriageReadiness; readonly detail: string } {
  const r = assessReadinessCore(input);
  const notes = standardNotes(input);
  return notes.length && (r.readiness === 'verified-pass' || r.readiness === 'preexisting-only') ? { ...r, detail: `${r.detail} · ${notes.join(' · ')}` } : r;
}

/** The «이의» / «FU» notes the evidence standard adds to a signable row (what it did NOT let refuse). */
function standardNotes(input: { readonly evidence: string; readonly probe?: GreenTriageReceiptProbe | null; readonly standard?: EvidenceStandard | null }): string[] {
  const std = input.standard; if (!std) return [];
  const out: string[] = [];
  if (input.probe?.rawOutputMissing === true) out.push('FU: raw-output-per-file (evidence_standard.not_required)');
  if (detectEvidenceIndependentFail(input.evidence)) { const sr = strictRefusal(input.evidence, std); if (!sr.stands) out.push(`이의: 거절 근거키 ${sr.key ?? '없음'} (${sr.why}) → 판정 집사 이의 사건`); }
  return out;
}

function assessReadinessCore(input: { readonly evidence: string; readonly receiptPath: string | null; readonly probe?: GreenTriageReceiptProbe | null; readonly standard?: EvidenceStandard | null }): { readonly readiness: GreenTriageReadiness; readonly detail: string } {
  const { evidence, probe, standard } = input;
  if (probe?.priorVerdict === 'fail' || probe?.priorVerdict === 'partial') {
    return { readiness: 'independent-fail', detail: `prior independent ${probe.priorVerdict.toUpperCase()}` };
  }
  // JUDGE-STANDARD-ONE-YAML: «파일별 원출력» is evidence_standard.not_required — a FU note, never a refusal
  if (probe?.rawOutputMissing === true && !standard) {
    return { readiness: 'independent-fail', detail: '원출력 결손 (raw output missing)' };
  }
  if (probe?.securityStatus && /\b(?:fail|failed|reject|rejected|veto)\b/iu.test(probe.securityStatus)) {
    return { readiness: 'independent-fail', detail: `security ${probe.securityStatus}` };
  }
  const evFail = detectEvidenceIndependentFail(evidence);
  // JUDGE-STANDARD-ONE-YAML: a refusal marker stands only with a policy key (evidence_standard.strict_refusal) — else the receipt decides
  const keyed = evFail && standard ? strictRefusal(evidence, standard) : null;
  if (evFail && (!standard || keyed?.stands)) {
    return { readiness: 'independent-fail', detail: `prior ${evFail} in evidence${keyed?.stands ? ` (근거키 ${keyed.key})` : ''}` };
  }
  if (!probe || probe.state === 'path-only') {
    return { readiness: 'unverified', detail: 'path-only (receipt payload unverified)' };
  }
  if (probe.state === 'empty') {
    return { readiness: 'unverified', detail: 'empty receipt (no verification payload)' };
  }
  if (probe.state === 'read-error') {
    return { readiness: 'unverified', detail: `receipt read error (${probe.error ?? 'unreadable'})` };
  }
  if (probe.expectedHead && probe.receiptHead && !headsMatch(probe.expectedHead, probe.receiptHead)) {
    return {
      readiness: 'head-mismatch',
      detail: `receipt head ${probe.receiptHead.slice(0, 12)} !== expected ${probe.expectedHead.slice(0, 12)}`,
    };
  }
  if (probe.expectedHead && !probe.receiptHead) {
    return { readiness: 'unverified', detail: 'receipt head missing' };
  }
  if (probe.focusedExit === 0 || noFocusedStage({ focusedCount: probe.focusedCount ?? 0, grade: probe.grade, focusedExit: probe.focusedExit })) {
    return { readiness: 'verified-pass', detail: 'same-head receipt + focused pass' };
  }
  if (preexistingOnly(probe.focusedBaseline)) {
    return { readiness: 'preexisting-only', detail: `preexisting-only baseline exception (${probe.focusedBaseline!.mine} main-also, 0 new)` };
  }
  if (probe.focusedExit !== null && probe.focusedExit !== undefined) {
    return { readiness: 'independent-fail', detail: `focused exit ${probe.focusedExit}` };
  }
  return { readiness: 'unverified', detail: 'focused exit unrecorded' };
}

export function triageGreen(version: string, items: readonly ChecklistItem[], sources: GreenTriageSources): GreenTriageResult {
  const rows: Record<GreenTriageBucket, GreenTriageRow[]> = { judge: [], evidence: [], supply: [] };
  const ctx = sources.binding ? sources.binding.context(items) : null;
  const memo = new Map<number, PrCellBinding | null>();
  const lanes = newestLanes(sources.greenLanes);
  const queued = new Map((sources.butlerQueue?.rows ?? []).map((r) => [r.cell, r] as const));
  const bindingFor = (pr: number): PrCellBinding | null => { if (!memo.has(pr)) memo.set(pr, bindingOf(pr, sources.binding!.meta(pr), ctx!)); return memo.get(pr) ?? null; };
  for (const item of items) {
    if (item.status !== 'yellow') continue;
    const evidence = item.evidence ?? '';
    const prs = evidencePrRefs(evidence);
    const citedMerged = prs.filter((pr) => sources.merged.has(pr));
    const split = ctx ? boundPrs(item.id, citedMerged, bindingFor) : null;
    const mergedPrs = split ? split.bound : citedMerged;
    const base = { id: item.id, owner: item.owner ?? null, prs, mergedPrs, ...(split?.notMine.length ? { notMine: split.notMine } : {}) };
    if (!mergedPrs.length) {
      if (isSupplyExcludedKind(item.dispatchKind)) continue;
      const reason = citedMerged.length ? `no merged PR of ${item.id} — ${split!.notMine.join(' · ')}` : prs.length ? `no merged PR (cited ${prs.map((pr) => `#${pr}`).join(' ')})` : 'no PR in evidence';
      rows.supply.push({ ...base, bucket: 'supply', receipt: null, reason });
      continue;
    }
    const withReceipt = mergedPrs.map((pr) => ({ pr, receipt: receiptFor(pr, evidence, lanes) })).find((entry) => entry.receipt);
    const q = withReceipt ? queued.get(item.id) : undefined;
    if (withReceipt && q?.lane === 'evidence') rows.evidence.push({ ...base, bucket: 'evidence', receipt: withReceipt.receipt, butlerReason: q.reason, reason: `#${withReceipt.pr} merged + receipt · butler: ${q.reason} — ${q.why.slice(0, 160)}` });
    else if (withReceipt) {
      const securityPending = q?.reason === 'security-4';
      const judge = q?.lane === 'jud' && !securityPending ? 'JUD' : 'butler';
      const receiptReadiness = sources.receiptProbe
        ? assessGreenTriageReadiness({ evidence, receiptPath: withReceipt.receipt, probe: sources.receiptProbe(withReceipt.pr, withReceipt.receipt!, item), standard: sources.evidenceStandard ?? null })
        : null;
      const inspected = securityPending && receiptReadiness && isVerifiedSignable(receiptReadiness.readiness)
        ? { readiness: 'unverified' as const, detail: 'security-4 clearance pending' } : receiptReadiness;
      rows.judge.push({
        ...base,
        bucket: 'judge',
        receipt: withReceipt.receipt,
        reason: `#${withReceipt.pr} merged ${sources.merged.get(withReceipt.pr)!.slice(0, 12)} · receipt ${withReceipt.receipt}${securityPending ? ` · ${BUTLER_SEAT} (security-4)` : q?.lane === 'jud' ? ` · JUD (${q.reason})` : ''}${inspected ? ` · ${inspected.readiness} (${inspected.detail})` : ''}`,
        ...(sources.butlerQueue ? { judge } : {}),
        ...(q ? { butlerReason: q.reason } : {}),
        ...(inspected ? { readiness: inspected.readiness, readinessDetail: inspected.detail } : {}),
      });
    }
    else rows.evidence.push({ ...base, bucket: 'evidence', receipt: null, reason: `${mergedPrs.map((pr) => `#${pr}`).join(' ')} merged · no receipt — produce evidence (sim/test/ops world + synthetic events)` });
  }
  const readinessCounts: GreenTriageReadinessCounts | undefined = sources.receiptProbe
    ? {
        candidates: rows.judge.length,
        verifiedSignable: rows.judge.filter((r) => r.readiness && isVerifiedSignable(r.readiness)).length,
        verifiedPass: rows.judge.filter((r) => r.readiness === 'verified-pass').length,
        preexistingOnly: rows.judge.filter((r) => r.readiness === 'preexisting-only').length,
        unverified: rows.judge.filter((r) => r.readiness === 'unverified').length,
        headMismatch: rows.judge.filter((r) => r.readiness === 'head-mismatch').length,
        independentFail: rows.judge.filter((r) => r.readiness === 'independent-fail').length,
      }
    : undefined;
  const warnings = [...(sources.history?.shallow ? [`shallow git history (${sources.history.repo}) — merges older than its first commit read as supply`] : []), ...(sources.butlerQueueNote ? [sources.butlerQueueNote] : [])];
  return {
    version,
    counts: { judge: rows.judge.length, evidence: rows.evidence.length, supply: rows.supply.length },
    rows,
    warnings,
    ...(readinessCounts ? { readinessCounts } : {}),
  };
}

const BUCKET_TITLE: Record<GreenTriageBucket, string> = {
  judge: '(a) judge now — merged + receipt',
  evidence: '(b) produce evidence — merged, no receipt',
  supply: '(c) supply — no merged PR',
};
export function renderGreenTriage(result: GreenTriageResult, limit = GREEN_TRIAGE_ROW_LIMIT): string {
  const rc = result.readinessCounts;
  const headReadiness = rc
    ? ` (verified-signable ${rc.verifiedSignable} · unverified ${rc.unverified} · blocked ${rc.headMismatch + rc.independentFail})`
    : '';
  const lines = [`${result.version} green-triage · judge ${result.counts.judge}${headReadiness} · evidence ${result.counts.evidence} · supply ${result.counts.supply}`,
    ...result.warnings.map((warning) => `⚠ ${warning}`)];
  for (const bucket of ['judge', 'evidence', 'supply'] as const) {
    const rows = result.rows[bucket];
    const byJudge = bucket === 'judge' && rows.some((row) => row.judge) ? ` (butler ${rows.filter((row) => row.judge === 'butler').length} · JUD ${rows.filter((row) => row.judge === 'JUD').length})` : '';
    const byReady = bucket === 'judge' && rc
      ? ` [verified-signable ${rc.verifiedSignable} (pass ${rc.verifiedPass} · preexisting-only ${rc.preexistingOnly}) · unverified ${rc.unverified} · head-mismatch ${rc.headMismatch} · independent-fail ${rc.independentFail}]`
      : '';
    const title = bucket === 'judge' && rc ? '(a) judge candidates — merged + receipt path' : BUCKET_TITLE[bucket];
    lines.push(`${title}: ${rows.length}${byJudge}${byReady}`);
    for (const row of rows.slice(0, limit)) lines.push(`  ${row.id} · ${row.mergedPrs.length ? row.mergedPrs.map((pr) => `#${pr}`).join(' ') : '-'} · ${row.reason}${row.owner ? ` · ${row.owner}` : ''}`);
    if (rows.length > limit) lines.push(`  … ${rows.length - limit} more (--json for all)`);
  }
  return lines.join('\n');
}

export interface GreenTriageReadDeps { gitLog?: () => string; greenLanes?: () => string[]; binding?: () => GreenTriageBinding | undefined;
  /** JUD-LOOP-SIGN: the butler's last-tick.json (parsed) · default = the live one under the instance root. */
  butlerTick?: () => unknown;
  /** GREEN-TRIAGE-READY-SEMANTICS: optional receipt payload probe (absent = path-only candidate read). */
  receiptProbe?: GreenTriageSources['receiptProbe'];
  /** JUDGE-STANDARD-ONE-YAML: override the live policy (undefined = live policy · null = strict mode). */
  evidenceStandard?: EvidenceStandard | null }
/** HQ canonical checkout — used when the current directory is not a full-history clone (a seat cwd, a shallow worker). */
export const HQ_REPO_DIR = join(homedir(), 'elanous-hq/repo.git');

function gitIn(cwd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: (result.stderr || result.error?.message || '').trim() };
}

/** `git log origin/main --first-parent --format=%H%x09%s` ⊕ `--is-shallow-repository` of `repo`, shared by every process
 *  (kit/git-read-cache sharedRead · valid = the origin/main tip read from the ref files · TTL bounds an unreadable tip). */
export function cachedMergeLog(repo: string): { ok: boolean; log: string; shallow: boolean; stderr: string } {
  const compute = (): { ok: boolean; log: string; shallow: boolean; stderr: string } => {
    const log = gitIn(repo, ['log', 'origin/main', '--first-parent', '--format=%H%x09%s']);
    if (!log.ok) return { ok: false, log: '', shallow: false, stderr: log.stderr };
    // a shallow repository has a `shallow` file in its common dir (no second git process when the dir is readable)
    let common: string | null = null;
    try { common = (require('../kit/git-read-cache/index.js') as typeof import('../kit/git-read-cache/index.js')).gitCommonDir(repo); } catch { common = null; }
    const shallow = common ? existsSync(join(common, 'shallow')) : gitIn(repo, ['rev-parse', '--is-shallow-repository']).stdout.trim() === 'true';
    return { ok: true, log: log.stdout, shallow, stderr: '' };
  };
  try {
    const kit = require('../kit/git-read-cache/index.js') as typeof import('../kit/git-read-cache/index.js');
    const tip = kit.readRefSha(repo, 'refs/remotes/origin/main');
    const r = kit.sharedRead(`merge-log:${repo}`, tip ? { ttlMs: 0, valid: tip } : { ttlMs: kit.gitReadTtlMs('merge_log') }, compute);
    // a failed read is not reused as an answer
    return r.ok ? r : compute();
  } catch { return compute(); }
}

/** The PRs origin/main's subjects name as landed: the squash number that ENDS a subject — a PR quoted inside one is not landed by it. Pure. */
export function mergedPrNumbers(log: string): ReadonlySet<number> {
  return new Set([...log.matchAll(/\(#(\d+)\)[ \t]*$/gm)].map((m) => Number(m[1])));
}

/** First full-history checkout among cwd and the HQ repo; a shallow one is used only when nothing better exists (and is flagged). */
export function defaultGreenTriageGitLog(candidates: readonly string[] = [process.cwd(), HQ_REPO_DIR]): { log: string; repo: string; shallow: boolean } {
  let fallback: { log: string; repo: string; shallow: boolean } | undefined;
  const errors: string[] = [];
  for (const repo of candidates) {
    if (!existsSync(repo)) continue;
    // WORK-NEXT-GIT-SINGLE-FLIGHT — the 31k-commit merge log (~0.6 s · 4.6 MB) was read per process AND per walked board by
    // every hand's `work next`: one shared read per origin/main tip (kit/git-read-cache · the tip from the ref files, no git).
    const read = cachedMergeLog(repo);
    if (!read.ok) { errors.push(`${repo}: ${read.stderr.slice(0, 160)}`); continue; }
    const log = { stdout: read.log };
    const shallow = read.shallow;
    if (!shallow) return { log: log.stdout, repo, shallow };
    fallback ??= { log: log.stdout, repo, shallow };
  }
  if (fallback) return fallback;
  throw new Error(`git log origin/main 을 읽을 저장소가 없다 — ${errors.join(' · ') || candidates.join(' · ')}`);
}

/** GREEN-TRIAGE-READY-SEMANTICS — the sources every live door reads (the CLI · loops): the pregate GREEN lanes of ONE directory
 *  (`ELANOUS_PREGATE_GREEN_DIR` → HQ root · see commitment/pregate-receipt-dir) and the receipt probe over the SAME directory, so
 *  a judge candidate always carries its verified readiness — a door without the probe printed path-only candidates as «judge now». */
export function readLiveGreenTriageSources(deps: GreenTriageReadDeps & { dir?: string } = {}): GreenTriageSources {
  const dir = deps.dir ?? pregateGreenDir();
  return readGreenTriageSources({ greenLanes: () => (existsSync(dir) ? readdirSync(dir) : []), receiptProbe: createDiskReceiptProbe(dir), ...deps });
}

/** Local, read-only sources: `git log origin/main` (full-history checkout) and the pregate GREEN lane directory. */
export function readGreenTriageSources(deps: GreenTriageReadDeps = {}): GreenTriageSources {
  let history: GreenTriageSources['history'];
  const log = deps.gitLog ? deps.gitLog() : (() => { const read = defaultGreenTriageGitLog(); history = { repo: read.repo, shallow: read.shallow }; return read.log; })();
  const greenLanes = deps.greenLanes ?? (() => existsSync(PREGATE_GREEN_DIR) ? readdirSync(PREGATE_GREEN_DIR) : []);
  const binding = deps.binding ? deps.binding() : liveGreenTriageBinding();
  const queue = freshButlerQueue((deps.butlerTick ?? liveButlerTick)(), new Date(), loadJudgeQueuePolicy());
  const evidenceStandard = deps.evidenceStandard === undefined ? liveEvidenceStandard() : deps.evidenceStandard;
  return { merged: parseMergeLog(log), greenLanes: greenLanes(), ...(history ? { history } : {}), ...(binding ? { binding } : {}), butlerQueue: queue.snapshot, butlerQueueNote: queue.note, ...(deps.receiptProbe ? { receiptProbe: deps.receiptProbe } : {}), evidenceStandard };
}

/** The judge butler's last tick (<instance>/loop-agents/judge-butler/last-tick.json) · unreadable → null. */
export function liveButlerTick(stateRoot?: string): unknown {
  const root = stateRoot ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
  try { return JSON.parse(readFileSync(join(root, 'loop-agents', 'judge-butler', 'last-tick.json'), 'utf8')); } catch { return null; }
}

/** The live binding facts — the judge butler's own: its merged-PR cache ⊕ cell-link.jsonl ⊕ the evidence trail (read-only). */
export function liveGreenTriageBinding(stateRoot?: string): GreenTriageBinding {
  const root = stateRoot ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
  const cache = readPrMetaCache(root);
  return { meta: (pr) => cache[String(pr)], context: (items) => liveBindingContext(root, items) };
}
