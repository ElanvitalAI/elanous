// GONE-TYPE-ERRORS-ARE-READ-FROM-THE-MAIN-CHECK — a cell of recorded type errors is read against the full check of main that runs anyway.
// S: every error the train's check of main finds becomes a cell. C: on 12-29 main had none of them any more and 196 such cells stood open: nobody read
// the check back. Q: when is a recorded error gone? A: two full checks in a row, on two servers, each ended by itself with exit 0 over a counted list of
// files, on mains that hold the record's own main, and every named file is still one the check reads. What such a check cannot see is said in the row.
// A cell without a landing ends as done, never green. A cell with a landing stays with the judge, which gets the check and the landed change to read.
// 세 얼굴: 관측 = one line a round in gone-faults-rounds.jsonl · 판단 근거 = land-rail/main-types.jsonl · 수복과 인계 = a reason for every cell that stays.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mainTypesLog } from '../land-graph/train/main-types.js';
import { restrictedCell } from '../kit/requirement-judge/contract-review.js';
import { promiseOrdinary, recordPathsEligible } from '../kit/requirement-judge/record-eligibility.js';
import { completeGoneFault, listChecklist, type ChecklistItem } from './checklist.js';
import { evidencePrRefs } from './green-triage.js';

export interface TypeCheck { readonly at: string; readonly head: string; readonly host: string; readonly files: number; readonly by?: string }
export interface GoneTypeAnswer { readonly cell: string; readonly closed: boolean; readonly why: string }
export const TYPES_NOT_LOOKED_AT = 'not looked at: whether an `any`, a cast, an ignore line or a weaker type hides an error';
const FULL = /^[0-9a-f]{40}$/u;
const CELL = /^MAIN-TYPES-[0-9A-F]{12}$/u;

/** The two newest full checks of main when both are clean and came from two servers. One error, one unfinished run or one uncounted run between them = none. */
export function cleanChecks(log: string): readonly [TypeCheck, TypeCheck] | string {
  const rows = log.split('\n').filter(line => line.trim()).flatMap(line => { try { return [JSON.parse(line) as Record<string, unknown>]; } catch { return []; } }).reverse();
  const found: TypeCheck[] = [];
  for (const row of rows) {
    if (row.verdict === 'unmeasured') { if (!found.length) return 'the last check of main did not end by itself'; continue; }
    if (row.errors !== 0) return `the check of main ${String(row.head).slice(0, 12)} counts ${String(row.errors)} errors`;
    if (row.rc !== 0 || typeof row.files !== 'number' || row.files < 1) return `the check of main ${String(row.head).slice(0, 12)} says no exit 0 over a counted list of files`;
    if (typeof row.head !== 'string' || !FULL.test(row.head) || typeof row.host !== 'string' || !row.host || typeof row.at !== 'string') return 'a check of main cannot be read';
    if (found.some(one => one.host === row.host)) continue;
    found.push({ at: row.at, head: row.head, host: row.host, files: row.files, ...(typeof row.by === 'string' ? { by: row.by } : {}) });
    if (found.length === 2) return [found[0]!, found[1]!]; // not-policy: two servers, as for a test
  }
  return 'two servers are needed';
}

/** The two sentences the check of main writes into such a cell. */
export const aboutTypes = (row: string): boolean => /^(?:C1: )?Main has none of these errors\. /u.test(row) || /^(?:[\w -]+: )?The shipped path meets the state that TRAIN-MANAGER saw at main-types:/u.test(row);

/** The errors a record names, one a line, and the main they were seen on. */
export function recordedTypeErrors(cell: Pick<ChecklistItem, 'body'>): { readonly errors: readonly string[]; readonly head: string | null } {
  const body = cell.body ?? '';
  return { errors: [...body.matchAll(/^\S+?\.tsx?: error TS\d+: .+$/gmu)].map(m => m[0]), head: / head ([0-9a-f]{40})\b/u.exec(body)?.[1] ?? null };
}

