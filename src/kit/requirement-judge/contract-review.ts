import { readSimSummaries, scenesNamed, type SceneSourceAt, type SimSummaryIn } from './sim-evidence.js';
import { findingProven, findingRepaired } from './finding-proof.js';
import { edgeRuling, type EdgeRuling } from './edge-ruling.js';
import { reviewFacts } from './review-index.js';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import type { PregateReceipt } from '../receipt/index.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy, sharedIdentityStore, type IdentityMatch, type ReceiptIdentityPolicy } from '../receipt-identity/index.js';
import { localFocusedRaw, parseFocused } from '../../land-graph/receipt-evidence.js';
import { acceptReviewRecord } from '../resource-facts/index.js';
import { loadJudgeStandards } from '../judge-standards/index.js';
import { SECURITY4, coveredCore, type CoverEvidence, type SceneCover, cellHoldMark, isUnfinished, openCore, reviewScenePass, type ReviewFinding, type ScenePass } from '../review-loop/proof.js';
import { stageLedgerPath, type StageRow } from '../stage-ledger/index.js';
import {
  projectReviewLedger, readJudgeReview, readLandReview, REVIEW_STAGE, reviewSubject,
  type ReviewLedgerProjection, type ReviewStageEntry,
} from '../stage-ledger/review.js';

/** A fixed core finding is proven by a named regression at the head, or by a recorded finding proof (JUDGE-FINDING-PROOF-LINK). */
function findingPin(stateRoot: string, pr: number, head: string, receipt?: PregateReceipt | null, repo?: string) {
  const pinned = focusedPin(pr, head, receipt, repo), proven = findingProven(stateRoot, pr, head);
  return (finding: ReviewFinding): boolean => pinned(finding) || proven(finding);
}

/** The review as it stands now: core findings that a later landed repair closed, each with its own proof, no longer hold the cell.
 *  Security findings and findings without a proof stay. */
function afterRepairs(stateRoot: string, pr: number, head: string, entry: ReviewStageEntry): ReviewStageEntry {
  if (!entry.must.length && !openCore(entry).length && !entry.findings?.some(isUnfinished)) return entry;
  const repaired = findingRepaired(stateRoot, pr, head);
  const must = entry.must.filter(text => !repaired(text)), findings = entry.findings?.filter(f => (f.class !== 'core' && !isUnfinished(f)) || f.fixed === true || !repaired(f.text));
  if (must.length === entry.must.length && findings?.length === entry.findings?.length) return entry;
  const done = !must.length && !(findings ?? []).some(f => f.class === 'core' && f.fixed !== true);
  return { ...entry, must, findings: findings ?? [], ...(done ? { coreClear: true as const } : {}) };
}

/** What DIRECTOR ruled an edge case at the landed head no longer holds the cell (JUDGE-READS-EDGE-RULING). A review with any security finding,
 *  or one that finished after the ruling, is not closed by it. */
function afterRuling(entry: ReviewStageEntry, ruling: EdgeRuling | null): { entry: ReviewStageEntry; ruled?: ReviewRuled } {
  if (!ruling?.at || entry.scope === 'security-4' || entry.securityFindings.length || entry.invalidFindings || !(Date.parse(entry.finishedAt ?? '') <= Date.parse(ruling.at))) return { entry };
  const core = openCore(entry), open = new Set([...entry.must, ...core.map(f => f.text)]);
  if (!open.size || core.some(securityKind)) return { entry };
  return { entry: { ...entry, must: [], findings: (entry.findings ?? []).filter(f => !open.has(f.text) || isUnfinished(f)), coreClear: true }, ruled: { count: open.size, at: ruling.at } };
}

const securityKind = (f: ReviewFinding) => SECURITY4.includes(String((f as { category?: unknown }).category ?? (f as { securityClass?: unknown }).securityClass ?? '').toLowerCase());

/** What closed the findings of a landed head: `count` edge cases (EDGE row) · `fixed` findings the reviewer of that head answered «fixed»
 *  whose proof DIRECTOR read himself (PROOF-OK row). */
