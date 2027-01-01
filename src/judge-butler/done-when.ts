import type { GoalContract } from '../kit/goal-contract/index.js';
// 판정 집사 — done-when per cell (pure · LLM 0). GREEN-DEFINITION-ONE (대표 rule · OPS-RULES §판정·증거 11-22→11-25 · memory
// judging-evidence-not-overstrict «같은 head 영수 + focused exit 0 이면 충분 · 미재현 추론 = FU»): a 🟡 cell is green when EVERY
// merged PR it cites has ① a same-head receipt (receipt head == the PR's landed head) and ② focused exit 0 (pass > 0 ∧ fail = 0,
// or the receipt's focused step exit 0; a doc-only PR has no focused set) — and no PR touches a security-4 path / carries a
// Terra security finding (those go to graphs/policies/judge-standards.yaml: real defect → veto HOLD · unreviewed → the author's review). The E4 sim/test-universe line is NOT required: the body runs the title's
// evidence command opportunistically, and a missing/failed E4 is one «E4 대기» line on the same cell (NO-AUTO-PAPER-CELLS ·
// 대표 11-29 · no «<cell>-E4» cell) — the butler runs it again itself and the E4 line lands on that cell.
// BUTLER-SIGN-MERGED-PATCHID (11-27 · 26 «merged + receipt» cells, 0 signed): «same head» and «focused exit 0» are the land
// graph's own receipt rules (src/land-graph/receipt-rules.ts — L0 doc-only · preexisting-on-main) ⊕ the #40358 patch-id reuse,
// selected by graphs/loop-agents/judge-butler/goal.yaml `green_rules`; every refusal carries a one-line reason.
// JUDGE-GREEN-PR-BINDING (11-28): «the PRs it cites» = only the PRs bound to the cell on their own word (`green_rules.pr_binding`
// · src/land-graph/cell-link.ts bindsCell) — a mention in the evidence alone is never the cell's PR.
// JUDGE-GREEN-PR-BINDING-LEGACY (11-28): the split is the kit's boundPrs (src/land-graph/pr-binding.ts), the same one green-triage
// uses · a legacy PR binds by the cell's own evidence (graphs/policies/pr-binding.yaml own_evidence).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { evidencePrRefs } from '../release-loop/green-triage.js';
import { mainReceiptForLanded, mainReceiptFieldsWhy, type MainReceiptFields, type MainReceiptProof, type MainReceiptVerdict, isDocOnly, noFocusedStage, preexistingOnly } from '../land-graph/receipt-rules.js';
import { bindsCell, ownEvidenceCite, type PrCellBinding } from '../land-graph/cell-link.js';
import { boundPrs } from '../land-graph/pr-binding.js';
import { PR_BINDING_POLICY } from '../land-graph/pr-binding-policy.js';
import { loadGreenRules, type FocusedOkRule, type GreenRules } from './cards.js';
import { loadSimEvidencePolicy, syntheticOrLiveMarker, type SimEvidencePolicy } from '../kit/requirement-judge/sim-evidence.js';
import type { ProofState } from '../kit/cell-proof/index.js';
import { LANDING_GUARDED, landingCommitRefusal } from '../kit/requirement-judge/landing-commit.js';
import { loadJudgeStandards } from '../kit/judge-standards/index.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

export type Security4Class = 'auth' | 'secret' | 'remote-exec' | 'destroy';
export type Security4Table = ReadonlyArray<{ cls: Security4Class; re: RegExp }>;
const SEC4_CLASSES: readonly Security4Class[] = ['auth', 'secret', 'remote-exec', 'destroy'];

/** Built-in fallback — used only when graphs/policies/security4-paths.yaml is missing or malformed. Keep in step with the YAML.
 *  SEC4-PATHS-RELAX (대표 11-27 12:5x «보안을 너무 빡빡하게 보면 안 된다»): src/cli/land-graph-cli.ts is no longer security-4 —
 *  the credentialed merge call lives in the land/waiver scripts (seat-state/OP/tools pattern), who may land in org land-authority/org-map. */
export const SECURITY4_FALLBACK: Security4Table = [
  { cls: 'auth', re: /^src\/(auth|oauth|members)\/|^src\/els\/(server-auth|holder)|(^|\/)(auth(?!or(?!i[sz]))|oauth|login)[^/]*(\/|$)/i },
  { cls: 'auth', re: /^src\/org\/(land-authority|org-map)\.ts$|^seat-state\/OP\/tools\/[^/]*(land|waiver)[^/]*\.(sh|ts|py|mjs)$/i },
  { cls: 'secret', re: /^src\/secret\/|(^|\/)[^/]*(secrets?|credentials?|creds?|keychain|api-?keys?)([-_./]|$)/i },
  { cls: 'secret', re: /^src\/onboarding\/[^/]*(key|secret|sign-in|connect|wiring|brain-route)[^/]*\.ts$|^src\/cli\/(ai-connect|vault)-|^src\/(nexus\/(api|members)\/vault|setup\/service-key)-|^apps\/desktop\/src\/(vault|key)-/i },
  { cls: 'remote-exec', re: /^src\/(pty|pty-shell|shell-primitive|shell-runner|ssh|exec-requests|skills\/tools\/shell)([-_./]|$)|^scripts\/[^/]*deploy|(^|\/)[^/]*(pty|spawn|remote-exec)[^/]*\.(ts|tsx|sh|py)$/i },
  { cls: 'destroy', re: /^src\/disk-steward\/|(^|\/)[^/]*(purge|wipe|destroy|rm-?rf)[^/]*$/i },
];

