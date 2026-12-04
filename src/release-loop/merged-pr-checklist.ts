import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { releaseLedgerRoot } from '../instance/resolve.js';
import { debug } from '../debug/log.js';
import { listChecklist, parseTargetPathHintLine, setItem, type ChecklistItem } from './checklist.js';
import { judgeLandedCell } from './landed-to-green.js';
import { evidencePlan, landedButYellow, type MergedChecklistPr } from './landed-but-yellow.js';
import { assignedVersions, evidenceAdd } from './feature-store.js';
import type { boundMergedTaskCells, candidateMergedTaskCells, closeMergedTaskCard, recordMergedTaskImplFindings } from '../task-agent/postland-card.js';
// CLI-LAZY-IMPORT — postland-card closes TA cards on a merged PR (task-agent board → the TA/graph web). `release checklist
// status` loads this file for its stale-merged sweep; require the card door only where a merged PR actually closes a card.
const postland = () => require('../task-agent/postland-card.js') as typeof import('../task-agent/postland-card.js');

export interface MergedPrChecklistDeps {
  readPr?: (number: number, cwd: string) => { state: string; baseRefName: string; title: string; body: string | null; mergedAt: string; url?: string; headRefOid?: string; files?: Array<{ path: string }> };
  versions?: () => string[];
  checklist?: typeof listChecklist;
  addEvidence?: typeof evidenceAdd;
  setStatus?: typeof setItem;
  judgeLanded?: typeof judgeLandedCell;
  closeTaskCard?: typeof closeMergedTaskCard;
  boundTaskCells?: typeof boundMergedTaskCells;
  candidateTaskCells?: typeof candidateMergedTaskCells;
  feedbackStatePath?: string;
  feedbackFollowUp?: NonNullable<Parameters<typeof recordMergedTaskImplFindings>[2]>['followUp'];
  log?: typeof debug.log;
}

export interface StaleMergedChecklistGreenProposal {
  id: string;
  status: 'proposed';
  proposalKind: 'green' | 'target-path-repair';
  currentStatus: 'yellow';
  targetPaths: string[];
  prs: Array<{
    number: number;
    title: string;
    mergedAt: string;
    matchedPaths: string[];
    changedPaths: string[];
    matchKind: 'target-path' | 'cell-id-path-mismatch';
    cellIdMentioned: boolean;
    ambiguousWith: string[];
    evidenceRef: string;
  }>;
}

export interface StaleMergedChecklistPr {
  number: number;
  state: string;
  baseRefName: string;
  title: string;
  body: string | null;
  mergedAt: string;
  files?: Array<{ path: string }>;
  changedFiles?: number;
  author?: { login: string };
}

export interface OpenChecklistPathMatch {
  id: string;
  currentStatus: 'yellow';
  targetPaths: string[];
  prs: Array<{ number: number; title: string; author: string; baseRefName: string; matchedPaths: string[]; changedPaths: string[] }>;
}

export interface StaleMergedChecklistScan {
  proposals: StaleMergedChecklistGreenProposal[];
  openPathMatches: OpenChecklistPathMatch[];
  scannedMergedMainPrs: number;
  scannedOpenPrs: number;
  complete: boolean;
  incompletePrNumbers: number[];
}

// Source: GitHub CLI PR list pagination returns at most 1,000 results; report a capped scan as incomplete.
const MERGED_PR_SCAN_LIMIT = 1_000;
// Source: up to 1,000 PR bodies and file lists can exceed execFileSync's 1 MiB default; reserve 128 MiB for the JSON response.
const MERGED_PR_SCAN_MAX_BUFFER = 128 * 1024 * 1024;

