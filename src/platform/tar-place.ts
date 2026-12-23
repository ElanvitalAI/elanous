// WIN-KOREAN-USER-FIRST-SETUP — Windows tar.exe opens files through the PC's ANSI code page. On an English Windows (1252) a
// path under C:\Users\홍길동 cannot be written in it, so tar answers «Failed to open» and the first setup stops
// (real machine, 0.4.24, 2026-12-23). The folder is handed over as the working directory (UTF-16, any script) and tar only
// reads plain-ASCII relative names. Nothing goes through a shared folder: every file stays in the person's own directory.

import { randomUUID } from 'node:crypto';
import { copyFileSync, linkSync, mkdirSync, rmSync } from 'node:fs';
import { join, posix, sep, win32 } from 'node:path';

const ASCII = /^[\x20-\x7e]+$/;

export interface TarPlace {
  /** Run tar here. */
  cwd: string;
  /** The archive, named from `cwd`. */
  archive: string;
  /** Removes the short-lived copy, when one was needed. Call it when tar has ended. */
  done(): void;
}

/** The archive's plain-ASCII name as seen from `into`, or null when there is none (another drive, or a name in another script). */
export function nameFrom(into: string, archive: string, platform: NodeJS.Platform = process.platform): string | null {
  const path = platform === 'win32' ? win32 : posix;
  const near = path.relative(into, archive);
  if (!ASCII.test(near) || path.isAbsolute(near)) return null;
  return near.startsWith('.') ? near : `.${path.sep}${near}`; // a leading «-» would read as an option
}

/** Where to run tar and what to call the archive, to unpack it into `into` (made here: tar cannot start in a missing folder). */
export function tarPlace(archive: string, into: string): TarPlace {
  mkdirSync(into, { recursive: true });
  const near = nameFrom(into, archive);
  if (near) return { cwd: into, archive: near, done: () => {} };
  const name = `.elanous-unpack-${randomUUID()}`;
  const copy = join(into, name);
  try { linkSync(archive, copy); } catch { copyFileSync(archive, copy); }
  return { cwd: into, archive: `.${sep}${name}`, done: () => rmSync(copy, { force: true }) };
}
