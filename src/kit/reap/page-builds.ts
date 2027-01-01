// OLD-PAGE-BUILDS-GO: every web build of a work copy leaves its finished screens under `apps/pwa/.pwa-generations`, and nothing took them away.
// 12-30: one folder held 392 of them, 14 GB, and that server had 0.8 GB left before a cut.
// Only names the publisher writes (`<time>-<uuid>`), only in a work copy that has its own `.git`. The newest ones, the one `out` points at, one a
// process names and one younger than `idle_hours` stay. An installed version and any other name are never looked at.
// Three faces: seen = the receipt of the test-folder pass (`pageBuilds`) · why = macrophage-hygiene.yaml `page_builds` · repair = that pass on rented servers, page-builds-door.ts on a Mac named for it.
import { lstatSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH } from './hygiene.js';
import type { DeletionList } from './listed-first.js';

export interface PageBuildPolicy { /** folders whose children are work copies */ roots: string[]; keep_newest: number; idle_hours: number }
export interface PageBuildReceipt { apply: boolean; seen: number; removed: string[]; kept: Record<string, number>; refused?: string }
export interface PageBuildDeps { now: () => number; uid: number; /** see test-folders.ts processText */ inUse: () => string }

const BUILD = /^(\d{13})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const HOUR = 3_600_000; // not-policy: an hour in ms

export function loadPageBuildPolicy(path = DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH): PageBuildPolicy {
  const p = (parse(readFileSync(path, 'utf8')) as { page_builds?: PageBuildPolicy }).page_builds;
  if (!p || !Array.isArray(p.roots) || !p.roots.every(r => typeof r === 'string' && /^\$\{home\}(?:\/[\w./-]+)?$/u.test(r))
    || !Number.isInteger(p.keep_newest) || p.keep_newest < 1 || !Number.isFinite(p.idle_hours) || p.idle_hours <= 0) {
    throw Error('macrophage-hygiene.yaml page_builds: roots under the home folder, keep_newest (1 or more) and idle_hours are needed');
  }
  return { ...p, roots: p.roots.map(r => r.replace(/^\$\{home\}/u, homedir())) };
}

const isDir = (p: string): boolean => { try { return lstatSync(p).isDirectory(); } catch { return false; } };

export function removeOldPageBuilds(o: { apply: boolean; policy: PageBuildPolicy; list?: DeletionList }, deps: PageBuildDeps): PageBuildReceipt {
  const r: PageBuildReceipt = { apply: o.apply, seen: 0, removed: [], kept: {} }, ready: string[] = [], now = deps.now();
  const keep = (why: string) => { r.kept[why] = (r.kept[why] ?? 0) + 1; };
  const copies = o.policy.roots.filter(isDir).flatMap(root => { try { return readdirSync(root).sort().map(name => join(root, name)); } catch { keep('root could not be read'); return []; } });
  for (const copy of copies) {
    const app = join(copy, 'apps', 'pwa'), store = join(app, '.pwa-generations');
    try {
      // Every step is a folder of its own: a link could lead to another place.
      if (![copy, join(copy, 'apps'), app, store].every(isDir) || !lstatSync(join(copy, '.git'), { throwIfNoEntry: false })) continue;
      // Without a readable `out` nobody can say which build is served: this folder is left alone.
      const served = realpathSync(join(app, 'out'));
      const builds = readdirSync(store).filter(n => BUILD.test(n) && isDir(join(store, n))).sort().reverse();
      builds.forEach((n, i) => {
        const dir = join(store, n), s = lstatSync(dir);
        r.seen++;
        if (s.uid !== deps.uid) keep('another user');
        else if (realpathSync(dir) === served) keep('served');
        else if (i < o.policy.keep_newest) keep('newest');
        else if (now - Math.max(s.mtimeMs, Number(BUILD.exec(n)![1])) < o.policy.idle_hours * HOUR) keep('young');
        else ready.push(dir);
      });
    } catch { keep('folder could not be read'); }
  }
  if (!ready.length) return r;
  let used: string;
  try { used = deps.inUse(); } catch (e) { return { ...r, refused: `processes could not be read: ${(e as Error).message}` }; }
  for (const dir of ready) {
    if (used.includes(basename(dir))) { keep('in use'); continue; }
    if (o.list && !o.list.named(dir) && o.apply) { keep('not listed before'); continue; }
    // Reading the processes and the folders before this one takes minutes: it may be served by now.
    try { if (realpathSync(join(dir, '../../out')) === realpathSync(dir)) { keep('served'); continue; } } catch { keep('folder could not be read'); continue; }
    try { if (o.apply) rmSync(dir, { recursive: true }); r.removed.push(dir); } catch { keep('could not be removed'); }
  }
  return r;
}