/** Why the two checks say nothing about these errors, or null when both read every file that is still there. */
export function typesUnread(repo: string, checks: readonly TypeCheck[], recorded: ReturnType<typeof recordedTypeErrors>): string | null {
  const git = (args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20_000, maxBuffer: 64 << 20 });
  if (!recorded.errors.length || !recorded.head) return 'the record names no error or no main';
  const old = checks.find(one => git(['merge-base', '--is-ancestor', recorded.head!, one.head]).status !== 0);
  if (old) return `main ${old.head.slice(0, 12)} does not hold the main of the record`;
  const files = [...new Set(recorded.errors.map(error => error.slice(0, error.indexOf(': error '))))];
  for (const one of checks) {
    let include: Bun.Glob[], exclude: Bun.Glob[];
    try {
      const settings = JSON.parse(git(['show', `${one.head}:tsconfig.json`]).stdout) as { include: string[]; exclude?: string[] };
      include = settings.include.map(glob => new Bun.Glob(glob)); exclude = (settings.exclude ?? []).map(glob => new Bun.Glob(glob));
    } catch { return 'the settings of the check cannot be read'; }
    const there = git(['ls-tree', '--name-only', one.head, '--', ...files]);
    if (there.status !== 0) return 'main cannot be read';
    const missed = there.stdout.split('\n').filter(Boolean).find(file => !include.some(glob => glob.match(file)) || exclude.some(glob => glob.match(file)));
    if (missed) return `the check does not read ${missed} by its own list`;
  }
  return null;
}

/** The checks and the landed change for the reader of a cell with a landing, or null. It proves that the errors are gone and nothing else. */
export function typeEvidence(repo: string, log: string, cell: Pick<ChecklistItem, 'id' | 'body'>, landings: readonly (string | null | undefined)[]): { readonly check: string; readonly change: string; readonly same: string } | null {
  if (!CELL.test(cell.id) || !landings.length || landings.some(commit => !commit || !FULL.test(commit))) return null;
  const checks = cleanChecks(log), recorded = recordedTypeErrors(cell);
  if (typeof checks === 'string' || typesUnread(repo, checks, recorded)) return null;
  const git = (args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20_000, maxBuffer: 64 << 20 });
  let change = '';
  for (const commit of landings) {
    if (checks.some(one => git(['merge-base', '--is-ancestor', commit!, one.head]).status !== 0)) return null;
    const diff = git(['show', '--format=', '--no-renames', '--unified=3', '-m', '--first-parent', commit!]);
    if (diff.status !== 0 || !diff.stdout.trim()) return null;
    change += diff.stdout;
  }
  if (change.length > 60_000) return null; // not-policy: what one question can hold; a cut change would hide a line
  return { change, same: recorded.errors.join('\n'), check: [`Two full type checks of main, each ended by itself with exit 0 and no error:`,
    ...checks.map(one => `main ${one.head} on ${one.host}: exit 0, ${one.files} files, 0 errors, ${one.at}`),
    `The recorded errors, absent in both:`, ...recorded.errors, TYPES_NOT_LOOKED_AT].join('\n') };
}

/** End the cells whose recorded errors are gone from main and that have no landing of their own. */
export function closeGoneTypes(version: string, o: { readonly repo: string; readonly stateRoot: string; readonly now: () => Date; readonly dryRun: boolean; /** False = this visit writes no further cell. */ readonly hasTime?: () => boolean }): GoneTypeAnswer[] {
  let checks: ReturnType<typeof cleanChecks>;
  try { checks = cleanChecks(readFileSync(mainTypesLog(o.stateRoot), 'utf8')); } catch { checks = 'the check of main has no log'; }
  return listChecklist(version).items.filter(cell => CELL.test(cell.id) && cell.status === 'yellow').map((cell): GoneTypeAnswer => {
    const stays = (why: string): GoneTypeAnswer => ({ cell: cell.id, closed: false, why });
    const recorded = recordedTypeErrors(cell), files = recorded.errors.map(error => error.slice(0, error.indexOf(': error ')));
    if (evidencePrRefs(cell.evidence ?? '').length) return stays('it has a landing: the judge reads it');
    if (!cell.contract || restrictedCell({ ...cell, contract: cell.contract }) || !promiseOrdinary(cell, cell.contract) || !recordPathsEligible(files)) return stays('a person reads it: money, secrets, permissions, deletion or customers');
    if (typeof checks === 'string') return stays(checks);
    const unread = typesUnread(o.repo, checks, recorded);
    if (unread) return stays(unread);
    const why = `type errors gone without a repair · ${recorded.errors.length} recorded, none left · ${checks.map(one => `main ${one.head.slice(0, 12)} on ${one.host}: exit 0 over ${one.files} files`).join(' · ')} · ${TYPES_NOT_LOOKED_AT} · read ${o.now().toISOString()} · not a green cell · undo: eln release checklist set ${cell.id} --version ${version} --status yellow`;
    if (o.hasTime?.() === false) return stays('this visit had no time left');
    if (!o.dryRun) try { completeGoneFault(version, cell, [cell.evidence, why].filter(Boolean).join('\n')); } catch (error) { return stays(error instanceof Error ? error.message : String(error)); }
    return { cell: cell.id, closed: true, why };
  });
}
