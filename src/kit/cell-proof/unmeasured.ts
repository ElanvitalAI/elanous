// SIGN-WITHOUT-A-NEW-RUN: main moves faster than scenes can be run again. When main moved but not at the place the landing changed, a proof of the
// last hours still signs the cell. Such a signature is a loan: it is written down, measured within three hours, and taken back when it is not green.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { changedFunctions } from '../../agent-substrate/review-changed-functions.js';
import type { gitAt } from '../../git-fs/smart-run.js';
import { sealRecord, sealedOnly } from '../undo-records/seal.js';

export const LOAN_MS = 3 * 60 * 60_000; // not-policy: DIRECTOR's rule for these signatures, 2026-12-25
const SIGNING_MS = 10 * 60_000; // not-policy: a signature that is not on the board after this long was never written
const RED_MAX = 2, OF = 100; // not-policy: more than two reds in the last hundred close this road until DIRECTOR opens it again
/** Every scene imports these two; a new scene changes the first one. What they hold for another scene says nothing about this one. */
export const SHARED_BY_ALL_SCENES: ReadonlySet<string> = new Set(['src/ux-sim/sim-world/world-registry.ts', 'src/ux-sim/sim-world/types.ts']);

type Row = { readonly v: 1; readonly at: string } & (
  | { readonly kind: 'signed'; readonly cell: string; readonly version: string; /** the main it was signed on, and the main its proof ran on */ readonly main: string; readonly proven: string }
  | { readonly kind: 'settled'; readonly cell: string; readonly signedAt: string; readonly outcome: 'green' | 'red' | 'late' | 'not-signed' }
  | { readonly kind: 'closed'; readonly mark: string; readonly red: number; readonly of: number }
  /** signed by the pull request's own receipt: one run on main is ordered behind it. It blocks nothing and takes nothing back */
  | { readonly kind: 'behind'; readonly cell: string; readonly version: string; readonly main: string }
  | { readonly kind: 'behind-said'; readonly cell: string; readonly signedAt: string; readonly outcome: 'green' | 'red' | 'not-measured' | 'not-signed' });
export type Loan = Extract<Row, { kind: 'signed' }>;
export type Behind = Extract<Row, { kind: 'behind' }>;
export interface Loans { readonly open: readonly Loan[]; /** the mark of the row that closed this road */ readonly closed?: string; readonly red: number; readonly checked: number; /** runs on main ordered behind a signature, not answered yet */ readonly behind: readonly Behind[] }

