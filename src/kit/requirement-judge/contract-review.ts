import { rowsLeft } from './cell-review-rows.js';
import type { EdgeHole } from '../cell-proof/index.js';
import { cellReviewScope, cellPromiseHash, cellReviewPersonRead } from './cell-review-scope.js';
import type { CollectorDeps } from '../../judge-butler/collector.js';
import type { PrFacts } from '../../judge-butler/done-when.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { readSimSummaries, scenesNamed, type SceneSourceAt, type SimSummaryIn } from './sim-evidence.js';
import { findingProven, findingRepaired } from './finding-proof.js';
import { edgeRuling, type EdgeRuling } from './edge-ruling.js';
import type { MarkedEdges } from './marked-edge.js';
import { firstRoundAt, type FirstRoundClosed } from './first-round.js';
import { reviewFacts } from './review-index.js';
import { namedSceneGreen } from '../cell-proof/named-scene.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { measureCellCode, patiently } from '../../agent-substrate/cell-review-code.js';
import { checkCellReview, type CellReviewRecord } from '../../agent-substrate/cell-review-record.js';
import type { GoalContract } from '../goal-contract/index.js';
import { sensitiveWords } from '../goal-contract/sensitive-words.js';
import { indexLandLedger } from '../../land-graph/ledger-index.js';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import type { PregateReceipt } from '../receipt/index.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy, sharedIdentityStore, type IdentityMatch, type ReceiptIdentityPolicy } from '../receipt-identity/index.js';
import { localFocusedRaw, parseFocused } from '../../land-graph/receipt-evidence.js';
import { acceptReviewRecord } from '../resource-facts/index.js';
import { loadJudgeStandards } from '../judge-standards/index.js';
import { SECURITY4, readReviewProof, coveredCore, type CoverEvidence, type SceneCover, cellHoldMark, WEAK_PROOF_MARK, isUnfinished, openCore, reviewScenePass, type ReviewFinding, type ScenePass } from '../review-loop/proof.js';
import { stageLedgerPath, type StageRow } from '../stage-ledger/index.js';
import {
  projectReviewLedger, readJudgeReview, readLandReview, REVIEW_STAGE, reviewSubject,
  type ReviewLedgerProjection, type ReviewStageEntry,
} from '../stage-ledger/review.js';

/** Judge-only cell review. Absence leaves PR reviews authoritative; unreadable inputs defer this cell for one tick.
 * A known block survives measurement failure. The tick records the reason without caching a transient refusal. */
