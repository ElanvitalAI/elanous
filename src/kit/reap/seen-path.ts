// kit/reap/seen-path — RECLAIM-OPENS-NO-PHOTOS (12-24 06:13): macOS asked the owner «flock wants to read all your photos».
//
// S: to know whether a folder is in use we read which files every process of this machine has open (lsof) and which it was started with (ps).
// C: each of those paths went through realpath, and on macOS realpath opens the file. The photo library alone has hundreds of files open, so
//    our program opened them too: macOS put up its question and the open waited for the answer for 24 hours.
// A: a path another process showed us is settled here, link by link (lstat and readlink only: nothing is opened), and the walk stops at the
//    first personal folder. What lies in there is compared by its letters and never looked at.
import { lstatSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const PERSONAL = new Set(['pictures', 'downloads', 'documents', 'desktop', 'music', 'movies', 'videos', 'library']);

/** Pure: one spelling of a path that macOS spells in several (`/private/tmp` = `/tmp`, `/System/Volumes/Data/Users` = `/Users`). */
export const plainPath = (path: string): string => path.replace(/^\/System\/Volumes\/Data(?=\/)/u, '').replace(/^\/private(?=\/(?:tmp|var|etc)(?:\/|$))/u, '');

/** Pure: is this path a person's own folder (photos, downloads, documents, desktop, music, movies, Library), or another disk? */
export function personalPath(path: string, home = homedir()): boolean {
  const p = plainPath(path);
  const own = plainPath(home);
  const rest = p.toLowerCase().startsWith(`${own.toLowerCase()}/`) ? p.slice(own.length + 1) : /^\/(?:Users|home)\/[^/]+\/(.+)$/iu.exec(p)?.[1];
  if (rest) return PERSONAL.has(rest.split('/')[0]!.toLowerCase());
  return /^\/Volumes\/./iu.test(p);
}

/** The place a path seen on another process leads to. Nothing is opened, and a personal folder is never entered: such a path comes back as far as it was settled. */
export function seenPath(path: string, home = homedir()): string {
  let at = '/';
  let todo = resolve(path).split('/').filter(Boolean);
  let links = 0;
  while (todo.length) {
    const next = join(at, todo[0]!);
    if (personalPath(next, home)) return join(at, ...todo);
    let link: string | null = null;
    try { if (lstatSync(next).isSymbolicLink()) link = readlinkSync(next); } catch { return join(at, ...todo); } // gone or closed to us: its letters are what we have
    todo = todo.slice(1);
    if (link === null) { at = next; continue; }
    if (++links > 40) return join(next, ...todo); // not-policy: the kernel's own bound on a chain of links
    todo = [...resolve(at, link).split('/').filter(Boolean), ...todo];
    at = '/';
  }
  return at;
}

/** Pure: of `folders`, those a process stands in or has a file of, by the letters of the paths. A folder around a used folder is used too. */
export function foldersInUse(folders: readonly string[], seen: readonly string[]): Set<string> {
  const known = new Set(folders.map(plainPath));
  const used = new Set<string>();
  for (const path of seen) for (let p = plainPath(path); ; p = dirname(p)) {
    if (known.has(p)) used.add(p);
    if (p === dirname(p)) break;
  }
  return used;
}