export interface ReviewRuled { readonly count: number; readonly at: string; readonly fixed?: { readonly count: number; readonly at: string } }

/** The core answer with DIRECTOR's rows. A finding that is still open closes by EDGE and PROOF-OK, so one that the reviewer already answered
 *  «fixed» must not need more: when only its scene name is missing, PROOF-OK closes it (12-23: 44 cells had nothing else left). Not when any
 *  finding is still open, touches security, or says the new work is unfinished or its proof weak. */
function ruledClear(written: ReviewStageEntry, ruling: EdgeRuling | null, clearOf: (entry: ReviewStageEntry) => boolean): { clear: boolean; ruled?: ReviewRuled } {
  const { entry, ruled } = afterRuling(written, ruling);
  if (clearOf(entry)) return { clear: true, ...(ruled ? { ruled } : {}) };
  const all = entry.findings ?? [], fixed = all.filter(f => f.class === 'core' && f.fixed === true);
  if (!ruling || !fixed.length || entry.must.length || openCore(entry).length || !(Date.parse(entry.finishedAt ?? '') <= Date.parse(ruling.provenAt))
    || entry.securityFindings.length || all.some(f => securityKind(f) || cellHoldMark(f.text))) return { clear: false };
  if (!clearOf({ ...entry, findings: all.filter(f => !fixed.includes(f)) })) return { clear: false };
  return { clear: true, ruled: { count: ruled?.count ?? 0, at: ruled?.at ?? ruling.provenAt, fixed: { count: fixed.length, at: ruling.provenAt } } };
}

/** Only a Bun pass row in a listed file counts. The receipt's exit alone also covers skipped tests. */
function focusedPin(pr: number, head: string, receipt?: PregateReceipt | null, repo?: string) {
  let passed: Map<string, string[]> | undefined;
  let commits: string[] | undefined;
  const read = () => {
    const tests = new Map<string, string[]>();
    if (!receipt || receipt.head !== head || receipt.reusedFrom || receipt.red || receipt.focusedExit !== 0 ||
        receipt.pr !== pr || !receipt.focused.length) return tests; // r1b should-1: a receipt with no PR never pins (bound to this PR only)
    const raw = localFocusedRaw(receipt);
    if (!raw) return tests;
    const summary = parseFocused(raw);
    if (summary === 'unreadable' || 'swept' in summary || !summary.pass || summary.fail) return tests;
    const files = new Set(receipt.focused.map(path => path.replace(/^\.\//, '')));
    let file = '';
    for (const line of raw.split(/\r?\n/)) {
      if (/^\(fail\) /.test(line)) return new Map<string, string[]>();
      if (/^\(pass\) /.test(line) && files.has(file)) {
        const title = line.replace(/^\(pass\) /, '').replace(/ \[\d+(?:\.\d+)?ms\]$/, '');
        if (!tests.has(file)) tests.set(file, []);
        tests.get(file)!.push(title);
      } else if (line.endsWith(':')) file = line.slice(0, -1).replace(/^\.\//, '');
    }
    return tests;
  };
  return (finding: ReviewFinding) => {
    passed ??= read();
    if (!passed.size) return false;
    const marker = finding.text.match(/\br\d+\s+core\s*[①-⑳\d]+/i)?.[0];
    const names = [finding.scene, finding.text, marker && `#${pr} ${marker}`]
      .filter((s): s is string => typeof s === 'string' && !!s.trim())
      .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!names.length) return false;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${names.join('|')})(?![\\p{L}\\p{N}_-])`, 'u');
    const namesFinding = (text: string) => {
      const namedPr = text.match(/#(\d+)\s+r\d+\s+core/i)?.[1];
      return (!namedPr || namedPr === String(pr)) && pattern.test(text);
    };
    for (const titles of passed.values()) if (titles.some(namesFinding)) return true;

    // An unnamed regression must have been added by the PR commit naming this finding.
    if (!repo || !receipt?.base || ![head, receipt.base].every(sha => /^[a-f0-9]{40}$/.test(sha))) return false;
    if (!commits) {
      const log = gitAt(repo)(['--literal-pathspecs', 'log', '--no-merges', '--no-renames', '--format=%x00%B%x00',
        '-p', '-U0', `${receipt.base}..${head}`, '--', ...passed.keys()]);
      commits = log.status === 0 ? log.stdout.split('\0') : [];
    }
    for (let i = 1; i < commits.length; i += 2) {
      if (!namesFinding(commits[i]!)) continue;
      let titles: string[] | undefined;
      for (const line of commits[i + 1]!.split('\n')) {
        if (line.startsWith('diff --git ')) titles = undefined; // r1b should-3: each file of the diff starts with no titles
        if (line.startsWith('+++ b/')) titles = passed.get(line.slice('+++ b/'.length));
        const title = line.match(/^\+\s*(?:test|it)\(\s*(['"`])(.+?)\1\s*,/)?.[2];
        if (title && titles?.some(t => t === title || t.endsWith(` > ${title}`))) return true;
      }
    }
    return false;
  };
}