export const security4PolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'security4-paths.yaml');

/** Parse + validate the policy YAML (pure). Throws on a malformed table (caller falls back). */
export function parseSecurity4Policy(text: string): Security4Table {
  const y = (parseYaml(text) ?? {}) as { paths?: unknown };
  if (!Array.isArray(y.paths) || !y.paths.length) throw new Error('security4 policy: paths must be a non-empty list');
  return y.paths.map((e, i) => {
    const { cls, re } = (e ?? {}) as { cls?: unknown; re?: unknown };
    if (typeof cls !== 'string' || !SEC4_CLASSES.includes(cls as Security4Class)) throw new Error(`security4 policy: paths[${i}].cls must be one of ${SEC4_CLASSES.join('|')}`);
    if (typeof re !== 'string' || !re.trim()) throw new Error(`security4 policy: paths[${i}].re must be a regex string`);
    return { cls: cls as Security4Class, re: new RegExp(re, 'i') };
  });
}

/** Load the ONE table (graphs/policies/security4-paths.yaml); unreadable/malformed → the built-in fallback. */
export function loadSecurity4Paths(path = security4PolicyPath()): Security4Table {
  try { return parseSecurity4Policy(readFileSync(path, 'utf8')); } catch { return SECURITY4_FALLBACK; }
}

/** Security-4 paths (CEO 11-26) — the ONE table, from the policy YAML: the land graph (src/land-graph/land-graph.ts · JUD-RELAX land rule) re-exports it. */
export const SECURITY4_PATHS: Security4Table = loadSecurity4Paths();
/** BUTLER-SEC4-SCOPE (rail 76 · 02:01Z: 11 escalations, most of them `*-pty.test.ts`): only executable code counts —
 *  tests (`*.test.ts(x)` incl. `-pty` / `.sim`), fixtures and docs never make a PR security-4. */
export const isNonExecutablePath = (f: string): boolean =>
  /\.test\.[cm]?[jt]sx?$/iu.test(f) || /\.(patch|diff)$/iu.test(f) || /(^|\/)(fixtures?|__fixtures__|__snapshots__)\//iu.test(f) || /(^|\/)docs\//iu.test(f) || /\.md$/iu.test(f);
export function security4Hits(files: readonly string[], table: Security4Table = SECURITY4_PATHS): string[] {
  const out: string[] = [];
  for (const f of files) { if (isNonExecutablePath(f)) continue; const hit = table.find(p => p.re.test(f)); if (hit) out.push(`${hit.cls}:${f}`); }
  return out;
}