const file = (root: string): string => join(root, 'undo-records', 'signed-without-a-run.jsonl');
const write = (root: string, row: Row): void => { mkdirSync(join(root, 'undo-records'), { recursive: true, mode: 0o700 }); appendFileSync(file(root), JSON.stringify(sealRecord(root, row)) + '\n', { mode: 0o600 }); };
/** Throws when the file is there and cannot be read: a road whose loans are not known is not open. */
export function readLoans(root: string): Loans {
  let text = '';
  try { text = readFileSync(file(root), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const lines = text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Row), rows = sealedOnly(root, lines);
  if (rows.unsealed) throw new Error(`${rows.unsealed} line(s) without a seal`);
  const key = (cell: string, at: string): string => `${cell} ${at}`, settled = new Map<string, Extract<Row, { kind: 'settled' }>>();
  const answered = new Set<string>();
  let closed: string | undefined, from = '';
  for (const row of rows.records) if (row.kind === 'behind-said') answered.add(key(row.cell, row.signedAt)); else if (row.kind === 'settled') settled.set(key(row.cell, row.signedAt), row); else if (row.kind === 'closed') { closed = row.mark; from = row.at; }
  const checked = [...settled.values()].filter(row => row.at > from && (row.outcome === 'green' || row.outcome === 'red')).slice(-OF);
  return { open: rows.records.filter((row): row is Loan & { seal: string } => row.kind === 'signed' && !settled.has(key(row.cell, row.at))), ...(closed ? { closed } : {}), red: checked.filter(row => row.outcome === 'red').length, checked: checked.length,
    behind: rows.records.filter((row): row is Behind & { seal: string } => row.kind === 'behind' && !answered.has(key(row.cell, row.at))) };
}
export const lend = (root: string, loan: Omit<Loan, 'v' | 'kind'>): void => write(root, { v: 1, kind: 'signed', ...loan });

export const orderBehind = (root: string, row: Omit<Behind, 'v' | 'kind'>): void => write(root, { v: 1, kind: 'behind', ...row });
export const BEHIND_MS = 24 * 60 * 60_000; // not-policy: an answer about a day-old signature says nothing the nightly run of main does not say

/** One pass over the runs behind signatures. The green stays in every case: a red opens a repair, and no answer in a day is written down as «not measured». */
export function settleBehind(p: { readonly root: string; readonly now: Date; readonly status: (cell: string, version: string) => string | undefined;
  readonly ran: (cell: string, since: string, main: string) => 'green' | 'red' | undefined; /** opens the repair; throws when it could not */ readonly repair: (cell: string) => void }): { red: string[]; green: string[]; unmeasured: string[]; errors: string[] } {
  const out = { red: [] as string[], green: [] as string[], unmeasured: [] as string[], errors: [] as string[] };
  for (const row of readLoans(p.root).behind) try {
    const said = p.ran(row.cell, row.at, row.main), age = +p.now - Date.parse(row.at);
    if (!said && age < SIGNING_MS) continue;
    const outcome = p.status(row.cell, row.version) !== 'green' ? 'not-signed' : said ?? (age >= BEHIND_MS ? 'not-measured' : undefined);
    if (!outcome) continue;
    if (outcome === 'red') p.repair(row.cell);
    write(p.root, { v: 1, kind: 'behind-said', at: p.now.toISOString(), cell: row.cell, signedAt: row.at, outcome });
    if (outcome !== 'not-signed') out[outcome === 'not-measured' ? 'unmeasured' : outcome].push(row.cell);
  } catch (e) { out.errors.push(`${row.cell}: ${e instanceof Error ? e.message : String(e)}`); } // stays open, the next pass tries again
  return out;
}

export interface Settling {
  readonly root: string; readonly now: Date; readonly version: string;
  readonly status: (cell: string, version: string) => string | undefined;
  /** what a run on this main or a later one said, when it was measured after the signature */
  readonly measured: (cell: string, since: string, main: string) => 'green' | 'red' | undefined;
  /** the cell goes back to yellow with this line */
  readonly setBack: (cell: string, line: string, version: string) => void;
  readonly call: (mark: string, red: number, of: number) => void;
}
export interface Settled { readonly green: string[]; readonly red: string[]; readonly late: string[]; readonly closed?: string; readonly errors: string[] }
/** One pass over the loans of every board, also of one that is released: measured green stays · red or not measured in time goes back to yellow · more than two reds in a hundred close the road. */
export function settleLoans(p: Settling): Settled {
  const out = { green: [] as string[], red: [] as string[], late: [] as string[], errors: [] as string[] };
  const before = readLoans(p.root);
  for (const loan of before.open) {
    const said = p.measured(loan.cell, loan.at, loan.main), age = +p.now - Date.parse(loan.at);
    if (!said && age < SIGNING_MS) continue;
    try {
      const signed = p.status(loan.cell, loan.version) === 'green';
      if (signed ? !said && age < LOAN_MS : age < SIGNING_MS) continue;
      const outcome = !signed ? 'not-signed' : said ?? 'late';
      if (signed && outcome !== 'green') try { p.setBack(loan.cell, outcome === 'red' ? 'its scene is red on main: this signature was given without a new run' : 'it was signed without a new run and not measured again within three hours', loan.version); }
      catch (e) { if (loan.version === p.version) throw e; out.errors.push(`${loan.cell} stays green on the closed board ${loan.version}: ${e instanceof Error ? e.message : String(e)}`); }
      write(p.root, { v: 1, kind: 'settled', at: p.now.toISOString(), cell: loan.cell, signedAt: loan.at, outcome });
      if (outcome !== 'not-signed') out[outcome].push(loan.cell);
    } catch (e) { out.errors.push(`${loan.cell}: ${e instanceof Error ? e.message : String(e)}`); } // stays open, the next pass tries again
  }
  const { red, checked } = readLoans(p.root);
  if (red <= RED_MAX) return out;
  const mark = createHash('sha256').update(`${p.now.toISOString()} ${red}`).digest('hex').slice(0, 12); // not-policy: length of a short mark
  write(p.root, { v: 1, kind: 'closed', at: p.now.toISOString(), mark, red, of: checked });
  p.call(mark, red, checked);
  return { ...out, closed: mark };
}

const COUNTS = 12; // not-policy: a shorter line, a bracket for one, names no place
const silent = (line: string): boolean => /^(?:$|\/\/|\/\*|\*|import\b.*from\b.*;$)/u.test(line.trim());
/** Does the text the landing wrote into this file still stand, and did no function that holds it change between the two commits?
 *  False when the functions cannot be told: another language, a line outside a function, or lines that were only taken out. */
export function placeStands(git: ReturnType<typeof gitAt>, landing: { readonly parent: string; readonly commit: string }, path: string, proven: string, main: string): boolean {
  const show = (commit: string): string | null => { const r = git(['show', `${commit}:${path}`]); return r.status === 0 ? r.stdout : null; };
  const before = show(proven), after = show(main), diff = git(['diff', '-U0', '--no-renames', '--no-ext-diff', landing.parent, landing.commit, '--', path]);
  if (before === null || after === null || diff.status !== 0) return false;
  const lines = before.split('\n'), today = new Set(after.split('\n').map(line => line.trim())), places = new Set<number>();
  const hunks = diff.stdout.split(/^@@ .*$/mu).slice(1).map(hunk => hunk.split('\n').filter(line => line.startsWith('+')).map(line => line.slice(1).trim()));
  if (!hunks.length) return false;
  for (const hunk of hunks) {
    if (!hunk.length || hunk.some(line => !today.has(line))) return false;
    const spoken = hunk.filter(line => !silent(line));
    if (!spoken.length) continue;
    const named = spoken.filter(line => line.length >= COUNTS);
    if (!named.length) return false;
    for (const text of named) { const at = lines.flatMap((line, i) => line.trim() === text ? [i + 1] : []); if (!at.length) return false; at.forEach(n => places.add(n)); }
  }
  const at = [...places].sort((a, b) => a - b), starts = [0];
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
  if (!at.length) return true;
  const spans = changedFunctions(path, before, at.map(n => `@@ -${n} +${n} @@\n+${lines[n - 1]}`).join('\n'));
  return at.every(n => spans.some(span => { const first = starts[n - 1]! + lines[n - 1]!.length - lines[n - 1]!.trimStart().length; return span.start <= first && first < span.end; }))
    && spans.every(span => after.includes(before.slice(span.start, span.end)));
}
