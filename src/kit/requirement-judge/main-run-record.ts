// A-REAL-RUN-ON-MAIN-PROVES-A-GONE-FAULT — a row that says «this recorded red test is gone» is proven by the run of exactly that test on main.
// S: 12-29, the reader refused cells whose one promise is that a red test passes again. C: a scene cannot measure it, the test itself can. Q: which run counts?
// A: the one the desk made on two servers, on a main that holds every landing the cell cites, of the same file and name, ended by itself, with no check of
//    the test taken away, while the file is the same on main. DIRECTOR 12-29. Everything else is no record, and the reader answers as before.
// 세 얼굴: 관측 = one sealed line a run (commit, command, end, time) · 판단 근거 = the checks below · 수복과 인계 = a changed test file asks for a new run.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { sealedOnly, sealRecord } from '../undo-records/seal.js';

export interface MainRunWitness { readonly host: string; readonly command: string; readonly rc: number; readonly endedAt: string }
export interface MainRun {
  readonly v: 1; readonly kind: 'main-run'; readonly cell: string; readonly test: string; readonly main: string;
  readonly landings: readonly { readonly pr: number; readonly commit: string }[]; readonly runs: readonly MainRunWitness[]; readonly at: string;
}
const WITNESSES = 2; // not-policy: one server can pass a test that another one fails
const FULL = /^[0-9a-f]{40}$/u;
const fileOf = (root: string): string => join(root, 'undo-records', 'main-runs.jsonl');

export function writeMainRun(root: string, run: MainRun): void {
  mkdirSync(join(root, 'undo-records'), { recursive: true, mode: 0o700 });
  appendFileSync(fileOf(root), JSON.stringify(sealRecord(root, run)) + '\n', { mode: 0o600 });
}

/** The sentences the maker of these cells writes. The first names no test: the body of the cell does. */
const REPRODUCE = 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.';
const NAMED = /^(?:This recorded failure does not come back|The check that failed runs on main after the repair): (.+)$/su;
/** Does this row promise only that `test` is no longer red? */
export function rowSaysGone(text: string, test: string): boolean {
  const said = text.trim().replace(/^[\w-]+: (?=The check that failed runs)/u, '');
  if (said === REPRODUCE) return true;
  const named = NAMED.exec(said)?.[1]?.trim();
  return !!named && (named === test || (named.startsWith(`${test.split(' > ')[0]} > `) && named.length > 80 && test.startsWith(named))); // not-policy: the maker cuts long names
}

/** One view of the runs per judge round: when the record was made, or undefined for «no record that holds». */
export function mainRunRound(repo: string, main: string, storeRoot: () => string) {
  const latest = new Map<string, MainRun>();
  try {
    const root = storeRoot();
    const lines = readFileSync(fileOf(root), 'utf8').split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line) as MainRun]; } catch { return []; } });
    for (const run of sealedOnly(root, lines).records) latest.set(run.cell, run);
  } catch { /* no store, no record */ }
  const git = gitAt(repo), stands = new Map<string, boolean>();
  const holds = (run: MainRun): boolean => {
    const key = JSON.stringify(run);
    if (!stands.has(key)) {
      const path = run.test.split(' > ')[0]!, blob = (commit: string) => { const r = git(['rev-parse', '--verify', `${commit}:${path}`]); return r.status === 0 ? r.stdout.trim() : null; };
      const inMain = (commit: string, of: string) => FULL.test(commit) && git(['merge-base', '--is-ancestor', commit, of]).status === 0;
      const now = blob(main);
      stands.set(key, run.v === 1 && run.kind === 'main-run' && inMain(run.main, main) && now !== null && now === blob(run.main)
        && run.landings.every(l => inMain(l.commit, run.main))
        && new Set(run.runs.map(r => r.host)).size >= WITNESSES && run.runs.every(r => !!r.host && !!r.command && Number.isInteger(r.rc) && Number.isFinite(Date.parse(r.endedAt))));
    }
    return stands.get(key)!;
  };
  return Object.assign((cell: string, test: string | null, prs: readonly number[], text: string): string | undefined => {
    const run = latest.get(cell);
    if (!run || !test || run.test !== test || !prs.length || !rowSaysGone(text, test)) return undefined;
    return prs.every(pr => run.landings.some(l => l.pr === pr)) && holds(run) ? run.at : undefined;
  }, { fingerprint: (cell: string): string => { const run = latest.get(cell); return run ? createHash('sha256').update(JSON.stringify(run)).digest('hex').slice(0, 16) : ''; } }); // not-policy: length of a short mark
}