export interface CellIn {
  /** The board row has no completion rows (C1, E1, U1): nothing says what a green would mean, so it is never signed. */
  readonly noRows?: boolean;
  readonly id: string; readonly title?: string; readonly status: string; readonly owner?: string; readonly evidence?: string; readonly doneCriterion?: string; readonly updatedAt?: string; readonly updatedBy?: string;
  /** AUTHOR-RESOLVE: the hand writing a coordinator-held cell (board `writer` event) — refusals go to it first. */
  readonly writerSeat?: string; readonly contract?: GoalContract;
  /** Preserve the same board inputs the cell review command measures. */
  readonly source?: string; readonly body?: string;
  /** Desk-backed line verified by the live reader against the current cell and landing. */
  readonly verifiedSimE4?: string;
  /** Latest green/done -> non-green take-back from board history (across versions). */
  /** The history of the boards could not be read: no green is written on it. */
  readonly historyUnread?: true;
  readonly takenBack?: { readonly at: string; readonly by: string; readonly from?: string; readonly to?: string; readonly reason?: string };
  /** Latest OP evidence entry from board history for this cell. */
  readonly opReading?: { readonly at: string; readonly by: string; readonly text: string };
}
export type FocusedIn = { readonly pass: number; readonly fail: number } | { readonly exit: number } | null;
export interface PrFacts {
  /** Collected on a previous pass. Cannot validate an unchanged refusal. */
  readonly carried?: true;
  readonly pr: number;
  readonly merged: boolean;
  /** The head that landed (land-graph ledger «landed» row, else the PR's final head); null = unknown. */
  readonly landedHead: string | null;
  readonly ledgerHead?: string;
  readonly receipt: ReceiptFacts | null;
  readonly mainReceiptProof?: MainReceiptProof | null;
  readonly mainReceiptCheck?: MainReceiptVerdict;
  /** A GREEN receipt exists only on an older head (none counts for the landed head) — named in the refusal reason. */
  readonly olderReceiptHead?: string | null;
  /** RECEIPT-VALIDITY (judge-standards.yaml receipt_validity): the older receipt's delta verdict — names the delta gate in the refusal. */
  readonly receiptDelta?: { readonly valid: boolean; readonly line: string; readonly rerunFocusedFor?: readonly string[] } | null;
  /** Files of the PR; null = unknown (treated as not provably safe). */
  readonly files: readonly string[] | null;
  /** Open Terra security-4 findings on that head. */
  readonly securityFindings: readonly string[];
  /** JUD-LOOP-STANDARDS: the review verdict of the landed head (read only for security-4 paths) · absent/null = none on file.
   *  A clear verdict (judge-standards.yaml security4.clear_verdicts) with no finding = the path is reviewed — no security-4 hold. */
  readonly terraVerdict?: string | null;
  /** SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-09 14:5x «평소에는 체크만 · 보안 리뷰는 하루 두 번»): graphs/policies/security-review.yaml
   *  is post-land at read time — an unreviewed security-4 path then does not hold the green sign (no immediate security-only
   *  review request); the land graph's twice-daily window turns it into a security FU by score. A real finding still vetoes. */
  readonly securityPostLand?: boolean;
  readonly reviewCoreClear?: boolean;
  readonly securityClear?: boolean;
  /** JUDGE-LANDED-HEAD-REVIEW-CARRY: the older head whose review stands for the landed head (identity-equal change) · why none did ·
   *  fixed core findings whose named scene is registered nowhere (src/kit/requirement-judge/contract-review.ts contractReviewAtLanded). */
  readonly reviewCarriedFrom?: string;
  readonly reviewCarryWhy?: string;
  readonly reviewSceneAbsent?: readonly string[];
  /** EARLIER-FINDING-GONE-FROM-MAIN: the findings that alone keep the review of this landing from being clear. */
  readonly reviewOpenCore?: readonly string[];
  readonly reviewLeft?: readonly string[];
  /** JUDGE-READS-EDGE-RULING: how many open findings DIRECTOR's ruling closed, and when it was written. */
  /** Marked edge findings that DIRECTOR ruled edge cases: an ordinary cell leaves them to follow-ups (marked-edge.ts). */
  readonly reviewMarkedEdges?: import('../kit/requirement-judge/marked-edge.js').MarkedEdges;
  readonly reviewFirstRound?: import('../kit/requirement-judge/first-round.js').FirstRoundClosed;
  readonly reviewEdgeRuled?: { readonly count: number; readonly at: string; readonly fixed?: { readonly count: number; readonly at: string }; readonly weak?: { readonly count: number; readonly at: string; readonly scenes: readonly string[] } };
  /** JUDGE-GREEN-PR-BINDING: what the PR says about itself (body «칸» · title · branch · its post-merge sweep row);
   *  null = unknown (body not read yet · not merged) → the PR counts for no cell. */
  readonly binding: PrCellBinding | null;
  /** JUDGE-SIM-RECEIPT: registered sim scene ids the PR body names (its scene table) — absent = none / body unknown. */
  readonly scenes?: readonly string[];
  /** JUDGE-SCENE-FROM-PR-DIFF: registered scene ids the PR's own diff registers/changes (collector · sim criterion without a scene). */
  readonly diffScenes?: readonly string[];
  /** SIGN-CACHE-SCENE-NAMES: every name that same diff could bind if it were registered later (sceneDiffNames) · absent = not known. */
  readonly diffNames?: readonly string[];
  /** JUDGE-SCENE-FAIL-CLOSED-FU: true when the PR diff read failed (ownChange threw or returned null) — fail closed, never false sign. */
  readonly diffReadFailed?: boolean;
  /** JUDGE-SIM-TEST-IN-RECEIPT: the PR's own sim test files (sim_evidence.sim_tests) its same-head receipt's focused stage ran and passed. */
  readonly simTests?: readonly string[];
  /** QA-UP-JUDGE-SIGN-REFUSED-B5545E: PR body & head branch for writer resolution (avoids coordinator-bypassing OP fallback). */
  readonly body?: string | null;
  readonly headRef?: string | null;
  /** JUDGE-READS-THE-FILES-THAT-LANDED: landing commit on main whose parent diff populated `files` (absent = PR-page list). */
  readonly filesLanding?: string;
  /** JUDGE-READS-THE-FILES-THAT-LANDED: true when the landing commit or its parent could not be read (PR-page `files` kept, never signed on them). */
  readonly landingFilesUnread?: boolean;
}