export function judgeCellReview(input: { stateRoot: string; repo: string; main: string | null; cell: string; row: CellReviewRow; history: CellReviewHistory; /** an ordinary cell with an accepted scene proof: the time of the proof */ provenAt?: string }): { clear: boolean; blocking: boolean; deferred?: boolean; reasons: string[]; /** broken edge and test-event rows that a signature leaves at the cell (cell-review-rows.ts) */ left?: readonly EdgeHole[] } | null {
  if (!/^[A-Za-z0-9_-]+$/u.test(input.cell)) return null;
  const directory = join(input.stateRoot, 'review-results');
  let files: string[];
  try { files = readdirSync(directory).filter(f => f.replace(/-[0-9a-f]{12}\.json$/iu, '') === `cell-${input.cell}` && /^cell-[A-Za-z0-9_-]+-[0-9a-f]{12}\.json$/iu.test(f)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return { clear: false, blocking: false, deferred: true, reasons: [`cell review directory unreadable: ${String(error)}`] };
  }
  if (!files.length) return null;
  let blocking = false;
  try {
    files.sort((a, b) => statSync(join(directory, b)).mtimeMs - statSync(join(directory, a)).mtimeMs || b.localeCompare(a));
    const record = JSON.parse(readFileSync(join(directory, files[0]!), 'utf8')) as CellReviewRecord & { reviewedAt?: number };
    if (!Array.isArray(record.landings) || !Array.isArray(record.oldFindings) || !Array.isArray(record.newCoreFindings) ||
      record.oldFindings.some(f => !f || typeof f.id !== 'string' || !f.answer || typeof f.answer !== 'object') ||
      record.landings.some(l => !l || !Number.isSafeInteger(l.pr) || typeof l.landing !== 'string') ||
      typeof record.cell !== 'string' || typeof record.rowsHash !== 'string' || typeof record.codeHash !== 'string' ||
      typeof record.reviewer !== 'string' || typeof record.reviewed !== 'boolean' || !['pass', 'warn', 'fail'].includes(record.verdict) ||
      record.newCoreFindings.some(f => typeof f !== 'string') ||
      typeof record.mainCommit !== 'string' || !files[0]!.endsWith(`-${record.mainCommit.slice(0, 12)}.json`)) throw new Error('invalid cell review record');
    if (!Array.isArray(record.rowAnswers)) return { clear: false, blocking: false, reasons: ['completion row answers missing; review must be asked again'] };
    // A review that never ran (the cell is outside the scope) found nothing, so it blocks nothing.
    blocking = record.reviewed === true && (record.verdict === 'fail' || record.newCoreFindings.length > 0 || record.oldFindings.some(f => f.answer.status === 'still there')
      || record.rowAnswers.some(r => r?.status === 'broken'));
    if (!input.main) return { clear: false, blocking, deferred: !blocking, reasons: ['main commit unavailable'] };
    const measured = measureCellReviewInput(input.cell, input.main, input.repo, input.stateRoot, { row: input.row, history: input.history });
    const scope = cellReviewScope({ ...measured.scopeInput, source: 'judge', stage: 'read', securityKind: record.securityKind, personRead: cellReviewPersonRead(input.repo, input.cell) });
    // A cell outside the scope gains nothing from its record; the pull request reviews stay authoritative.
    if (!scope.eligible) return { clear: false, blocking, reasons: scope.reasons };
    const result = checkCellReview(record, { ...measured, oldFindingIds: measured.oldFindings.map(f => f.id) });
    const rows = blocking && input.provenAt && input.row.contract ? rowsLeft({ record, contract: input.row.contract, rowsHash: measured.rowsHash, codeHash: measured.codeHash, provenAt: input.provenAt, reviewedAt: record.reviewedAt ?? statSync(join(directory, files[0]!)).mtimeMs }) : null;
    if (rows?.ask) return { ...result, blocking, reasons: [rows.ask, ...result.reasons] };
    if (rows && !rows.blocking) { const reasons = result.reasons.filter(r => !r.startsWith('broken row ')); return { clear: !reasons.length, blocking: false, reasons, left: rows.left }; }
    return { ...result, blocking };
  } catch (error) { return { clear: false, blocking, deferred: !blocking, reasons: [`cell review unmeasured: ${String(error)}`] }; }
}

/** A fixed core finding is proven by a named regression at the head, or by a recorded finding proof (JUDGE-FINDING-PROOF-LINK). */
function findingPin(stateRoot: string, pr: number, head: string, receipt?: PregateReceipt | null, repo?: string) {
  const pinned = focusedPin(stateRoot, pr, head, receipt, repo), proven = findingProven(stateRoot, pr, head);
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

export interface ReviewCellScope {
  readonly asked: string;
  readonly cells: readonly { readonly id: string; readonly evidence?: string; readonly scenes: readonly string[] }[];
}

/** A weak proof belongs elsewhere only when the board identifies exactly one owner of its scene for this PR. */
function scopeReview(entry: ReviewStageEntry, pr: number, scope?: ReviewCellScope): { entry: ReviewStageEntry; left: string[] } {
  if (!scope || entry.scope === 'security-4' || entry.securityFindings.length || entry.invalidFindings || entry.findings?.some(securityKind)) return { entry, left: [] };
  const asked = scope.cells.find(c => c.id === scope.asked);
  if (!asked) return { entry, left: [] };
  const names = [asked.id, ...asked.scenes];
  const left: string[] = [];
  const removed = (entry.findings ?? []).filter(f => {
    if (!isUnfinished(f) || !f.text.trimStart().startsWith('증명 부족:') || !f.scene || names.some(n => n && f.text.includes(n))) return false;
    const owners = scope.cells.filter(c => (c.id === f.scene || c.scenes.includes(f.scene!)) && new RegExp(`(?:^|[^0-9])#${pr}(?![0-9])`, 'u').test(c.evidence ?? ''));
    if (owners.length !== 1 || owners[0]!.id === scope.asked) return false;
    left.push(`${f.text} — left to ${owners[0]!.id}`);
    return true;
  });
  if (!removed.length) return { entry, left };
  const texts = new Set(removed.map(f => f.text));
  const findings = (entry.findings ?? []).filter(f => !removed.includes(f));
  const must = entry.must.filter(t => !texts.has(t));
  return { entry: { ...entry, findings, must }, left };
}

/** Re-evaluate the cached PR-wide review for a particular board cell, never clearing on an unreadable review. */
export function scopeFactsForCell(facts: Map<number, PrFacts>, asked: string, rows: readonly ChecklistItem[], review?: CollectorDeps['contractReview']): Map<number, PrFacts> {
  const board = rows.map(row => ({ id: row.id, evidence: row.evidence,
    scenes: row.contract ? [...row.contract.core, ...row.contract.edges, ...(row.contract.universe ?? [])]
      .filter(r => r.proof.kind === 'sim').map(r => r.proof.ref) : [] }));
  for (const [pr, fact] of facts) {
    if (fact.reviewCoreClear || !fact.landedHead || fact.carried || !review) continue;
    try {
      const scoped = review(pr, fact.landedHead, undefined, { asked, cells: board });
      if (scoped.reviewCoreClear && scoped.reviewLeft?.length) facts.set(pr, { ...fact, reviewCoreClear: true, reviewLeft: scoped.reviewLeft });
    } catch { /* A failed scoped read never clears the PR-wide review. */ }
  }
  return facts;
}

/** What closed the findings of a landed head: `count` edge cases (EDGE row) · `fixed` findings the reviewer of that head answered «fixed»
 *  whose proof DIRECTOR read himself (PROOF-OK row) · `weak` findings about a weak proof that a scene named in that row answers. */
export interface ReviewRuled { readonly count: number; readonly at: string; readonly fixed?: { readonly count: number; readonly at: string }; readonly weak?: { readonly count: number; readonly at: string; readonly scenes: readonly string[] } }

/** WEAK-PROOF-CLOSED-BY-NAMED-SCENE: «the proof is weak» is answered by a better proof, not by a word. DIRECTOR's PROOF-OK row closes it when the
 *  row names a scene and each scene named there is measured green on a main with this landing. «The new work is unfinished» stays. */
function afterNamedScene(entry: ReviewStageEntry, ruling: EdgeRuling | null, green: (scene: string) => boolean): { entry: ReviewStageEntry; weak?: ReviewRuled['weak'] } {
  const all = entry.findings ?? [], weak = all.filter(f => f.fixed !== true && cellHoldMark(f.text) === WEAK_PROOF_MARK);
  if (!ruling?.scenes?.length || !weak.length || entry.scope === 'security-4' || entry.securityFindings.length || entry.invalidFindings || all.some(securityKind)
    || !(Date.parse(entry.finishedAt ?? '') <= Date.parse(ruling.provenAt)) || !ruling.scenes.every(green)) return { entry };
  const closed = new Set(weak.map(f => f.text)), must = entry.must.filter(text => !closed.has(text)), findings = all.filter(f => !weak.includes(f));
  const done = !must.length && !findings.some(f => f.class === 'core' && f.fixed !== true);
  return { entry: { ...entry, must, findings, ...(done ? { coreClear: true as const } : {}) }, weak: { count: weak.length, at: ruling.provenAt, scenes: ruling.scenes } };
}

/** The core answer with DIRECTOR's rows. A finding that is still open closes by EDGE and PROOF-OK, so one that the reviewer already answered
 *  «fixed» must not need more: when only its scene name is missing, PROOF-OK closes it (12-23: 44 cells had nothing else left). Not when any
 *  finding is still open, touches security, or says the new work is unfinished or its proof weak. */
function ruledClear(reviewed: ReviewStageEntry, ruling: EdgeRuling | null, clearOf: (entry: ReviewStageEntry) => boolean, green: (scene: string) => boolean): { clear: boolean; ruled?: ReviewRuled; open?: readonly string[]; marked?: MarkedEdges } {
  const named = afterNamedScene(reviewed, ruling, green), plain = edgesClear(named.entry, ruling, clearOf), marked = plain.clear ? undefined : markedByRow(named.entry, ruling);
  const without = marked && edgesClear(marked.entry, ruling, clearOf), said = without?.clear ? { ...plain, ruled: without.ruled, marked: marked!.edges } : plain;
  return named.weak && (said.clear || said.marked) ? { ...said, ruled: { count: 0, at: named.weak.at, ...said.ruled, weak: named.weak } } : said;
}

/** EDGE-ROW-CLOSES-MARKED-EDGE: the review without its marked edge findings, when DIRECTOR's EDGE row for this head came after it. The answer stays
 *  «not clear» for the pull request; whether it frees a cell depends on what the cell is about (marked-edge.ts reviewHolds). */
function markedByRow(entry: ReviewStageEntry, ruling: EdgeRuling | null): { entry: ReviewStageEntry; edges: MarkedEdges } | undefined {
  const all = entry.findings ?? [], edges = all.filter(f => f.class === 'edge' && isUnfinished(f));
  if (!edges.length || !ruling?.at || entry.scope === 'security-4' || entry.securityFindings.length || entry.invalidFindings || all.some(securityKind)
    || !(Date.parse(entry.finishedAt ?? '') <= Date.parse(ruling.at))) return undefined;
  const texts = new Set(edges.map(f => f.text));
  return { entry: { ...entry, must: entry.must.filter(text => !texts.has(text)), findings: all.filter(f => !edges.includes(f)) }, edges: { at: ruling.at, findings: [...texts] } };
}

function edgesClear(written: ReviewStageEntry, ruling: EdgeRuling | null, clearOf: (entry: ReviewStageEntry) => boolean): { clear: boolean; ruled?: ReviewRuled; open?: readonly string[]; marked?: MarkedEdges } {
  const { entry, ruled } = afterRuling(written, ruling);
  if (clearOf(entry)) return { clear: true, ...(ruled ? { ruled } : {}) };
  const all = entry.findings ?? [], fixed = all.filter(f => f.class === 'core' && f.fixed === true);
  if (!ruling || !fixed.length || entry.must.length || openCore(entry).length || !(Date.parse(entry.finishedAt ?? '') <= Date.parse(ruling.provenAt))
    || entry.securityFindings.length || all.some(f => securityKind(f) || cellHoldMark(f.text))) return { clear: false, ...openAlone(entry, clearOf) };
  if (!clearOf({ ...entry, findings: all.filter(f => !fixed.includes(f)) })) return { clear: false, ...openAlone(entry, clearOf) };
  return { clear: true, ruled: { count: ruled?.count ?? 0, at: ruled?.at ?? ruling.provenAt, fixed: { count: fixed.length, at: ruling.provenAt } } };
}

/** EARLIER-FINDING-GONE-FROM-MAIN: the findings that alone keep this review from being clear, in its own words. Nothing is named when anything
 *  else holds it: a security finding, a review that cannot be read, or a verdict that no finding explains. */
function openAlone(entry: ReviewStageEntry, clearOf: (entry: ReviewStageEntry) => boolean): { open?: readonly string[] } {
  if (entry.scope === 'security-4' || entry.securityFindings.length || entry.invalidFindings) return {};
  const without = (findings: readonly ReviewFinding[]): ReviewStageEntry => ({ ...entry, must: [], findings: [...findings], coreClear: true });
  const all = entry.findings ?? [], held = all.filter(f => (f.class === 'core' || isUnfinished(f)) && !(f.fixed === true && clearOf(without([f]))));
  const open = [...new Set([...entry.must, ...held.map(f => f.text)])];
  return open.length && !held.some(securityKind) && clearOf(without(all.filter(f => !held.includes(f)))) ? { open } : {};
}

/** Only a Bun pass row in a listed file counts. The receipt's exit alone also covers skipped tests. */
function focusedPin(stateRoot: string, pr: number, head: string, receipt?: PregateReceipt | null, repo?: string) {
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
      const paths = [...passed.keys()];
      const key = JSON.stringify([repo, receipt.base, head, paths]);
      const dir = join(stateRoot, 'judge-history');
      const file = join(dir, `${createHash('sha256').update(key).digest('hex')}.json`);
      let text: string | undefined;
      try {
        const saved = JSON.parse(readFileSync(file, 'utf8')) as { key?: string; text?: unknown };
        if (saved.key === key && typeof saved.text === 'string') text = saved.text;
      } catch { /* missing or unreadable cache: ask git */ }
      if (text === undefined) {
        const log = gitAt(repo)(['--literal-pathspecs', 'log', '--no-merges', '--no-renames', '--format=%x00%B%x00',
          '-p', '-U0', `${receipt.base}..${head}`, '--', ...paths]);
        if (log.status === 0) {
          text = log.stdout;
          const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
          try { mkdirSync(dir, { recursive: true }); writeFileSync(tmp, JSON.stringify({ key, text })); renameSync(tmp, file); }
          catch { try { rmSync(tmp, { force: true }); } catch { /* cache only */ } }
        }
      }
      commits = text?.split('\0') ?? [];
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

function evidenceFrom(stateRoot: string, live: ReviewLedgerProjection, pr: number, head: string, receipt?: PregateReceipt | null, repo?: string, covers?: CoverEvidence, ruling: EdgeRuling | null = null, scope?: ReviewCellScope, green: (scene: string) => boolean = () => false) {
  const projection = projectionFor(stateRoot, live, reviewSubject(pr, head));
  const review = readJudgeReview(projection, pr, head);
  const written = projection.entries.get(reviewSubject(pr, head));
  const scoped = written && scopeReview(afterRepairs(stateRoot, pr, head, written), pr, scope);
  const entry = scoped?.entry;
  const accepted = readLandReview(projection, pr, head);
  const finished = !!entry?.reviewed && !entry.failed && !entry.overload &&
    (entry.state === 'result' || entry.state === 'consumed');
  const { clear, ruled, open, marked } = entry && review && finished && entry.scope !== 'security-4' && accepted
    ? ruledClear(entry, ruling, e => !e.must.length && !e.findings?.some(isUnfinished)
      && (review.disposition === 'clear' || generalReviewCoreClear(e, reviewScenePass(pr, head), findingPin(stateRoot, pr, head, receipt, repo), covers)), green)
    : { clear: false, ruled: undefined, open: undefined, marked: undefined };
  return {
    reviewCoreClear: clear, ...(marked ? { reviewMarkedEdges: marked } : {}), ...(open ? { reviewOpenCore: open } : {}), ...(ruled ? { reviewEdgeRuled: ruled } : {}), ...(scoped?.left.length ? { reviewLeft: scoped.left } : {}),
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
  readonly cellScope?: ReviewCellScope;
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
  /** Is this scene measured green on a main with the landing of this PR? · absent = the sealed scene proofs of headquarters. */
  readonly sceneGreen?: (pr: number, scene: string) => boolean;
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
  /** The findings that alone keep the review from being clear (EARLIER-FINDING-GONE-FROM-MAIN). */
  readonly reviewOpenCore?: readonly string[];
  readonly reviewLeft?: readonly string[];
  /** Findings that DIRECTOR's rows closed (JUDGE-READS-EDGE-RULING). */
  readonly reviewEdgeRuled?: ReviewRuled;
  /** Marked edge findings that only an ordinary cell may leave to a follow-up (EDGE-ROW-CLOSES-MARKED-EDGE). */
  readonly reviewMarkedEdges?: MarkedEdges;
  /** Not clear by its findings, but every core of the first round is recorded as closed at this head: an ordinary cell is free (FIRST-ROUND-CLOSED-COUNTS). */
  readonly reviewFirstRound?: FirstRoundClosed;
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
  const said = landedReview(stateRoot, pr, landedHead, deps); if (said.reviewCoreClear) return said;
  const first = firstRoundAt(stateRoot, pr, landedHead.trim().toLowerCase(), deps.repo);
  return first ? { ...said, reviewFirstRound: first } : said;
}

function landedReview(stateRoot: string, pr: number, landedHead: string, deps: LandedReviewDeps): LandedReviewEvidence {
  const head = landedHead.trim().toLowerCase();
  const covers = deps.supplies?.length ? coverEvidence(stateRoot, deps.supplies) : undefined;
  const read = reviewFacts(stateRoot, pr);
  if ('error' in read) return { reviewCoreClear: false, securityClear: false, error: read.error };
  const live = read.projection, ruling = (deps.ruling ?? edgeRuling)(pr, head);
  const green = (scene: string): boolean => deps.sceneGreen ? deps.sceneGreen(pr, scene) : !!deps.repo && namedSceneGreen(deps.repo, pr, scene);
  const direct = evidenceFrom(stateRoot, live, pr, head, deps.receipt?.(head), deps.repo, covers, ruling, deps.cellScope, green);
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
    const scoped = scopeReview(afterRepairs(stateRoot, pr, head, saved), pr, deps.cellScope);
    const { clear, ruled, open, marked } = ruledClear(scoped.entry, ruling,
      e => generalReviewCoreClear(e, reviewScenePass(pr, head), findingPin(stateRoot, pr, head, deps.receipt?.(head), deps.repo), covers), green);
    return { reviewCoreClear: clear, securityClear: direct.securityClear, reviewFromSavedFile: true, ...(marked ? { reviewMarkedEdges: marked } : {}), ...(scoped.left.length ? { reviewLeft: scoped.left } : {}), ...(open ? { reviewOpenCore: open } : {}), ...(ruled ? { reviewEdgeRuled: ruled } : {}), ...absent(saved, clear) };
  }
  const older = finishedEntriesOf(stateRoot, live, pr).filter(e => e.head !== head);
  if (!older.length) return { ...direct, reviewCarryWhy: 'no finished review of this PR' };
  if (!deps.carries) return { ...direct, reviewCarryWhy: 'no review at the landed head (carry not wired)' };
  const why: string[] = [];
  for (const e of older) {
    let m: IdentityMatch;
    try { m = deps.carries(e.head, head); } catch (err) { m = { same: false, unmeasured: true, reason: `identity error: ${String(err).slice(0, 80)}` }; }
    if (!m.same) { why.push(`${e.head.slice(0, 12)}: ${m.unmeasured ? 'unmeasured — ' : ''}${m.reason}`); continue; }
    const carried = evidenceFrom(stateRoot, live, pr, e.head, deps.receipt?.(e.head), deps.repo, covers, ruling, deps.cellScope, green);
    // The review-clear door covers review_core. Security evidence stays bound to the landed head.
    return { ...direct, reviewCoreClear: carried.reviewCoreClear, ...(carried.reviewMarkedEdges ? { reviewMarkedEdges: carried.reviewMarkedEdges } : {}), ...(carried.reviewOpenCore ? { reviewOpenCore: carried.reviewOpenCore } : {}), ...(carried.reviewLeft?.length ? { reviewLeft: carried.reviewLeft } : {}), reviewCarriedFrom: e.head, reviewCarryVia: m.via, ...(carried.reviewEdgeRuled ? { reviewEdgeRuled: carried.reviewEdgeRuled } : {}), ...absent(e, carried.reviewCoreClear) };
  }
  return { ...direct, reviewCarryWhy: `no review at the landed head · not carried: ${why.slice(0, 3).join(' · ')}` };
}

/** EDGE-FINDING-READ-BY-TWO: the findings that alone keep the review of this landed head open, with the class its reviewer gave each. A text that he
 *  called core once, or that he put among the musts, is core. */
export function openFindingsAt(stateRoot: string, pr: number, landedHead: string): { text: string; class?: string }[] {
  const head = landedHead.trim().toLowerCase(), read = reviewFacts(stateRoot, pr), open = contractReviewAtLanded(stateRoot, pr, head).reviewOpenCore ?? [];
  if (!open.length || 'error' in read) return [];
  const ledger = projectionFor(stateRoot, read.projection, reviewSubject(pr, head)).entries.get(reviewSubject(pr, head)), entry = finishedEntry(ledger) ? ledger : savedReviewAt(stateRoot, pr, head);
  return open.map(text => {
    const classes = (entry?.findings ?? []).filter(f => f.text === text).map(f => f.class);
    return { text, ...(entry?.must.includes(text) || classes.includes('core') ? { class: 'core' } : classes[0] ? { class: classes[0] } : {}) };
  });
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


/** The completion promise, supplied by the judge's fresh board read or the command's board lookup. */
export interface CellReviewRow {
  readonly title?: string;
  readonly body?: string;
  readonly evidence?: string;
  readonly source?: string;
  readonly doneCriterion?: string;
  readonly contract?: GoalContract;
}

export type CellReviewHistory = () => { mainCommit: string; commits: ReadonlyMap<number, string> };

/** Lazy per-tick snapshot: no record means no git call; all reviewed cells share one bounded history read, including failures. */
export function cellReviewHistory(repo: string, commit: string, git: GitRun = gitAt(repo)): CellReviewHistory {
  let snapshot: ReturnType<CellReviewHistory> | undefined;
  let failure: unknown;
  return () => {
    if (failure) throw failure;
    if (snapshot) return snapshot;
    try {
      const read = (args: string[]) => {
        const r = git(args, { timeoutMs: 10_000 });
        if (r.timedOut || r.status !== 0) throw Error(`cell input git ${args[0]} failed: ${r.stderr}`);
        return r.stdout.trim();
      };
      const mainCommit = read(['rev-parse', '--verify', `${commit}^{commit}`]);
      const log = read(['log', '--first-parent', '--format=%H%x09%s', mainCommit]);
      const commits = new Map<number, string>();
      for (const line of log.split('\n')) {
        const match = /^([0-9a-f]{40,64})\t.*\(#(\d+)\)\s*$/u.exec(line);
        if (match && !commits.has(Number(match[2]))) commits.set(Number(match[2]), match[1]!);
      }
      snapshot = { mainCommit, commits };
      return snapshot;
    } catch (error) { failure = error; throw error; }
  };
}

/** A security, money, deletion or customer cell. Its findings and signatures stay with a person. */
export const restrictedCell = (item: Pick<CellReviewRow, 'title' | 'body' | 'doneCriterion' | 'contract'> & { readonly id: string }): boolean =>
  sensitiveWords([item.id, item.title, item.body, item.doneCriterion].join(' ')) ||
  !!item.contract?.core.some(r => r.security4 && r.security4 !== 'none') ||
  sensitiveWords([...(item.contract?.core.map(r => r.claim) ?? []), ...(item.contract?.edges.map(r => r.case) ?? []), ...(item.contract?.universe?.map(r => r.event) ?? [])].join(' '));

/** CELL-REVIEW-COMMAND-TO-JUDGE: one measurement of rows, squash landings, current code and unresolved core findings.
 * Observation: hashes and ordered ids explain staleness; unavailable inputs refuse the command and defer the judge.
 * Repair: supply the missing landing/read or rerun the review on the changed promise, code or findings. */
export function measureCellReviewInput(cell: string, commit: string | undefined, repo: string, stateRoot: string,
  options: { row?: CellReviewRow; history?: CellReviewHistory } = {}) {
  const { assignedVersions } = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
  const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
  const { releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const { evidencePrRefs } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
  const findRow = (): CellReviewRow => {
    const boardRoot = releaseLedgerRoot();
    const found = assignedVersions(boardRoot).flatMap(v => listChecklist(v, boardRoot).items.filter(i => i.id === cell));
    if (found.length !== 1) throw Error(`cell ${cell}: expected one board row, found ${found.length}`);
    return found[0]!;
  };
  const item = options.row ?? findRow();
  const rows = JSON.stringify({ core: item.contract?.core ?? [], edges: item.contract?.edges ?? [],
    universe: item.contract?.universe ?? [], doneCriterion: item.doneCriterion ?? null });
  if (!item.contract && !item.doneCriterion?.trim()) throw Error(`cell ${cell}: completion rows missing`);
  // The judge passes its history and may not wait: it comes back next tick. The command has no next tick, and HQ under load needed more than ten seconds for one log (12-30).
  const git: GitRun = options.history ? gitAt(repo) : patiently(gitAt(repo));
  const { mainCommit, commits } = (options.history ?? cellReviewHistory(repo, commit ?? 'origin/main', git))();
  // The command may select an older main snapshot, but never a side branch. The judge already pins its measured main.
  if (!options.history && git(['merge-base', '--is-ancestor', mainCommit, 'origin/main']).status !== 0)
    throw Error('requested commit is not on main');
  const prs = evidencePrRefs([item.evidence, item.source].join(' ')).sort((a, b) => a - b);
  if (!prs.length) throw Error(`cell ${cell}: no landed pull requests`);
  const landings = prs.map(pr => { const landing = commits.get(pr); if (!landing) throw Error(`PR ${pr} has no landing on measured main`); return { pr, landing }; });
  const code = measureCellCode(repo, mainCommit, landings, git);
  const scopeInput = { cell, title: item.title, body: item.body, doneCriterion: item.doneCriterion, contract: item.contract, files: code.files.map(f => f.path), source: 'command' as const };
  const scope = cellReviewScope({ ...scopeInput, stage: 'prepare' });
  if (!scope.eligible) throw Error(scope.reasons.join(' / '));
  const oldFindings = cellOpenFindings(stateRoot, landings);
  const rowIds = item.contract ? [...item.contract.core, ...item.contract.edges, ...(item.contract.universe ?? [])].map(r => r.id) : ['C1'];
  if (!rowIds.length || rowIds.some(id => !id.trim() || /[\r\n]/u.test(id)) || new Set(rowIds).size !== rowIds.length) throw Error(`cell ${cell}: invalid completion row ids`);
  const rowsHash = createHash('sha256').update(rows).digest('hex');
  return { cell, mainCommit, landings, rows, rowsHash, codeHash: code.hash, files: code.files, oldFindings, rowIds, scopeInput, contract: item.contract ?? undefined, needsSecurityKind: scope.needsSecurityKind, promiseHash: item.contract ? cellPromiseHash(item.contract, item.doneCriterion) : undefined };
}

/** Merge the judge's live/gap projection, every rotated generation, and saved results before resolving findings.
 * Explicit ids survive projection copies. Text joins legacy id-less copies to them; order is independent of storage/file order.
 * Only a later explicit fixed answer at the landed head closes an old finding. Undated opens remain conservative. */
function cellOpenFindings(stateRoot: string, landings: readonly { pr: number; landing: string }[]): { id: string; text: string }[] {
  type Observation = { pr: number; head: string; time?: number; findings: readonly ReviewFinding[]; must: readonly string[] };
  const observations: Observation[] = [];
  const timeOf = (value: unknown): number | undefined => {
    const time = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(time) ? time : undefined;
  };
  const addEntry = (entry: ReviewStageEntry) => {
    // A running retry retains the previous result's findings; starting it cannot erase those opens.
    if (entry.scope === 'security-4') return;
    if (entry.invalidFindings) throw Error(`invalid ledger core findings for PR ${entry.pr}`);
    observations.push({ pr: entry.pr, head: entry.head, time: timeOf(entry.finishedAt), findings: entry.findings ?? [], must: entry.must });
  };
  const path = stageLedgerPath(stateRoot, REVIEW_STAGE);
  for (const { pr } of landings) {
    const facts = reviewFacts(stateRoot, pr);
    if ('error' in facts) throw Error(facts.error);
    for (const entry of facts.projection.entries.values()) addEntry(entry);
    for (let generation = 1; generation <= ROTATED_GENERATIONS; generation++) {
      const projection = rotatedProjection(`${path}.${generation}`);
      if (!projection && existsSync(`${path}.${generation}`)) throw Error('rotated review ledger unreadable');
      for (const entry of projection?.entries.values() ?? []) if (entry.pr === pr) addEntry(entry);
    }
  }
  const dir = join(stateRoot, 'review-results');
  // Every writer puts the pull request number into the file name. The folder holds tens of thousands of results, so only those are read.
  const named = new RegExp(`(?:^|[^0-9])(?:${landings.map(l => l.pr).join('|')})(?:[^0-9]|$)`, 'u');
  for (const file of existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json') && !f.startsWith('cell-') && named.test(f)).sort() : []) {
    let row: Record<string, unknown>;
    try { row = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>; }
    catch { if (landings.some(({ pr }) => file.includes(`-${pr}-`))) throw Error(`unreadable saved review ${file}`); continue; }
    const pr = Number(row.pr);
    if (!landings.some(l => l.pr === pr) || row.reviewed !== true || row.invalid === true || row.reviewScope === 'security-4') continue;
    const proof = readReviewProof(row);
    if (proof.invalidFindings) throw Error(`invalid saved core findings for PR ${pr}`);
    observations.push({ pr, head: typeof row.headCommit === 'string' ? row.headCommit : '', time: timeOf(row.reviewedAt ?? row.at),
      findings: proof.findings ?? [], must: Array.isArray(row.mustFix) ? row.mustFix.filter((t): t is string => typeof t === 'string') : [] });
  }
  const heads = indexLandLedger(join(stateRoot, 'land-graph', 'ledger.jsonl')).landedHeads();
  type Answer = { id?: string; text: string; fixed: boolean; time?: number; atHead: boolean };
  const result: { id: string; text: string }[] = [];
  for (const { pr, landing } of landings) {
    const answers: Answer[] = [];
    for (const row of observations.filter(o => o.pr === pr)) {
      const core = row.findings.filter(f => f.class === 'core');
      const findings: readonly ReviewFinding[] = [...core, ...row.must.filter(text => !core.some(f => f.text === text && f.fixed !== true))
        .map(text => ({ text, class: 'core' as const }))];
      for (const f of findings) {
        const id = (f as ReviewFinding & { id?: unknown }).id;
        answers.push({ ...(typeof id === 'string' && id ? { id } : {}), text: f.text, fixed: f.fixed === true,
          time: row.time, atHead: row.head === (heads.get(pr) ?? landing) });
      }
    }
    // Union aliases by id OR exact text so an id-less ledger and its saved projection are one finding.
    const groups: Answer[][] = [];
    for (const answer of answers) {
      const matching = groups.filter(group => group.some(a => a.text === answer.text || (a.id && a.id === answer.id)));
      const group = [answer, ...matching.flat()];
      for (const match of matching) groups.splice(groups.indexOf(match), 1);
      groups.push(group);
    }
    for (const group of groups) {
      const opens = group.filter(a => !a.fixed);
      if (!opens.length) continue;
      const fixed = group.filter(a => a.fixed && a.atHead && a.time !== undefined);
      if (opens.every(a => a.time !== undefined && fixed.some(f => f.time! > a.time!))) continue;
      const ids = group.flatMap(a => a.id ? [a.id] : []).sort();
      const texts = opens.map(a => a.text).sort();
      const text = texts[0]!;
      result.push({ id: `${pr}:${ids[0] ?? createHash('sha256').update(text).digest('hex')}`, text });
    }
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}