/** JUDGE-REVIEW-CORE-POSTLAND-NEVER-CLEAR (12-13): the contract's review_core slot reads the CORE axis of a general review only.
 *  A general (non security-4) review never writes `securityClear` — pr-reviewer tells it «Omit securityClear (the security-4 check
 *  is post-land)» — so the ledger's disposition (coreProofSettled: coreClear ∧ securityClear) is `author-card` for every one of
 *  them (12-12~13: 694 of 694 results) and review_core never settled. Core clear here = no security finding ⊕ no open core
 *  finding ⊕ every fixed core finding has a passing scene, focused pin or bound follow-up scene ⊕ (coreClear written, or a shipping verdict PASS/WARN). The security slot
 *  stays its own check (securityClear below · post-land advisory in the judge). */
export function generalReviewCoreClear(entry: ReviewStageEntry, passes?: ScenePass, pinned?: (finding: ReviewFinding) => boolean, covers?: CoverEvidence): boolean {
  if (entry.scope === 'security-4' || entry.securityFindings.length || entry.must.length) return false;
  if (!entry.findings) return entry.disposition === 'clear';
  if (entry.invalidFindings || openCore(entry).length || entry.findings.some(isUnfinished)) return false;
  const fixedCore = entry.findings.filter(f => f.class === 'core');
  if (!fixedCore.every(f => f.fixed === true && (pinned?.(f) === true || (!!f.scene && passes?.(f.scene) === true) || coveredCore(entry, f, covers)))) return false;
  return entry.coreClear === true || ['pass', 'warn'].includes((entry.verdict ?? '').toLowerCase());
}

/** The review ledger rotates at 10 MB (review.jsonl → .1 → .2 · ~4 days under load): a PR reviewed before the last rotation has no
 *  entry in review.jsonl and its review_core could never settle. The rotated generations are read only for a subject the live file
 *  does not carry (a subject the live file has is complete there) · one projection per file version (mtime ⊕ size). */
const ROTATED_GENERATIONS = 2;
const rotatedMemo = new Map<string, { key: string; projection: ReviewLedgerProjection }>();
function rotatedProjection(path: string): ReviewLedgerProjection | null {
  if (!existsSync(path)) return null;
  try {
    const st = statSync(path);
    const key = `${st.ino}:${st.ctimeMs}:${st.size}`;
    const hit = rotatedMemo.get(path);
    if (hit?.key === key) return hit.projection;
    const rows: StageRow[] = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as StageRow;
        if (row && row.stage === REVIEW_STAGE && typeof row.subject === 'string') rows.push(row);
      } catch { /* a torn line in an archived generation is skipped — the live file stays strict */ }
    }
    const projection = projectReviewLedger(rows);
    rotatedMemo.set(path, { key, projection });
    return projection;
  } catch { return null; }
}