/** Read-only stale-cell sweep. A match creates a review proposal; it never writes checklist evidence or status. */
export function proposeStaleMergedChecklistGreens(
  items: readonly ChecklistItem[],
  prs: readonly StaleMergedChecklistPr[],
): StaleMergedChecklistGreenProposal[] {
  const yellow = items.filter((item) => item.status === 'yellow');
  const targets = new Map(yellow.map((item) => [item.id, parseTargetPathHintLine(item.title).fragments
    .map((path) => path.trim().replace(/^`|`$/g, '')).filter(Boolean)]));
  const mentioned = (text: string, id: string): boolean => {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).test(text);
  };
  const proposals: StaleMergedChecklistGreenProposal[] = [];
  for (const item of yellow) {
    const targetPaths = targets.get(item.id) ?? [];
    if (!targetPaths.length) continue;
    const matches = prs.flatMap((pr) => {
      if (pr.state !== 'MERGED' || pr.baseRefName !== 'main' || !Array.isArray(pr.files)
        || (pr.changedFiles !== undefined && pr.changedFiles > pr.files.length)) return [];
      const changedPaths = [...new Set(pr.files.map((file) => file.path))];
      const matchedPaths = changedPaths.filter((path) => targetPaths.includes(path));
      const text = `${pr.title}\n${pr.body ?? ''}`;
      const mentionedIds = yellow.filter((candidate) => mentioned(text, candidate.id)).map((candidate) => candidate.id);
      const cellIdMentioned = mentionedIds.includes(item.id);
      const matchKind = matchedPaths.length ? 'target-path' as const : 'cell-id-path-mismatch' as const;
      // A target-path hit is primary evidence even when the PR names another cell; an ID-only
      // mismatch is surfaced separately as a wording repair, never as a green suggestion.
      if (!matchedPaths.length && !cellIdMentioned) return [];
      const ambiguousWith = yellow.filter((candidate) => candidate.id !== item.id
        && (targets.get(candidate.id) ?? []).some((path) => matchedPaths.includes(path)))
        .map((candidate) => candidate.id);
      return [{ number: pr.number, title: pr.title, mergedAt: pr.mergedAt, matchedPaths,
        changedPaths, matchKind, cellIdMentioned, ambiguousWith, evidenceRef: `#${pr.number}` }];
    }).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt) || b.number - a.number);
    const pathMatches = matches.filter((match) => match.matchKind === 'target-path');
    const pathMismatches = matches.filter((match) => match.matchKind === 'cell-id-path-mismatch');
    for (const [proposalKind, rows] of [['green', pathMatches], ['target-path-repair', pathMismatches]] as const) {
      if (rows.length) proposals.push({ id: item.id, status: 'proposed', proposalKind,
        currentStatus: 'yellow', targetPaths, prs: rows });
    }
  }
  return proposals;
}

/** Open PR path hits identify active work and never imply checklist completion. */
export function findOpenChecklistPathMatches(
  items: readonly ChecklistItem[],
  prs: readonly StaleMergedChecklistPr[],
): OpenChecklistPathMatch[] {
  const yellow = items.filter((item) => item.status === 'yellow');
  const targets = new Map(yellow.map((item) => [item.id, parseTargetPathHintLine(item.title).fragments
    .map((path) => path.trim().replace(/^`|`$/g, '')).filter(Boolean)]));
  return yellow.flatMap((item) => {
    const targetPaths = targets.get(item.id) ?? [];
    if (!targetPaths.length) return [];
    const matches = prs.flatMap((pr) => {
      if (pr.state !== 'OPEN' || !Array.isArray(pr.files)
        || (pr.changedFiles !== undefined && pr.changedFiles > pr.files.length)) return [];
      const changedPaths = [...new Set(pr.files.map((file) => file.path))];
      const matchedPaths = changedPaths.filter((path) => targetPaths.includes(path));
      if (!matchedPaths.length) return [];
      return [{ number: pr.number, title: pr.title, author: pr.author?.login ?? 'unknown', baseRefName: pr.baseRefName,
        matchedPaths, changedPaths }];
    }).sort((a, b) => a.number - b.number);
    return matches.length ? [{ id: item.id, currentStatus: 'yellow' as const, targetPaths, prs: matches }] : [];
  });
}

/** Fetch merged-main PR changed files and return review proposals without writing checklist data. */
export type MergedMainPrReader = (cwd: string, args: readonly string[]) => StaleMergedChecklistPr[];

function readMergedMainPrs(cwd: string, args: readonly string[]): StaleMergedChecklistPr[] {
  const raw = execFileSync('gh', [...args], { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: MERGED_PR_SCAN_MAX_BUFFER });
  return JSON.parse(raw) as StaleMergedChecklistPr[];
}

