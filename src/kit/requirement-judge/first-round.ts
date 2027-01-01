// FIRST-ROUND-CLOSED-COUNTS (CEO 12-14: the first round fixes the core findings of a pull request once, later rounds only ask whether they are closed). The
// review command follows it and refuses another round when all are closed. The judge did not: it asked for a clear review that nobody could give any more
// (12-31: 32 landed pull requests whose review had closed every first core, among them 5 of 53 cells that had nothing else open).
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { classifyMainMergeOnlyCapExemptHead } from '../../agent-substrate/main-merge-only.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { openR1Core, readPrReviewRows, readR1Eval } from '../review-loop/r1-eval.js';
import { isUnfinished, SECURITY4, type ReviewFinding } from '../review-loop/proof.js';
import { ordinaryWords } from './marked-edge.js';

/** Every core finding of the first round is recorded as closed by the review of this very head. */
export interface FirstRoundClosed { readonly cores: number; readonly firstHead: string; readonly at: string;
  /** The head that was reviewed, when the landed one only adds main to it. */
  readonly reviewedHead?: string }

const list = (v: unknown): unknown[] | null => (v === undefined || v === null ? [] : Array.isArray(v) ? v : null);

/** `row` is the saved review of the landed head. Anything unread, open, unfinished, or about secrets, permissions, money, deletion or customers = undefined. */
export function firstRoundClosed(row: Readonly<Record<string, unknown>>, head: string): FirstRoundClosed | undefined {
  if (row.reviewed !== true || row.invalid || row.invalidFindings || row.headCommit !== head || row.reviewScope === 'security-4' || typeof row.at !== 'string'
    || !['pass', 'warn'].includes(String(row.verdict).toLowerCase())) return undefined;
  const r1 = readR1Eval(row.r1Eval), gate = row.r1Gate as { open?: unknown; closed?: unknown } | null | undefined;
  if (!r1?.core.length || r1.head.toLowerCase() === head.toLowerCase() || !Array.isArray(gate?.open) || !Array.isArray(gate.closed)) return undefined;
  // The answer of the review command itself: which first cores are open after this round.
  const saved = { file: '', head, at: row.at, row: row as Record<string, unknown> };
  if (openR1Core([saved], { r1, row: { ...saved, head: r1.head }, source: 'saved' }, (a, b) => a === b).length) return undefined;
  const closed = gate.closed; if (!r1.core.every(c => closed.includes(c.text))) return undefined;
  const must = list(row.mustFix), security = list(row.securityFindings), findings = list(row.findings) as ReviewFinding[] | null;
  if (!must || must.length || !security || security.length || !findings || findings.some(f => typeof f?.text !== 'string' || isUnfinished(f))) return undefined;
  const kind = (f: ReviewFinding): string => String((f as { category?: unknown }).category ?? (f as { securityClass?: unknown }).securityClass ?? '').toLowerCase();
  if (findings.some(f => SECURITY4.includes(kind(f))) || ![...r1.core.map(c => c.text), ...findings.filter(f => f.class === 'core').map(f => f.text)].every(ordinaryWords)) return undefined;
  return { cores: r1.core.length, firstHead: r1.head, at: row.at };
}

let saved: { dir: string; at: number; names: Map<string, string[]> } | undefined;
/** The saved reviews by pull request. The folder holds 68,000 files, so it is listed again only when it changed. */
function savedNames(root: string, pr: number): string[] {
  const dir = join(root, 'review-results'), at = statSync(dir).mtimeMs;
  if (saved?.dir !== dir || saved.at !== at) {
    const names = new Map<string, string[]>();
    for (const name of readdirSync(dir)) { const n = /-(\d+)-[0-9a-f]{12}\.json$/u.exec(name)?.[1]; if (n) { const all = names.get(n); if (all) all.push(name); else names.set(n, [name]); } }
    saved = { dir, at, names };
  }
  return saved.names.get(String(pr)) ?? [];
}

/** The review of the landed head itself. When there is none, the last review before it counts, but only where the
 *  landed head is measured to be that head with main merged into it and nothing else, the question the review command asks before it refuses another round. */
export function firstRoundAt(root: string, pr: number, landed: string, repo?: string): FirstRoundClosed | undefined {
  try {
    const rows = readPrReviewRows(pr, root, savedNames(root, pr)), own = rows.find(r => r.head === landed);
    if (own) return firstRoundClosed(own.row, landed);
    const last = rows.at(-1), closed = last && firstRoundClosed(last.row, last.head); if (!closed) return undefined;
    if (!repo) return undefined;
    const git = gitAt(repo), main = git(['rev-parse', '--verify', 'origin/main']); if (main.status !== 0) return undefined;
    const only = classifyMainMergeOnlyCapExemptHead([{ head: last.head, reviewedAt: Date.parse(last.at) }], landed, 'main', main.stdout.trim(), (args, timeoutMs) => git(args, { timeoutMs }));
    return only === landed ? { ...closed, reviewedHead: last.head } : undefined;
  } catch { return undefined; }
}

export const firstRoundNote = (pr: number, r: FirstRoundClosed): string =>
  `#${pr} all r1 cores are closed (${r.cores} of the first review ${r.firstHead.slice(0, 12)}, closed ${r.at}${r.reviewedHead ? ` at ${r.reviewedHead.slice(0, 12)}, the landed head only adds main` : ''}): counted as a clear review`; // not-policy: length of a short commit name