function projectionFor(stateRoot: string, live: ReviewLedgerProjection, subject: string): ReviewLedgerProjection {
  if (live.entries.has(subject)) return live;
  const path = stageLedgerPath(stateRoot, REVIEW_STAGE);
  for (let generation = 1; generation <= ROTATED_GENERATIONS; generation++) {
    const rotated = rotatedProjection(`${path}.${generation}`);
    if (rotated?.entries.has(subject)) return rotated;
  }
  return live;
}

export function contractReviewEvidence(stateRoot: string, pr: number, head: string, receipt?: PregateReceipt | null, repo?: string, covers?: CoverEvidence): LandedReviewEvidence {
  const read = reviewFacts(stateRoot, pr);
  if ('error' in read) return { reviewCoreClear: false, securityClear: false, error: read.error };
  return evidenceFrom(stateRoot, read.projection, pr, head, receipt, repo, covers);
}

function evidenceFrom(stateRoot: string, live: ReviewLedgerProjection, pr: number, head: string, receipt?: PregateReceipt | null, repo?: string, covers?: CoverEvidence, ruling: EdgeRuling | null = null) {
  const projection = projectionFor(stateRoot, live, reviewSubject(pr, head));
  const review = readJudgeReview(projection, pr, head);
  const written = projection.entries.get(reviewSubject(pr, head)), entry = written && afterRepairs(stateRoot, pr, head, written);
  const accepted = readLandReview(projection, pr, head);
  const finished = !!entry?.reviewed && !entry.failed && !entry.overload &&
    (entry.state === 'result' || entry.state === 'consumed');
  const { clear, ruled } = entry && review && finished && entry.scope !== 'security-4' && accepted
    ? ruledClear(entry, ruling, e => !e.must.length && !e.findings?.some(isUnfinished)
      && (review.disposition === 'clear' || generalReviewCoreClear(e, reviewScenePass(pr, head), findingPin(stateRoot, pr, head, receipt, repo), covers)))
    : { clear: false, ruled: undefined };
  return {
    reviewCoreClear: clear, ...(ruled ? { reviewEdgeRuled: ruled } : {}),
    securityClear: !!accepted && finished && entry.securityReviewed === true && !entry.securityFindings.length &&
      !!entry.verdict && loadJudgeStandards().security4.clearVerdicts.includes(entry.verdict.toLowerCase()),
  };
}

/**
 * JUDGE-LANDED-HEAD-REVIEW-CARRY (0.4.18 P0 · 12-17 실측: 착지-노랑 Windows 17칸 «missing r1 core review clear» · 보드 전체 65)
 * S: the judge reads review_core at the PR's LANDED head only. The land train lands a merge-only head on a carried review
 *    (receipt identity · reviewCarry oldHead), so 9 of 17 Windows PRs landed at a head no review names — review_core never settles.
 *    The other 8: every core finding was fixed, but the scene the reviewer named is registered nowhere, so «fixed core + scene pass»
 *    can never hold and the cell waits forever without saying why.
 * C: «which head was reviewed» was used as «which change was reviewed» — the land side already knows better (#47394 receipt identity).
 * Q: when does a review of an older head stand for the landed head, and what does the judge say when it cannot?
 * A: ① a finished review AT the landed head always wins (a fresh review supersedes a carry). ② none there → the newest finished
 *    review of an older head whose change the identity door calls the same (patch-id · own change lines · merge-only own-content)
 *    stands for it — `reviewCarriedFrom` names it. Unmeasured = no carry (fail closed) · `reviewCarryWhy` says why. ③ review_core
 *    still unclear on a review whose fixed core findings name no registered scene → `reviewSceneAbsent` lists them, so the refusal
 *    asks for the scene (or a fresh review of the landed head) instead of waiting.
 * 세 얼굴: 관측 = the PR fact's reviewCarriedFrom / reviewCarryWhy / reviewSceneAbsent (on the refusal line · the door fingerprint) ·
 *          판단 근거 = review ledger ⊕ receipt identity policy (land-review-hold.yaml identity.carry.review_clear) ·
 *          수복과 인계 = carried → the cell signs on the next tick · absent scene → «장면 부재» on the refusal (supply request).
 */