export function collectStaleMergedChecklistProposals(
  version: string,
  cwd: string,
  readPrs: MergedMainPrReader = readMergedMainPrs,
): StaleMergedChecklistScan {
  try {
    const mergedPrs = readPrs(cwd, ['pr', 'list', '--state', 'merged', '--base', 'main', '--limit', String(MERGED_PR_SCAN_LIMIT),
      '--json', 'number,state,baseRefName,title,body,mergedAt,files,changedFiles']);
    const openPrs = readPrs(cwd, ['pr', 'list', '--state', 'open', '--limit', String(MERGED_PR_SCAN_LIMIT),
      '--json', 'number,state,baseRefName,title,body,mergedAt,files,changedFiles,author']);
    const incompletePrNumbers = [...mergedPrs, ...openPrs].filter((pr) => pr.changedFiles !== undefined && Array.isArray(pr.files)
      && pr.files.length < pr.changedFiles).map(({ number }) => number);
    const items = listChecklist(version).items;
    return { proposals: proposeStaleMergedChecklistGreens(items, mergedPrs), openPathMatches: findOpenChecklistPathMatches(items, openPrs),
      scannedMergedMainPrs: mergedPrs.length, scannedOpenPrs: openPrs.length,
      complete: mergedPrs.length < MERGED_PR_SCAN_LIMIT && openPrs.length < MERGED_PR_SCAN_LIMIT && incompletePrNumbers.length === 0,
      incompletePrNumbers: [...new Set(incompletePrNumbers)] };
  } catch (error) {
    throw new Error(`merged-main PR 경로를 조회하지 못했다: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

function readMergedPr(number: number, cwd: string): NonNullable<MergedPrChecklistDeps['readPr']> extends (number: number, cwd: string) => infer T ? T : never {
  return JSON.parse(execFileSync('gh', ['pr', 'view', String(number), '--json', 'state,baseRefName,title,body,mergedAt,url,headRefOid,files'], { cwd, encoding: 'utf8', timeout: 30_000 }));
}

/** A confirmed main merge is the only entry. The existing checklist matcher owns PR-to-cell decisions. */
export function syncMergedPrChecklist(number: number, cwd: string, goalFile?: string, deps: MergedPrChecklistDeps = {}): void {
  const log = deps.log ?? debug.log.bind(debug);
  const pr = (deps.readPr ?? readMergedPr)(number, cwd);
  if (pr.state !== 'MERGED' || pr.baseRefName !== 'main') return;
  const merged: MergedChecklistPr = { number, title: pr.title, body: pr.body, mergedAt: pr.mergedAt };
  const versions = deps.versions?.() ?? (() => {
    let recorded: string[] = [];
    try { recorded = readdirSync(join(releaseLedgerRoot(), 'release')).filter((version) => /^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/.test(version)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    return [...new Set([...assignedVersions(), ...recorded])];
  })();
  let goal: string | undefined;
  if (goalFile) {
    try { goal = readFileSync(goalFile, 'utf8'); }
    catch (error) { log('release.checklist', 'merged-pr-goal-unreadable', { pr: number, goalFile, error: String(error) }); }
  }
  // The audit matcher owns explicit-label and evidence decisions on both PR surfaces.
  // The shared matcher only accepts a whole `칸: X` line. A designated label in the body (`칸: X — …` at a line head)
  // or in the title is restated as such a line; prose mentions are not (the audit command's contract is unchanged).
  // Goal-file ids join that set: `칸: X` lines plus `- 칸 id: A · B` declarations (not-declared excluded).
  const fromBody = goalCells(pr.body ?? '');
  const fromTitle = titleCells(pr.title);
  const fromGoal = goal ? goalFileCells(goal) : new Set<string>();
  const designated = [...new Set([...fromBody, ...fromTitle, ...fromGoal])];
  // A TA card's bound checklist criterion owns its postland verdict. A prose completion
  // declaration cannot turn that cell green before the measured TA judgment runs.
  let taClosedId: string | null = null;
  let taBoundIds = new Set<string>();
  let taBindingUnreadable = false;
  try {
    taBoundIds = new Set((deps.candidateTaskCells ?? postland().candidateMergedTaskCells)(number));
    if (pr.url && pr.headRefOid) for (const id of (deps.boundTaskCells ?? postland().boundMergedTaskCells)({ number, url: pr.url })) taBoundIds.add(id);
  } catch (error) { taBindingUnreadable = true; log('release.checklist', 'postland-binding-unreadable', { pr: number, error: String(error) }); }
  if (pr.url && pr.headRefOid && !taBindingUnreadable) {
    try {
      taClosedId = (deps.closeTaskCard ?? postland().closeMergedTaskCard)({ ...pr, number, url: pr.url, headRefOid: pr.headRefOid }, cwd, { versions: [...new Set(versions)] });
      if (taClosedId) taBoundIds.add(taClosedId);
    } catch (error) { log('release.checklist', 'postland-card-error', { pr: number, ids: [...taBoundIds], error: String(error) }); }
  }
  for (const id of designated) {
    log('release.checklist', 'merged-pr-cell-source', {
      pr: number,
      id,
      source: fromBody.has(id) ? 'body' : fromTitle.has(id) ? 'title' : 'goal',
    });
  }
  // Only the restated labels go to the matcher — raw body text (quotes, fences, indented code) never does.
  const prForMatch = { ...merged, title: '', body: designated.map((id) => `칸: ${id}`).join('\n') };
  const matches = [...new Set(versions)].flatMap((version) => {
    const snapshot = (deps.checklist ?? listChecklist)(version);
    // The audit excludes green/done; evidence still applies to already-green cells.
    const candidates = snapshot.items.map((item) => ({ ...item, status: 'yellow' as const }));
    return landedButYellow(candidates, [prForMatch])
      .filter((row) => row.prs.some((p) => p.basis === 'cell-line'))
      .map((row) => ({ version, snapshot, row }));
  });
  const counts = new Map<string, number>();
  for (const { row } of matches) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  for (const [id, count] of counts) {
    if (count > 1) log('release.checklist', 'merged-pr-cell-ambiguous', { pr: number, id, versions: matches.filter((match) => match.row.id === id).map((match) => match.version) });
  }
  for (const { version, snapshot, row } of matches) {
    if (counts.get(row.id) !== 1) continue;
    for (const { id, ref } of taClosedId === row.id ? [] : evidencePlan([row])) {
      (deps.addEvidence ?? evidenceAdd)(id, version, ref, 'harness', snapshot.released, snapshot.dev);
      log('release.checklist', 'merged-pr-evidence-added', { version, id, pr: number, ref });
    }
    const cell = snapshot.items.find((item) => item.id === row.id)!;
    if (!taBindingUnreadable && !taBoundIds.has(row.id) && cell.status !== 'green' && cell.status !== 'done') {
      try {
        (deps.judgeLanded ?? judgeLandedCell)({ version, id: row.id, title: cell.title, pr: number }, { cwd });
      } catch (error) {
        try { log('release.checklist', 'landed-green-error', { version, id: row.id, pr: number, error: String(error) }); } catch { /* Judgment remains fail-soft. */ }
      }
    }
    if (!taBindingUnreadable && !taBoundIds.has(row.id) && goal && declaresCompletion(goal)) {
      if (!goalCells(goal).has(row.id)) {
        log('release.checklist', 'merged-pr-status-skipped', { version, id: row.id, pr: number, reason: 'goal-does-not-name-cell' });
        continue;
      }
      const from = snapshot.items.find((item) => item.id === row.id)!.status;
      if (from !== 'green' && from !== 'done') {
        (deps.setStatus ?? setItem)(version, row.id, { status: 'green' }, 'harness');
        log('release.checklist', 'merged-pr-status-green', { version, id: row.id, pr: number, from, to: 'green' });
      }
    }
  }
  const found = new Set(matches.map(({ row }) => row.id));
  const missing = [...new Set(designated)].filter((id) => !found.has(id));
  if (!designated.length) log('release.checklist', 'merged-pr-cell-not-found', { pr: number });
  for (const id of missing) log('release.checklist', 'merged-pr-cell-not-found', { pr: number, id });
}

/** Production merge entry: reconcile synchronously, then await idempotent PR-body feedback before returning. */
export async function syncMergedPrChecklistWithFeedback(
  number: number,
  cwd: string,
  goalFile?: string,
  deps: MergedPrChecklistDeps = {},
): Promise<Awaited<ReturnType<typeof recordMergedTaskImplFindings>>> {
  const pr = (deps.readPr ?? readMergedPr)(number, cwd);
  syncMergedPrChecklist(number, cwd, goalFile, { ...deps, readPr: () => pr });
  if (pr.url && pr.headRefOid) {
    return await postland().recordMergedTaskImplFindings({ ...pr, number, url: pr.url, headRefOid: pr.headRefOid }, cwd,
      { ...(deps.feedbackStatePath ? { statePath: deps.feedbackStatePath } : {}),
        ...(deps.feedbackFollowUp ? { followUp: deps.feedbackFollowUp } : {}) });
  }
  return null;
}

const LABEL_IDS = '([A-Za-z0-9_-]+(?:[ \\t]*(?:,|·)[ \\t]*[A-Za-z0-9_-]+)*)';
const LABEL_END = '(?=[ \\t]*$|[ \\t]+[—–·(-])';
const DESIGNATION = new RegExp(`^ {0,3}(?:#{1,6}[ \\t]+|[-*][ \\t]+)?칸[ \\t]*:[ \\t]*${LABEL_IDS}${LABEL_END}`);

function idsInLabel(captured: string): string[] {
  return captured.split(/[,·]/).map((id) => id.trim()).filter(Boolean);
}

/** Lines of a Markdown document outside fenced code (closed only by the same marker, at least as long), 4-space
 *  indented code and `>` quotes — the only lines that may designate a cell or declare completion. */
function proseLines(text: string): string[] {
  const lines: string[] = [];
  let fence: { char: string; length: number } | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (marker && marker[1]![0] === fence.char && marker[1]!.length >= fence.length && line.trim() === marker[1]) fence = null;
      continue;
    }
    if (marker) { fence = { char: marker[1]![0]!, length: marker[1]!.length }; continue; }
    if (/^( {4}|\t)/.test(line) || /^ {0,3}>/.test(line)) continue;
    lines.push(line);
  }
  return lines;
}

/** Cell ids a document designates on a line head: `칸: X[, Y]` or `칸: X · Y`, optionally after a heading or list marker. */
export function goalCells(goal: string): Set<string> {
  const ids = new Set<string>();
  for (const line of proseLines(goal)) {
    const label = DESIGNATION.exec(line);
    if (!label) continue;
    for (const id of idsInLabel(label[1]!)) ids.add(id);
  }
  return ids;
}

/** Goal-file designations: `칸:` lines plus `- 칸 id: A · B` declarations (same shape as goalChecklistIds). */
function goalFileCells(goal: string): Set<string> {
  const ids = goalCells(goal);
  for (const line of proseLines(goal)) {
    if (!line.startsWith('- 칸 id: ')) continue;
    const declared = line.slice('- 칸 id: '.length).trim();
    if (!declared || declared === 'not declared') continue;
    for (const id of declared.split(' · ')) {
      const trimmed = id.trim();
      if (trimmed) ids.add(trimmed);
    }
  }
  return ids;
}

/** `이 칸 완료` counts only as a standalone prose line, not inside code or a quote. */
export function declaresCompletion(goal: string): boolean {
  return proseLines(goal).some((line) => /^\s*이 칸 완료\s*$/.test(line));
}

/** A PR title is one authored line: `칸: X — …` may follow a short prefix such as `[TC]` or 「…」. */
export function titleCells(title: string): Set<string> {
  const ids = new Set<string>();
  for (const label of title.matchAll(new RegExp(`(?<![A-Za-z0-9가-힣])칸[ \\t]*:[ \\t]*${LABEL_IDS}${LABEL_END}`, 'g'))) {
    for (const id of idsInLabel(label[1]!)) ids.add(id);
  }
  return ids;
}