/** The receipt as judged (from the land graph's Receipt · src/cli/land-graph-cli.ts defaultLandDeps().receipt). */
export interface ReceiptFacts extends MainReceiptFields {
  readonly head: string; readonly dir: string; readonly focusedFiles: number; readonly focused: FocusedIn;
  /** The landed head could not be merged with main by the receipt worker. */
  readonly mergeMainError?: boolean;
  /** LANDED-COMMIT-IS-THE-PROOF: the head conflicts with main, so the commit it landed with was measured. */
  readonly landingCommit?: string;
  /** The steps the landing check stopped at, when it holds no test result. */
  readonly stoppedAt?: readonly string[];
  /** pregate grade (L0 = comment/doc-only, no focused stage) · the focused step exit (null = no focused step). */
  readonly grade?: string; readonly focusedExit?: number | null;
  /** pregate same-host focused-vs-main: head failures that also fail on main (newFailures = head-only names). */
  readonly focusedBaseline?: { readonly mine: number; readonly onMain: number; readonly newFailures: readonly string[] };
  /** Why the receipt's comparison with main could not be used. */
  readonly baselineUnread?: string;
  /** Taken on this older head and reused by patch-id (#40358 reuseByPatchId · PR-own delta equal). */
  readonly reusedFrom?: string;
  /** JUDGE-SIM-TEST-IN-RECEIPT: the test files the receipt's focused stage ran (receipt.json `focused`) · absent = unknown. */
  readonly focusedList?: readonly string[];
}

export type Verdict =
  | { readonly kind: 'sign'; readonly why: string; readonly evidence: readonly string[]; readonly e4: string | null }
  /** JUD-LOOP-STANDARDS: `prs` = the bound PRs that hit · `findings` = their Terra security findings (a real defect → veto) */
  | { readonly kind: 'security'; readonly why: string; readonly hits: readonly string[]; readonly prs?: readonly number[]; readonly findings?: readonly string[] }
  | { readonly kind: 'missing'; readonly why: string; readonly missing: readonly string[]; readonly ownE4Required?: true };

/** The receipt rules (goal.yaml `green_rules`) — read once per process. */
export const GREEN_RULES: GreenRules = loadGreenRules();
/** JUD-LOOP-STANDARDS: review verdicts that clear a security-4 path (judge-standards.yaml security4.clear_verdicts) · unreadable
 *  policy → none (an unreviewed-equivalent: the path still needs the review, never a looser rule). */
export const SEC4_CLEAR: readonly string[] = (() => { try { return loadJudgeStandards().security4.clearVerdicts; } catch { return []; } })();

/** JUDGE-SYNTHETIC-AS-LIVE: the sim evidence policy (judging.yaml sim_evidence) — read once per process. */
export const SIM_POLICY: SimEvidencePolicy = loadSimEvidencePolicy();

/** ③ — the structured evidence-run line for THIS cell with rc 0 (never body words) · layers = judging.yaml
 *  sim_evidence.synthetic_as_live.layers (test · sim · ops-synthetic). */
export function simEvidenceLine(cell: CellIn, policy: Pick<SimEvidencePolicy, 'syntheticAsLive'> = SIM_POLICY): string | null {
  if (cell.verifiedSimE4 && (cell.evidence ?? '').split(/\r?\n/u).includes(cell.verifiedSimE4)) return cell.verifiedSimE4;
  const id = cell.id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const layers = policy.syntheticAsLive.layers.join('|'); // loader keeps only [a-z-] layer names (no regex metacharacters)
  const re = new RegExp(`^E4 (?:${layers}) 층 — .*·\\s*칸 ${id}(?:\\s|·|$).*·\\s*rc 0(?:\\s|·|$)`, 'u');
  return (cell.evidence ?? '').split(/\r?\n|⏎/u).map(l => l.trim()).find(l => re.test(l)) ?? null;
}

/** JUDGE-BUTLER-E4-RESIGN-SCOPE (JUD #195765 · MK #195749): an «<cell>-E4» cell is independent — its done line IS its own E4
 *  evidence run. The parent PR's same-head receipt + focused exit 0 (cited in its evidence) is never E4 evidence for it. */
export const isE4Cell = (id: string): boolean => /-E4$/iu.test(id.trim());
const e4RunId = (line: string): string => /^(?:E4 sim receipt — )(sim-scene-\w+\/\d+)\b/u.exec(line)?.[1] ?? /runId (\S+)/u.exec(line)?.[1] ?? 'evidence-run';

const FAULT_GONE_READING_MARK = '[fault-gone-reading] ';
const FAULT_GONE_CLOSED_MARK = 'fault gone without a repair';