export interface LandedReviewDeps {
  readonly supplies?: readonly SceneCover[];
  /** The same-head pregate receipt of a head (focused pin) · absent = no pin. */
  readonly receipt?: (head: string) => PregateReceipt | null | undefined;
  readonly repo?: string;
  /** The receipt identity door (`carries('review-clear', old, new)`) · absent = no carry (the old behaviour). */
  readonly carries?: (oldHead: string, newHead: string) => IdentityMatch;
  /** Is this bare scene id registered on main? · absent = not checked (no scene-absent line). */
  readonly sceneRegistered?: (scene: string) => boolean;
  /** DIRECTOR's ruling for the landed head · absent = the decision rows of the OP seat. */
  readonly ruling?: (pr: number, head: string) => EdgeRuling | null;
}

export interface LandedReviewEvidence {
  readonly reviewCoreClear: boolean;
  readonly securityClear: boolean;
  readonly error?: string;
  /** The older head whose review stands for the landed head (identity-equal change). */
  readonly reviewCarriedFrom?: string;
  readonly reviewCarryVia?: string;
  /** Why no review stands for the landed head (none at it · none carried). */
  readonly reviewCarryWhy?: string;
  /** Fixed core findings whose named scene is registered nowhere («(none)» = the finding named no scene). */
  readonly reviewSceneAbsent?: readonly string[];
  /** Findings that DIRECTOR's rows closed (JUDGE-READS-EDGE-RULING). */
  readonly reviewEdgeRuled?: ReviewRuled;
  /** The landed head's review was read from its saved review file (no stage-ledger row). */
  readonly reviewFromSavedFile?: boolean;
}

function savedRow(stateRoot: string, pr: number, head: string): Record<string, unknown> {
  const lines = readFileSync(join(stateRoot, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), 'utf8').trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]!);
}

/** Only the reviewer's FIXED row can supply a missing scene binding. A generic PASS cannot. */
export function coverEvidence(stateRoot: string, supplies: readonly SceneCover[],
  summaries?: readonly SimSummaryIn[], sourceAt?: SceneSourceAt): CoverEvidence {
  return {
    supplies,
    passes(c) {
      const runs = (summaries ??= readSimSummaries()).filter(s => s.summary.sourceHead === c.head
        && s.summary.schema === 'sim-world.summary/1' && s.summary.runId === s.runId);
      return reviewScenePass(c.pr, c.head, runs, undefined, sourceAt, true)(c.scene);
    },
    deltaClear(c, finding) {
      const row = savedRow(stateRoot, c.pr, c.head);
      if (row.pr !== c.pr || row.headCommit !== c.head || row.reviewed !== true || row.invalid || row.reviewScope === 'security-4'
        || !acceptReviewRecord({ model: row.model, respondedModel: row.respondedModel }).ok
        || row.deltaOutcome !== 'reviewed' || row.deltaAssessmentInvalid || row.invalidFindings
        || row.verdict !== 'pass' || !Array.isArray(row.mustFix) || row.mustFix.length || row.deltaUnassessed
        || (row.securityFindings !== undefined && (!Array.isArray(row.securityFindings) || row.securityFindings.length))
        || !Array.isArray(row.deltaFindings)) return false;
      const matches = row.deltaFindings.filter(d => d?.finding === `#${c.target} ${finding.text}` || d?.finding === `covers #${c.target} ${finding.text}`);
      return matches.length === 1 && matches[0].status === 'fixed' && typeof matches[0].evidence === 'string'
        && scenesNamed(matches[0].evidence, new Map([[c.scene, '']])).length === 1;
    },
  };
}

