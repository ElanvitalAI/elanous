// Which scenes a landed change brought to main, read from the repository: the pack files of the change, after it and before it.
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import type { MergedPr } from './main-cell-link.js';

/** The answer of git · null = git could not answer. */
export type GitRead = (args: readonly string[], input?: string) => Buffer | null;
export const gitIn = (repo: string): GitRead => (args, input) => {
  const r = spawnSync('git', ['-C', repo, ...args], { timeout: 90_000, maxBuffer: 256 * 1024 * 1024, ...(input === undefined ? {} : { input }) }); // wait-reason: one local read
  return r.status === 0 ? r.stdout : null;
};

const PACKS = 'src/ux-sim/worlds/packs', PACK = /^src\/ux-sim\/worlds\/packs\/[^/]+\/[^/]+\.ya?ml$/u;
const ids = (text: string): string[] => {
  const pack = parse(text) as { world?: string; scenarios?: { id?: string }[] } | null;
  return pack?.world ? (pack.scenarios ?? []).flatMap(s => (s.id ? [`${pack.world}/${s.id}`] : [])) : [];
};

/** The texts of many objects in one question · undefined = there is no such object · null = git gave no whole answer. */
function texts(git: GitRead, specs: readonly string[]): Array<string | undefined> | null {
  const out = git(['cat-file', '--batch'], `${specs.join('\n')}\n`);
  if (!out) return null;
  const got: Array<string | undefined> = [];
  for (let at = 0; at < out.length;) {
    const end = out.indexOf(10, at), head = out.toString('utf8', at, end), size = /^[0-9a-f]+ \w+ (\d+)$/u.exec(head)?.[1];
    at = end + 1;
    if (size === undefined) { got.push(undefined); continue; }
    got.push(out.toString('utf8', at, at + Number(size))); at += Number(size) + 1;
  }
  return got.length === specs.length ? got : null;
}

export interface Change { readonly commit: string; readonly files: readonly string[] }
/** The scenes each commit added · null = a pack of it could not be read, so nothing is said about them. */
export function brought(git: GitRead, changes: readonly Change[]): Array<string[] | null> {
  const asks = changes.map(c => ({ ...c, packs: c.files.filter(f => PACK.test(f)) })), known = (c: string): boolean => /^[0-9a-f]{7,40}$/u.test(c);
  const specs = asks.flatMap(c => (c.packs.length && known(c.commit) ? [`${c.commit}^1`, ...c.packs.flatMap(f => [`${c.commit}:${f}`, `${c.commit}^1:${f}`])] : []));
  const got = specs.length ? texts(git, specs) : [], text = new Map(specs.map((s, n) => [s, got?.[n]] as const));
  return asks.map(c => {
    if (!c.packs.length) return [];
    if (!got || text.get(`${c.commit}^1`) === undefined) return null;
    try {
      return [...new Set(c.packs.flatMap(f => {
        const had = new Set(ids(text.get(`${c.commit}^1:${f}`) ?? ''));
        return ids(text.get(`${c.commit}:${f}`) ?? '').filter(id => !had.has(id));
      }))];
    } catch { return null; }
  });
}
export const scenesBrought = (git: GitRead, commit: string, files: readonly string[]): string[] | null => brought(git, [{ commit, files }])[0]!;

/** The landed changes that touched a pack, from the history of main itself: a backfill asks GitHub nothing. Oldest first. */
export function landedWithScenes(git: GitRead, sinceIso: string, main = 'origin/main'): MergedPr[] {
  const log = git(['log', main, `--since=${sinceIso}`, '--reverse', '--first-parent', '--diff-merges=first-parent', '--full-diff', '--name-only', '--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1f', '--', PACKS]);
  if (log === null) throw new Error(`the history of ${main} could not be read`);
  const found = log.toString('utf8').split('\x1e').flatMap(part => {
    const [sha, at, title, body, names] = part.split('\x1f'), number = Number(/\(#(\d+)\)\s*$/u.exec(title ?? '')?.[1]);
    return sha && at && Number.isSafeInteger(number) ? [{ sha, at, title: title!, body: body ?? '', number, files: (names ?? '').split('\n').filter(Boolean) }] : [];
  });
  const scenes = brought(git, found.map(f => ({ commit: f.sha, files: f.files })));
  return found.map((f, n): MergedPr => ({ number: f.number, head: f.sha, base: 'main', draft: false, state: 'MERGED', title: f.title.replace(/\s*\(#\d+\)\s*$/u, ''), author: '', files: f.files,
    body: f.body, mergedAt: new Date(f.at).toISOString(), scenes: scenes[n]! }));
}
