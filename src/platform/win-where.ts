// WIN-WHERE-KOREAN-PATH — where.exe prints in the PC's own character set (949 on a Korean PC) or puts `?` for what that set lacks.
// Read as UTF-8, C:\Users\홍길동\… came back garbled, so a healthy Node looked like a different one and the first setup said
// «win-node did not finish» (12-23 test PC). ASCII answers are taken as they are; for any other, the same PATH is searched here.
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

/** Full paths where.exe found for `name`, in PATH order. `stdout` is its answer (exit 0) decoded as UTF-8. */
export function whereHits(stdout: string, name: string, env: Readonly<Record<string, string | undefined>>,
  exists: (path: string) => boolean = existsSync): string[] {
  const hits = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (hits.every(hit => /^[\x20-\x7e]*$/.test(hit) && !hit.includes('?'))) return hits;
  return windowsPathHits(name, env, exists);
}

/** Full paths of `name` on a Windows PATH, in PATH order and in PATHEXT order inside one folder. An npm folder also holds a shell script
 *  named just `codex`, which Windows cannot start, so a bare name is only looked for with an ending. */
export function windowsPathHits(name: string, env: Readonly<Record<string, string | undefined>>, exists: (path: string) => boolean = existsSync): string[] {
  const value = (key: string) => Object.entries(env).find(([k]) => k.toUpperCase() === key)?.[1] ?? '';
  const endings = (value('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => ext.toLowerCase());
  const names = win32.extname(name) ? [name] : endings.map(ext => name + ext);
  return value('PATH').split(';').map(dir => dir.trim().replace(/^"(.*)"$/, '$1')).filter(dir => win32.isAbsolute(dir))
    .flatMap(dir => names.map(file => win32.join(dir, file)).filter(exists));
}