/** The saved review of exactly `head` (review-results/pr-<pr>-<head12>.json · its last record) as a stage entry the core rule reads ·
 *  null = none · not reviewed · invalid · another head · a verdict that is not a review (the waiver files are other names). */
export function savedReviewAt(stateRoot: string, pr: number, head: string): ReviewStageEntry | null {
  try {
    const j = savedRow(stateRoot, pr, head);
    if (j.reviewed !== true || j.invalid === true || j.headCommit !== head || typeof j.verdict !== 'string') return null;
    const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(x => (typeof x === 'string' ? x : JSON.stringify(x))) : []);
    return {
      subject: reviewSubject(pr, head), pr, head, state: 'result', reviewed: true, failed: false, overload: false, scope: null,
      verdict: j.verdict, disposition: null, must: strs(j.mustFix), securityFindings: strs(j.securityFindings),
      ...(Array.isArray(j.findings) ? { findings: j.findings as ReviewFinding[] } : {}),
      ...(j.coreClear === true ? { coreClear: true } : {}), ...(typeof j.at === 'string' ? { finishedAt: j.at } : {}),
    } as unknown as ReviewStageEntry;
  } catch { return null; }
}

const finishedEntry = (e: ReviewStageEntry | undefined): e is ReviewStageEntry =>
  !!e?.reviewed && !e.failed && !e.overload && (e.state === 'result' || e.state === 'consumed');

const history = new WeakMap<ReviewLedgerProjection, Map<number, ReviewStageEntry[]>>();
function entriesOf(proj: ReviewLedgerProjection, pr: number) {
  let buckets = history.get(proj);
  if (!buckets) {
    buckets = new Map();
    for (const entry of proj.entries.values()) {
      const entries = buckets.get(entry.pr) ?? [];
      entries.push(entry);
      buckets.set(entry.pr, entries);
    }
    history.set(proj, buckets);
  }
  return buckets.get(pr) ?? [];
}

/** Every finished review entry of `pr` across the live ledger and its rotated generations, newest first. */
function finishedEntriesOf(stateRoot: string, live: ReviewLedgerProjection, pr: number): ReviewStageEntry[] {
  const path = stageLedgerPath(stateRoot, REVIEW_STAGE);
  const out = new Map<string, ReviewStageEntry>();
  const gens = [live, ...Array.from({ length: ROTATED_GENERATIONS }, (_, i) => rotatedProjection(`${path}.${i + 1}`))];
  for (const proj of gens) {
    if (!proj) continue;
    for (const e of entriesOf(proj, pr)) if (!out.has(e.subject) && finishedEntry(e)) out.set(e.subject, e);
  }
  const at = (e: ReviewStageEntry) => Date.parse(e.finishedAt ?? e.updatedAt ?? '') || 0;
  return [...out.values()].sort((a, b) => at(b) - at(a));
}

function sceneAbsent(entry: ReviewStageEntry | undefined, registered: ((scene: string) => boolean) | undefined): string[] {
  if (!entry?.findings || !registered) return [];
  return entry.findings.filter(f => f.class === 'core' && f.fixed === true && (!f.scene || !registered(f.scene)))
    .map(f => f.scene || '(none)');
}

