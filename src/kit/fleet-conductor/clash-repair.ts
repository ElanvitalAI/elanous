// A-GIVEN-UP-CLASH-GETS-ITS-REPAIR — a pull request that clashes with main and that the clash line gave up gets one repair of the fleet.
// S: a green pull request clashes with main. The clash line of the landing (head-move) tries to solve it, and after its tries it gives the head up.
// C: 1 January 11:45: 17 green pull requests stood so, and the landing passed each of them over in every round. Eleven had a repair goal that had ended at
//    their queue row («a receipt at its head: the owner's lane, never pushed»): the row waits for a new head, and only the repair makes one. Five had a
//    repair that had ended well, and main moved afterwards. The scan that should find such pull requests (conflict-route.ts) measures all of them
//    against one main and drops the answer when main moves: none of 996 looks in five days reopened a repair.
// A: the clash line's own record says which head it gave up. The clash is looked at once more against the present main, for these heads only, and then the
//    ended goal is opened again by the step that does it today (reopenConflictedRepairs), within its limit. At that head the queue row forbids nothing.
// 세 얼굴: 관측 = `conflict-repair-reopened` in events.jsonl / 판단 = the last row of the head in head-moves.jsonl and `git merge-tree` against the present main /
// 수복 = the repair, whose new head makes its own queue row; a head that the line tries again is the line's, as before.
import { spawnSync } from 'node:child_process';
import { history } from '../../land-graph/smart-merge/head-move.js';
import { guardedClash } from '../../land-graph/smart-merge/server-brains.js';

export interface GivenUpClash { readonly head: string; readonly why: string }
export interface SeenClash { readonly pr: number; readonly head: string; readonly main: string; readonly evidence: string; readonly current: true; readonly given: true }

/** The pull requests whose newest row in the clash line says «given up», with the head it stands for. A head that waits, is being solved or was solved is not in it. */
export function givenUpClashes(stateRoot: string): ReadonlyMap<number, GivenUpClash> {
  const last = new Map(history(stateRoot).map(r => [r.pr, r]));
  return new Map([...last.values()].filter(r => r.event === 'clash' && !r.needsPerson).map(r => [r.pr, { head: r.head, why: r.why ?? '' }]));
}

const LOOKS = 12; // not-policy: local git questions in one turn, each under a second
const LOOK_MS = 20_000; // not-policy: one local git question before the turn
/** The files in which this head clashes with the present main · null = it merges, or that could not be read: then nothing is opened. */
export function clashFiles(cwd: string, main: string, head: string, remote = 'origin'): string[] | null {
  const git = (...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: LOOK_MS });
  for (const commit of [main, head])
    if (git('cat-file', '-e', `${commit}^{commit}`).status !== 0 && git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, commit).status !== 0) return null;
  const r = git('merge-tree', '--write-tree', '--name-only', '--no-messages', main, head);
  const files = r.status === 1 ? r.stdout.trim().split('\n').slice(1).map(f => f.trim()).filter(Boolean) : [];
  return files.length ? files : null;
}

/** The given-up heads that still are the open, free pull request and still clash. A few are looked at in each turn. */
export function clashesSeen(o: {
  given: ReadonlyMap<number, GivenUpClash>; main: string; /** how many more repairs may be opened */ room: number; /** each turn begins at another head, so none is never looked at */ turn: number;
  /** its repair has ended, or it has none */ ended(pr: number): boolean;
  open(pr: number): { state: string; head: string; isDraft?: boolean } | null;
  held(pr: number): boolean; files(main: string, head: string): string[] | null;
  /** a sensitive file is a person's, as it is for the clash line: said, not opened */ person(pr: number, files: readonly string[]): void;
}): SeenClash[] {
  const out: SeenClash[] = [];
  if (o.room <= 0) return out;
  const free = [...o.given].filter(([pr, g]) => {
    if (!o.ended(pr)) return false;
    const view = o.open(pr);
    return view?.state === 'OPEN' && !view.isDraft && view.head === g.head && !o.held(pr);
  });
  const from = free.length ? o.turn % free.length : 0;
  for (const [pr, g] of [...free.slice(from), ...free.slice(0, from)].slice(0, LOOKS)) {
    if (out.length >= o.room) break;
    const files = o.files(o.main, g.head);
    if (!files) continue;
    const guarded = guardedClash(files);
    if (guarded.length) { o.person(pr, guarded); continue; }
    out.push({ pr, head: g.head, main: o.main, evidence: `main ${o.main} conflicts with head ${g.head}: ${files.join(', ')}`, current: true, given: true });
  }
  return out;
}
