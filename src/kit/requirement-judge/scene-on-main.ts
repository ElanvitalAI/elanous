// SCENE-MEASURED-ON-MAIN — a scene run on a main commit speaks for a cell whose cited landings all hold an older text of the scene.
// S: 12-28, 47 saved refusals said «no cited landing holds main's text»: the scene was changed on main after every pull request the cell cites.
// C: no cited landing can ever hold that text, so every new run at a landed head was refused again.
// Q: which run of today's scene says something about this cell?
// A: one on a commit of main that contains every cited landing, when neither the scene nor a file it runs has changed on main since.
//    What git cannot say is no run. The CEO's rule of 12-27: evidence is not tied to one main commit, as long as what was measured stands.
// 세 얼굴: 관측 = the reason a run does not count · 판단 근거 = commit, landings, files · 수복과 인계 = the judge asks for a run on today's main, a few a round.
import { dirname, join, normalize } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';
import { landedIn } from '../smart-merge/delta.js';

export type SceneOnMain = { readonly ok: true; readonly commit: string } | { readonly ok: false; readonly reason: string };
export interface CitedLanding { readonly pr: number; readonly head: string }

const FILES_MAX = 20_000; // not-policy: a guard against a runaway walk, above the number of sources in the repository
const sourceFile = /\.(?:[cm]?[jt]sx?)$/u;

/** Every source file `module` reaches through its imports at `commit`, with its text · a path = the first one reached that `changed` holds:
 *  it settles the answer, so the rest (thousands of files, 40 MB) is not read · null = git did not answer. */
function filesRun(git: GitRun, commit: string, module: string, changed: ReadonlySet<string>, enough = Infinity): Map<string, string> | string | null {
  const texts = new Map<string, string>(), asked = new Set<string>([module]);
  let level = [module];
  while (level.length && texts.size <= enough) {
    if (asked.size > FILES_MAX) return null;
    const r = git(['cat-file', '--batch'], { input: level.map(path => `${commit}:${path}`).join('\n') + '\n' });
    if (r.status !== 0) return null;
    const bytes = Buffer.from(r.stdout, 'utf8'), next: string[] = [];
    let pos = 0;
    for (const path of level) {
      const end = bytes.indexOf(10, pos);
      if (end < 0) return null;
      const head = bytes.toString('utf8', pos, end);
      pos = end + 1;
      if (head.endsWith(' missing')) continue; // one of the names an import could mean
      const size = Number(/^[0-9a-f]{40} blob (\d+)$/u.exec(head)?.[1] ?? NaN);
      if (!Number.isSafeInteger(size)) return null;
      const text = bytes.toString('utf8', pos, pos + size);
      if (bytes[pos + size] !== 10) return null;
      pos += size + 1;
      if (changed.has(path)) return path;
      texts.set(path, text);
      if (!sourceFile.test(path)) continue;
      for (const found of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bnew\s+URL\s*\(\s*)['"`](\.{1,2}\/[^'"`$]+)['"`]/gu)) {
        // An import of the repository's own top folder is `.` or `./`: `./index.ts` and `./.ts` are names git refuses, and with them the whole answer.
        const at = normalize(join(dirname(path), found[1]!)).replace(/\/$/u, ''), bare = at.replace(/\.(?:js|mjs|jsx)$/u, '');
        for (const name of sourceFile.test(at) ? [at, `${bare}.ts`, `${bare}.tsx`] : [at, `${at}.ts`, `${at}.tsx`, normalize(`${at}/index.ts`)]) {
          if (name.startsWith('..') || asked.has(name) || !/\.[a-z]+$/iu.test(name)) continue;
          asked.add(name); next.push(name);
        }
      }
    }
    level = next;
  }
  return texts.has(module) ? texts : null;
}

/** Does `module` run more than `max` source files at `commit`? The walk ends as soon as it knows · null = git did not answer.
 *  12-31: 74 scenes that waited for a run on main import 9,280 files in the middle, and one of them changes on main within two minutes in the middle.
 *  557 such runs had been asked for since 28 December, and not one signature stood on them. */
export function sceneRunsMoreThan(git: GitRun, commit: string, module: string, max: number): boolean | null {
  const files = filesRun(git, commit, module, new Set(), max);
  return files instanceof Map ? files.size > max : null;
}

/** May a run of `world/scene` on `runHead` speak for the cited landings on today's `main`? */
export function sceneRunOnMain(git: GitRun, run: { readonly runHead: string; readonly main: string; readonly landings: readonly CitedLanding[]; readonly world: string; readonly scene: string; readonly module: string }): SceneOnMain {
  const refuse = (reason: string): SceneOnMain => ({ ok: false, reason });
  const at = git(['rev-parse', '--verify', `${run.runHead}^{commit}`]), commit = at.stdout.trim();
  if (at.status !== 0 || !/^[0-9a-f]{40}$/u.test(commit)) return refuse(`commit ${run.runHead.slice(0, 12)} cannot be read`);
  const short = commit.slice(0, 12);
  if (git(['merge-base', '--is-ancestor', commit, run.main]).status !== 0) return refuse(`${short} is not a commit of main`);
  if (!run.landings.length) return refuse('no cited landing');
  for (const l of run.landings) if (!landedIn(git, l.pr, l.head, commit).ok) return refuse(`${short} does not contain #${l.pr}@${l.head.slice(0, 12)}`);
  const diff = git(['diff', '--no-renames', '--name-only', '-z', commit, run.main]);
  if (diff.status !== 0 || (diff.stdout && !diff.stdout.endsWith('\0'))) return refuse(`what changed on main since ${short} cannot be read`);
  const changed = diff.stdout.split('\0').filter(Boolean);
  if (!changed.length) return { ok: true, commit };
  const own = new Set([`src/ux-sim/worlds/packs/${run.world}/${run.scene}.yaml`, `src/ux-sim/worlds/expect/${run.world}/${run.scene}.json`, 'bun.lock']);
  const moved = (path: string): SceneOnMain => refuse(`${path} has changed on main since ${short}`);
  const early = changed.find(path => own.has(path));
  if (early) return moved(early);
  const files = filesRun(git, commit, run.module, new Set(changed));
  if (!files) return refuse(`the files ${run.world}/${run.scene} runs at ${short} cannot be read`);
  // A data file (a policy, a table) is run by a scene when one of its sources names it.
  if (typeof files === 'string') return moved(files);
  const words = [...files.values()], named = changed.find(path => !sourceFile.test(path) && words.some(text => text.includes(path.split('/').at(-1)!)));
  return named ? moved(named) : { ok: true, commit };
}