export function contractReviewAtLanded(stateRoot: string, pr: number, landedHead: string, deps: LandedReviewDeps = {}): LandedReviewEvidence {
  const head = landedHead.trim().toLowerCase();
  const covers = deps.supplies?.length ? coverEvidence(stateRoot, deps.supplies) : undefined;
  const read = reviewFacts(stateRoot, pr);
  if ('error' in read) return { reviewCoreClear: false, securityClear: false, error: read.error };
  const live = read.projection, ruling = (deps.ruling ?? edgeRuling)(pr, head);
  const direct = evidenceFrom(stateRoot, live, pr, head, deps.receipt?.(head), deps.repo, covers, ruling);
  const atLanded = projectionFor(stateRoot, live, reviewSubject(pr, head)).entries.get(reviewSubject(pr, head));
  const absent = (e: ReviewStageEntry | undefined, clear: boolean) => {
    const a = clear ? [] : sceneAbsent(e, deps.sceneRegistered);
    return a.length ? { reviewSceneAbsent: a } : {};
  };
  // ① a finished review of the landed head itself always decides (a fresh review supersedes any carry)
  if (finishedEntry(atLanded)) return { ...direct, ...absent(atLanded, direct.reviewCoreClear) };
  // ①' the landed head was reviewed but the result reached only the saved review file (review-results/pr-<pr>-<head12>.json — the
  //    file the land graph reads), never the stage ledger (12-17 실측: #46890 #46982 #46950 #46887 #46894 #46926 — explicit native
  //    reviews of the landed head, WARN · must 0 · core 0, ledger rows 0). The same core rule reads it; a waiver file never counts.
  const saved = savedReviewAt(stateRoot, pr, head);
  if (saved) {
    const { clear, ruled } = ruledClear(afterRepairs(stateRoot, pr, head, saved), ruling,
      e => generalReviewCoreClear(e, reviewScenePass(pr, head), findingPin(stateRoot, pr, head, deps.receipt?.(head), deps.repo), covers));
    return { reviewCoreClear: clear, securityClear: direct.securityClear, reviewFromSavedFile: true, ...(ruled ? { reviewEdgeRuled: ruled } : {}), ...absent(saved, clear) };
  }
  const older = finishedEntriesOf(stateRoot, live, pr).filter(e => e.head !== head);
  if (!older.length) return { ...direct, reviewCarryWhy: 'no finished review of this PR' };
  if (!deps.carries) return { ...direct, reviewCarryWhy: 'no review at the landed head (carry not wired)' };
  const why: string[] = [];
  for (const e of older) {
    let m: IdentityMatch;
    try { m = deps.carries(e.head, head); } catch (err) { m = { same: false, unmeasured: true, reason: `identity error: ${String(err).slice(0, 80)}` }; }
    if (!m.same) { why.push(`${e.head.slice(0, 12)}: ${m.unmeasured ? 'unmeasured — ' : ''}${m.reason}`); continue; }
    const carried = evidenceFrom(stateRoot, live, pr, e.head, deps.receipt?.(e.head), deps.repo, covers, ruling);
    // The review-clear door covers review_core. Security evidence stays bound to the landed head.
    return { ...direct, reviewCoreClear: carried.reviewCoreClear, reviewCarriedFrom: e.head, reviewCarryVia: m.via, ...(carried.reviewEdgeRuled ? { reviewEdgeRuled: carried.reviewEdgeRuled } : {}), ...absent(e, carried.reviewCoreClear) };
  }
  return { ...direct, reviewCarryWhy: `no review at the landed head · not carried: ${why.slice(0, 3).join(' · ')}` };
}

/** JUDGE-LANDED-HEAD-REVIEW-CARRY (#47453 r1 must): the judge's review carry door for a repo — ONE identity door per tick (its memo
 *  and disk store are shared) whose missing-head fetch names the PR being judged NOW (`pull/<pr>/head` of the call · never the PR
 *  the door was first built for). `opts.store` = false skips the shared disk store (scenes). */
export function reviewCarryDoor(repo: string, stateRoot: string, opts: { readonly policy?: () => ReceiptIdentityPolicy; readonly store?: boolean } = {}):
  (pr: number, oldHead: string, newHead: string) => IdentityMatch {
  const git = gitAt(repo);
  let current = 0;
  const door = createReceiptIdentity({ git, policy: opts.policy ?? loadReceiptIdentityPolicy,
    ...(opts.store === false ? {} : { store: sharedIdentityStore(stateRoot) }),
    ensure: (h) => { if (current > 0 && git(['cat-file', '-e', `${h}^{commit}`]).status !== 0) git(['fetch', '-q', 'origin', `pull/${current}/head`]); } });
  return (pr, oldHead, newHead) => { current = pr; try { return door.carries('review-clear', oldHead, newHead); } finally { current = 0; } };
}