const isWarnedReadingReason = (reason: string): boolean =>
  /\ba person reads it \(/iu.test(reason)
  || /\btwo readers say whether the fault is gone or hidden\b/iu.test(reason)
  || /\bchanged expected values\b/iu.test(reason)
  || /^read first:/iu.test(reason)
  || /\b(?:the test is not on main|the test was taken away by|the test is not in its file on main|its test is on main no more|its test was never on main)\b/iu.test(reason);

/** C1/E1: newest reading in cell's own evidence asks for a person, changed expected values, or test on main no more,
 *  and no newer clean reading or newer OP reading entry for this cell ended the wait. */
function warnedReadingOf(cell: CellIn): string | null {
  const lines = (cell.evidence ?? '').split(/\r?\n|⏎/u).map(l => l.trim()).filter(Boolean);
  let newest: { idx: number; atMs: number; line: string; warned: boolean } | null = null;
  const opReadings: Array<{ atMs: number }> = [];
  if (cell.opReading && isOpFaceSeat(cell.opReading.by) && cell.opReading.text.trim()) {
    const atMs = Date.parse(cell.opReading.at);
    if (Number.isFinite(atMs)) opReadings.push({ atMs });
  }
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    let atMs = NaN;
    let warned = false;
    if (line.startsWith(FAULT_GONE_READING_MARK)) {
      const rest = line.slice(FAULT_GONE_READING_MARK.length);
      const sep = rest.indexOf(' · ');
      const timeStr = sep >= 0 ? rest.slice(0, sep).trim() : rest.trim();
      const reason = sep >= 0 ? rest.slice(sep + 3).trim() : '';
      atMs = Date.parse(timeStr);
      warned = isWarnedReadingReason(reason);
    } else if (line.startsWith(FAULT_GONE_CLOSED_MARK)) {
      const m = / · read (\S+)/u.exec(line);
      atMs = m ? Date.parse(m[1]!) : NaN;
      warned = false;
    } else {
      continue;
    }
    const effectiveMs = Number.isFinite(atMs) ? atMs : -Infinity;
    if (!newest || effectiveMs > newest.atMs || (effectiveMs === newest.atMs && idx > newest.idx)) {
      newest = { idx, atMs: effectiveMs, line, warned };
    }
  }
  if (!newest || !newest.warned) return null;
  if (Number.isFinite(newest.atMs) && opReadings.some(op => op.atMs > newest!.atMs)) return null;
  return newest.line;
}

/** C3/E4: a green that a seat took back is not signed again on the same proofs. Two things end the wait: a scene proof that was measured
 *  after the taking-back and whose change also landed after it (a second run of the old change shows nothing new), or a reading that a seat
 *  acting as OP wrote for this cell afterwards. A time that cannot be read ends nothing. */
function takenBackMissingOf(cell: CellIn, proof?: ProofState): string | null {
  const tb = cell.takenBack;
  if (!tb) return null;
  const taken = Date.parse(tb.at), after = (at: string | undefined): boolean => !!at && Date.parse(at) > taken;
  if (cell.opReading && isOpFaceSeat(cell.opReading.by) && after(cell.opReading.at)) return null;
  if (proof?.state === 'accepted' && after(proof.at) && after(proof.landedAt)) return null;
  return `taken back ${tb.at} by ${tb.by}${tb.reason ? `: ${tb.reason}` : ''}`;
}

