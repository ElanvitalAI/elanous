// A PROOF THAT ENDED THE SAME WAY TWICE WAITS FOR A CHANGE.
// S: the judge has the proof command of a cell run on a server and reads the end. C (12-30, 02:00–06:27): 359 runs went to 78 cells and 20 ended well; one
// proof ran 17 times in 105 minutes with one error, another passed 15 times and was sent out again, while 1,354 cells with their scenes on main had never had a
// run. Q: when does a run tell something new? A: when something it reads has changed: the scene and its helpers, the product files they load themselves, the
// landings the cell cites, or the command. Deeper product files are left out: for 48 of 59 scenes one of those moved within three builds. One look a day covers them.
// 세 얼굴: 관측 = the end is kept with the cell and named in its answer · 판단 근거 = the hash of what the run reads · 수복과 인계 = one mail to the writer of the cell.
import { posix } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';
import { sceneStands } from './index.js';

/** What a proof read: the build it ran on, its command, and the landed head of every cited pull request (null = not known now). */
export interface Reads { readonly build: string; readonly command: string; readonly landings: Readonly<Record<string, string | null>> }
export interface Ending { readonly reads: Reads; readonly end: string; readonly n: number; readonly at: string; /** when this end came first: its wait is said once */ readonly first: string }
/** Do the files this command reads stand as they were from one build to the other? undefined = git could not say. */
export type FilesStand = (command: string, from: string, to: string) => boolean | undefined;
export const PASSED = 'passed';
export const SAID_PER_ROUND = 5; // not-policy: letters of this kind in one round
const SAME_TWICE = 2; // not-policy: one end can be the server's, the same one again is the proof's
const LOOK_AGAIN_MS = 24 * 60 * 60_000; // not-policy: DIRECTOR 12-30, one try a day at most

/** The error of a run without what differs from run to run: numbers, hashes and the folder of the run. */
export function endOf(rc: number, out: string): string {
  if (rc === 0) return PASSED;
  const text = out.replaceAll('\\n', '\n'), said = [...text.matchAll(/ seed \d+: (.+)/gu)].at(-1)?.[1]
    ?? text.split('\n').filter(l => /error|expected|\(fail\)|no matches/iu.test(l)).at(-1) ?? text.trim().slice(-200); // not-policy: length of a quoted error
  return said.replace(/(?:\/[\w.@-]+){2,}/gu, '…').replace(/\b[0-9a-f]{8,}\b/gu, '#').replace(/\d+/gu, '#').trim().slice(0, 200) || `exit ${rc}`; // not-policy: length of a quoted error
}
/** What is not known now is no change: a round that could not read main or a pull request must not send every proof out again. */
const sameReads = (a: Reads, b: Reads, stand: FilesStand): boolean => a.command === b.command
  && Object.keys(a.landings).sort().join() === Object.keys(b.landings).sort().join()
  && Object.entries(a.landings).every(([pr, head]) => !head || !b.landings[pr] || head === b.landings[pr])
  && (a.build === b.build || stand(b.command, a.build, b.build) !== false);
export const afterRun = (before: Ending | undefined, reads: Reads, end: string, at: string, stand: FilesStand): Ending => {
  const again = before && before.end === end && sameReads(before.reads, reads, stand) ? before : undefined;
  return { reads, end, n: (again?.n ?? 0) + 1, at, first: again?.first ?? at };
};
export const parseEnding = (raw: string | undefined): Ending | undefined => { try { const e = raw ? JSON.parse(raw) as Ending : undefined; return e?.reads?.landings ? e : undefined; } catch { return undefined; } };
/** Why this proof does not run now · undefined = it may. A passed one says nothing new until something it reads changes. */
export function waitsForChange(last: Ending | undefined, reads: () => Reads, nowMs: number, stand: FilesStand): string | undefined {
  if (!last || (last.end !== PASSED && (last.n < SAME_TWICE || nowMs - Date.parse(last.at) >= LOOK_AGAIN_MS)) || !sameReads(last.reads, reads(), stand)) return undefined;
  return last.end === PASSED ? 'the proof passed on this same scene and landing: another run adds nothing, the reason above is what is missing'
    : `the proof ended ${last.n} times with the same error («${last.end}»): it runs again when the scene, a file it loads or a cited landing changes`;
}

const LOADS = /(?:from\s+|import\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/gu;
/** The files a proof reads, on two builds: the scene and its helpers by the comparison every scene proof has (index.ts), the product files they load themselves by git. */
export function filesStand(git: GitRun, repo: string): FilesStand {
  const known = new Map<string, boolean | undefined>(), full = new Map<string, string | undefined>(), loads = new Map<string, readonly string[]>();
  const commit = (build: string): string | undefined => { if (!full.has(build)) { const r = build ? git(['rev-parse', '--verify', `${build}^{commit}`]) : { status: 1, stdout: '' }; full.set(build, r.status === 0 ? r.stdout.trim() : undefined); } return full.get(build); };
  const loadedBy = (at: string, file: string): readonly string[] => {
    const key = `${at}:${file}`; let found = loads.get(key);
    // git takes a path that is not there without a word, so every spelling of an import is named.
    if (!found) { const text = git(['cat-file', 'blob', key]), here = posix.dirname(file); found = text.status !== 0 ? [] : [...text.stdout.matchAll(LOADS)].flatMap(m => { const to = posix.join(here, m[1]!), bare = to.replace(/\.jsx?$/u, ''); return [...new Set([to, `${bare}.ts`, `${bare}.tsx`, `${bare}/index.ts`])]; }); loads.set(key, found); }
    return found;
  };
  return (command, from, to) => {
    const key = [command, from, to].join('\0'); if (known.has(key)) return known.get(key);
    const say = (yes: boolean | undefined): boolean | undefined => { known.set(key, yes); return yes; }, a = commit(from), b = commit(to); if (!a || !b) return say(undefined); if (a === b) return say(true);
    const scene = /\bsim run\s+['"]?([\w-]+\/[\w-]+)/u.exec(command)?.[1], said = scene ? sceneStands(repo, a, b, scene) : undefined; if (said && !said.stands) return say(false);
    const own = said?.files ?? command.split(/[\s'"]+/u).map(w => w.replace(/^\.\//u, '')).filter(f => /\.[cm]?[jt]sx?$/u.test(f)), product = own.flatMap(f => loadedBy(b, f)).filter(f => !own.includes(f)), read = [...new Set(scene ? product : [...own, ...product])];
    if (!read.length) return say(scene ? true : undefined);
    const r = git(['diff', '--quiet', a, b, '--', ...read]); return say(r.status === 0 ? true : r.status === 1 ? false : undefined);
  };
}