export function judgeCell(cell: CellIn, facts: ReadonlyMap<number, PrFacts>, rules: GreenRules = GREEN_RULES,
  stampedRows?: (cell: CellIn, facts: ReadonlyMap<number, PrFacts>) => boolean | string,
  sceneProof?: (cell: CellIn, facts: ReadonlyMap<number, PrFacts>) => ProofState): Verdict {
  const strict = judgeCellResult(cell, facts, rules, false);
  if (strict.kind === 'security') return strict;
  if (cell.historyUnread) { const why = 'the history of this cell on the boards could not be read: whether its green was taken back is unknown'; return { kind: 'missing', why, missing: [why] }; }
  const warned = warnedReadingOf(cell);
  if (warned) return { kind: 'missing', why: warned, missing: [warned] };
  // GREEN-BY-SCENE-PROOF: the landed change was already measured by the cell's own scene, at its commit and on main, so the bundle
  // receipt of the pull request is not asked for. Security findings, unknown files and an unknown landing still stand.
  const proof = sceneProof?.(cell, facts);
  const takenBackRow = takenBackMissingOf(cell, proof);
  if (takenBackRow) {
    const why = `${takenBackRow} — a proof of a change that landed after ${cell.takenBack!.at}, or a reading by OP, is needed`;
    return { kind: 'missing', why, missing: [takenBackRow, ...(strict.kind === 'missing' ? strict.missing : [])] };
  }
  if (proof?.state === 'refused') { const why = `scene proof: ${proof.why}`; return { kind: 'missing', why: strict.kind === 'missing' ? `${why} · ${strict.why}` : why, missing: [why, ...(strict.kind === 'missing' ? strict.missing : [])] }; }
  if (proof?.state === 'accepted') { const proven = judgeCellResult(cell, facts, rules, false, proof.note); if (proven.kind !== 'missing') return proven; }
  if (proof?.state === 'waits' && strict.kind === 'missing') return { ...strict, why: `${strict.why} · ${proof.why}`, missing: [...strict.missing, proof.why] };
  if (!stampedRows || strict.kind !== 'missing' || !strict.missing.length || strict.missing.some(reason => !/^#\d+ main-receipt-part-lost\b/u.test(reason))) return strict;
  const candidate = judgeCellResult(cell, facts, rules, true);
  if (candidate.kind === 'missing' && candidate.missing.some(reason => /^#\d+ main-receipt-scene-checks-lost\b/u.test(reason))) return candidate;
  if (candidate.kind === 'sign') {
    const stamps = stampedRows(cell, facts);
    if (stamps === true) return candidate;
    if (typeof stamps === 'string') return { ...strict, why: `${strict.why} · ${stamps}`, missing: [...strict.missing, stamps] };
  }
  return strict;
}

function judgeCellResult(cell: CellIn, facts: ReadonlyMap<number, PrFacts>, rules: GreenRules, useStamps: boolean, proven?: string): Verdict {
  const refs = evidencePrRefs(cell.evidence ?? '');
  const sim = simEvidenceLine(cell);
  const e4Cell = isE4Cell(cell.id);
  if (e4Cell && !sim) return { kind: 'missing', why: `E4 cell: its own E4 evidence run («E4 test|sim 층 — … · 칸 ${cell.id} · … · rc 0») — a parent PR's focused receipt is not E4 evidence`, missing: ['own E4 evidence run'], ownE4Required: true };
  const cited = refs.map(pr => facts.get(pr)).filter((f): f is PrFacts => !!f && f.merged);
  // JUDGE-GREEN-PR-BINDING: a cited PR is judged only when it is this cell's PR (the kit's boundPrs — green-triage splits the
  // same way); the others are named, not judged
  const split = boundPrs(cell.id, cited.map(f => f.pr), pr => facts.get(pr)?.binding ?? null, rules.prBinding);
  const notMine = split.notMine;
  const merged = cited.filter(f => split.bound.includes(f.pr));
  // an E4 cell that cites no PR of its own closes on its own evidence run (an existing scene re-run · no code change)
  if (e4Cell && sim && (!refs.length || (cited.length && !merged.length))) { const runId = e4RunId(sim); return { kind: 'sign', why: `E4 ${runId} rc 0 (own evidence run · no PR)`, evidence: [`E4:${runId}`], e4: runId }; }
  // JUDGE-SYNTHETIC-AS-LIVE (대표 11-30 05:5x «합성 이벤트까지 쳐서 green»): a cell citing NO PR whose criterion reads as a sim /
  // synthetic event or a live measurement closes on its own E4 run line — the synthetic event is the same evidence as live
  const marker = !refs.length && sim && SIM_POLICY.syntheticAsLive.noPrCell ? syntheticOrLiveMarker(cell.doneCriterion ?? '', SIM_POLICY) : null;
  if (marker) { const runId = e4RunId(sim!); return { kind: 'sign', why: `E4 ${runId} rc 0 (own synthetic evidence run · no PR · live-equivalent «${marker}»)`, evidence: [`E4:${runId}`], e4: runId }; }
  if (!cited.length) return { kind: 'missing', why: refs.length ? `no merged PR among ${refs.map(p => `#${p}`).join(' ')}` : 'no PR in evidence', missing: ['merged PR'] };
  if (!merged.length) return { kind: 'missing', why: `no merged PR of ${cell.id} — ${notMine.join(' · ')} — the PR that does this cell carries «칸: ${cell.id}»`, missing: [`merged PR declaring «칸: ${cell.id}»`] };
  const missing: string[] = []; const evidence: string[] = []; const whys: string[] = []; const hits: string[] = [];
  const hitPrs: number[] = []; const findings: string[] = []; const reviewed: string[] = []; const unreadLandingPrs: number[] = [];
  for (const f of merged) {
    // What landed is unknown, so an ordinary list of the PR page proves nothing: the cell stays for a person.
    if (f.landingFilesUnread) { unreadLandingPrs.push(f.pr); hits.push(`unread:#${f.pr} landing files`); hitPrs.push(f.pr); }
    const pathHits = f.files === null ? [] : security4Hits(f.files);
    if (f.files === null) missing.push(`#${f.pr} files unknown (security-4 check needs them)`);
    // JUD-LOOP-STANDARDS (judge-standards.yaml security4.reviewed_clear): a security-4 path reviewed clear on this head binds nothing
    else if (pathHits.length && !f.securityFindings.length && f.terraVerdict && SEC4_CLEAR.includes(f.terraVerdict.toLowerCase())) reviewed.push(`#${f.pr} 보안 4종 경로 Terra ${f.terraVerdict.toLowerCase()} 지적 0`);
    else if (pathHits.length && !f.securityFindings.length && f.securityPostLand === true) reviewed.push(`#${f.pr} 보안 4종 경로 · 사후 리뷰(security-review.yaml 창 · 점수 FU) — 서명 막지 않음`);
    else hits.push(...pathHits);
    hits.push(...f.securityFindings.map(s => `terra:${s}`));
    findings.push(...f.securityFindings);
    if (pathHits.length || f.securityFindings.length) hitPrs.push(f.pr);
    if (!f.landedHead) { missing.push(`#${f.pr} landed head unknown`); continue; }
    const landed12 = f.landedHead.slice(0, 12);
    if (proven) { evidence.push(`#${f.pr}@${landed12} scene proof`); whys.push(`#${f.pr}@${landed12} ${proven}`); continue; }
    if (!f.receipt) {
      // BUTLER-SIGN-MERGED-PATCHID: an older-head receipt that did not reuse by patch-id = the PR-own delta changed since
      missing.push(f.olderReceiptHead && f.receiptDelta
        ? `#${f.pr} ${f.receiptDelta.line}${f.receiptDelta.valid ? ' — receipt reuse door (land-graph reuseByPatchId) has not taken it yet' : ''}`
        : f.olderReceiptHead
        ? `#${f.pr} receipt ${f.olderReceiptHead.slice(0, 12)} ≠ landed ${landed12}: PR-own delta differs (patch-id) — re-run pregate --light on ${landed12}`
        : `#${f.pr} same-head receipt (pregate --light on ${landed12})`);
      continue;
    }
    if (f.receipt.measuredOn !== undefined) {
      const main = mainReceiptForLanded({ receipt: f.receipt, pr: f.pr, head: f.landedHead, cell: cell.id,
        proof: f.mainReceiptProof, securityPaths: pathHits,
        cellContext: `${cell.id} ${cell.title ?? ''}`, stampedRows: useStamps });
      if (!main.accepted) {
        const reason = main.reason === 'main-receipt-unmeasured' && f.mainReceiptCheck?.accepted === false
          && ['main-receipt-read-too-long', 'main-receipt-budget'].includes(f.mainReceiptCheck.reason) ? f.mainReceiptCheck.reason : main.reason;
        const detail = reason === f.mainReceiptCheck?.reason && f.mainReceiptCheck?.accepted === false ? f.mainReceiptCheck.detail : main.detail;
        missing.push(`#${f.pr} ${reason}${detail ? ` ${detail}` : ''}`); continue;
      }
      if (main.rewrittenLines) whys.push(`#${f.pr} main receipt accepted: ${main.rewrittenLines} rewritten lines, all rows proven on main`);
    }
    if (f.receipt.landingCommit !== undefined) {
      const why = landingCommitRefusal(cell, f, pathHits);
      if (why) { missing.push(`#${f.pr} ${why}`); continue; }
    }
    if (f.receipt.head !== f.landedHead) { missing.push(`#${f.pr} receipt head ${f.receipt.head.slice(0, 12)} ≠ landed ${landed12} (re-run pregate on the landed head)`); continue; }
    if (f.receipt.reusedFrom && !rules.sameHead.includes('patch-id')) { missing.push(`#${f.pr} receipt reused by patch-id from ${f.receipt.reusedFrom.slice(0, 12)} — green_rules.same_head has no patch-id (re-run pregate on ${landed12})`); continue; }
    if (!f.receipt.reusedFrom && !rules.sameHead.includes('exact')) { missing.push(`#${f.pr} exact-head receipt not accepted by green_rules.same_head`); continue; }
    const fx = f.receipt.focused;
    const ok = (r: FocusedOkRule) => rules.focusedOk.includes(r);
    const fb = f.receipt.focusedBaseline;
    const noStage = f.receipt.focusedFiles === 0 || noFocusedStage({ focusedCount: f.receipt.focusedFiles, grade: f.receipt.grade, focusedExit: f.receipt.focusedExit });
    const docOnly = noStage && f.files !== null && isDocOnly(f.files);
    let focusedTxt: string | null = null;
    if (noStage) {
      if (!docOnly) { missing.push(`#${f.pr} focused stage (empty focused set on a code PR)`); continue; }
      if (ok('doc-only-L0')) focusedTxt = 'doc-only';
    } else if (fx !== null && 'exit' in fx) {
      if (fx.exit === 0 && ok('step-exit-0')) focusedTxt = 'focused exit 0';
      else if (fx.exit !== 0 && preexistingOnly(fb) && ok('preexisting-on-main')) focusedTxt = `focused preexisting-only (${fb!.mine} also red on main)`;
    } else if (fx !== null) {
      if (fx.fail === 0 && fx.pass > 0 && ok('pass')) focusedTxt = `focused ${fx.pass}/0`;
      else if (fx.fail > 0 && preexistingOnly(fb) && ok('preexisting-on-main')) focusedTxt = `focused ${fx.pass}/${fx.fail} preexisting-only (new 0 · ${fb!.mine} also red on main)`;
    }
    if (!focusedTxt) {
      if (fx === null && f.receipt.stoppedAt?.length) {
        missing.push(`#${f.pr} no test result: the landing check stopped at ${f.receipt.stoppedAt.join(', ')}${f.receipt.mergeMainError ? ' (the landed commit could not be merged with a later main)' : ''}`); continue;
      }
      const seen = fx === null ? 'unreadable' : 'exit' in fx ? `exit ${fx.exit}` : `${fx.pass} pass ${fx.fail} fail`;
      const base = fb ? ` · baseline new ${fb.newFailures.length}${fb.newFailures.length ? ` (${fb.newFailures.slice(0, 2).join(', ')})` : ''}` : f.receipt.baselineUnread ? ` · ${f.receipt.baselineUnread}` : '';
      missing.push(`#${f.pr} focused exit 0 (${seen}${base})`); continue;
    }
    // the evidence ref stays «#PR@head dir focused» (the veto fingerprint); the patch-id reuse is told in the why only
    const ref = `#${f.pr}@${landed12} ${f.receipt.dir.split('/').pop()} ${focusedTxt}`;
    evidence.push(ref);
    if (f.receipt.landingCommit !== undefined) evidence.push(`#${f.pr} measured on ${f.receipt.landingCommit}: landing commit, because the head conflicts with main`);
    whys.push(f.receipt.landingCommit !== undefined ? `${ref} (measured on ${f.receipt.landingCommit.slice(0, 12)}: landing commit, because the head conflicts with main)` : f.receipt.reusedFrom ? `${ref} (receipt of ${f.receipt.reusedFrom.slice(0, 12)} · PR-own patch-id equal)` : ref);
  }
  const unreadNote = unreadLandingPrs.length ? ` · ${unreadLandingPrs.map(p => `#${p} landing files unreadable`).join(' · ')}` : '';
  if (hits.length) return { kind: 'security', why: `security-4: ${[...new Set(hits)].slice(0, 4).join(', ')} — ${findings.length ? '실결함 → 거부권(judge-standards)' : '리뷰 필요(judge-standards)'}${unreadNote}`, hits: [...new Set(hits)], prs: [...new Set(hitPrs)], findings: [...new Set(findings)] };
  if (missing.length) return { kind: 'missing', why: `${missing.join(' · ')}${unreadNote}`, missing };
  const runId = sim ? e4RunId(sim) : null;
  const ignored = notMine.length ? ` · not this cell's: ${notMine.map(n => n.split(' ')[0]).join(' ')}` : '';
  return { kind: 'sign', why: `${whys.join(' · ')}${reviewed.length ? ` · ${reviewed.join(' · ')}` : ''}${runId ? ` · E4 ${runId} rc 0` : ' · E4 없음 → E4 대기'}${ignored}`, evidence: [...evidence, ...(runId ? [`E4:${runId}`] : [])], e4: runId };
}

/** BUTLER-RESCAN: the judging rules' version — a change re-judges every cell the butler escalated as security-4. */
/** BUTLER-E4-AUTORUN: the only gap is the E4 sim/test-universe evidence line. */
export const signWithoutE4 = (v: Verdict): boolean => v.kind === 'sign' && v.e4 === null;

/** The files whose text says how a landing is judged. S: the full round runs the compiled program, the resident one-cell worker the source. C (12-30): the version
 *  was a hash of the functions' text in the running program, and compiling rewrites that text: one build had two versions, each program took the refusals and
 *  requests of the other as older than its own rules, and one failed proof was run 17 times in 105 minutes. A: both read the same files. */
const RULE_FILES = ['./done-when.ts', '../land-graph/receipt-rules.ts', '../land-graph/cell-link.ts', '../land-graph/pr-binding.ts', '../kit/requirement-judge/landing-commit.ts'] as const;
const rulesText = (): string => {
  try { return RULE_FILES.map(f => readFileSync(join(import.meta.dir, f), 'utf8')).join('\n'); }
  catch (error) { // The judge still starts, with the text of the running program: the version of before 12-30.
    try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('judge-butler', 'rule-files-unread', { dir: import.meta.dir, error: String(error).slice(0, 200) }, { level: 'warn' }); } catch { /* observe only */ } // not-policy: length of a quoted error
    return [isNonExecutablePath, judgeCell, judgeCellResult, landingCommitRefusal, LANDING_GUARDED.source, mainReceiptForLanded, mainReceiptFieldsWhy, simEvidenceLine, isE4Cell, bindsCell, boundPrs, ownEvidenceCite].map(String).join('\n');
  }
};
export const RULES_VERSION: string = createHash('sha256').update([rulesText(),
  SECURITY4_PATHS.map(p => `${p.cls}:${p.re.source}`).join('|'), JSON.stringify(GREEN_RULES), JSON.stringify(PR_BINDING_POLICY), JSON.stringify(SIM_POLICY.syntheticAsLive)].join('\n')).digest('hex').slice(0, 12);
