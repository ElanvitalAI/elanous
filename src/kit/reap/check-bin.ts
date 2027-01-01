// HELD-SERVER-EMPTIES-ITS-BIN: what finished checks threw away goes without a next check.
// 12-29: four servers stood closed for a full disk with 4 to 10 GB each in their bin (scripts/land/discard.sh). The process that deletes was cut
// off, and only a check that ends starts it again. A closed server gets no check, so it could not come back by itself.
// Only the bin: a folder nobody threw away is not touched here.
// 세 얼굴: 관측 = `checkBin` in the pass receipt · 판단 근거 = the bins discard.sh wrote down itself · 수복 = this step of `hand workspace gc --worktrees --apply`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DISCARD = resolve(import.meta.dir, '../../../scripts/land/discard.sh');
export interface CheckBin { /** thrown away and still on the disk */ folders: number; started: boolean; error?: string }

/** Wakes the server's one deleter for what lies in its bins. It deletes behind the pass, one folder at a time, and waits while a check unpacks. */
export function emptyCheckBin(home: string): CheckBin {
  const binHome = join(home, '.cache', 'eln-discard'), roots = join(binHome, 'roots');
  let folders = 0;
  try {
    if (existsSync(roots)) for (const r of readdirSync(roots)) {
      const bin = readFileSync(join(roots, r), 'utf8').trim();
      if (bin.endsWith('/.eln-discard') && existsSync(bin)) folders += readdirSync(bin).length;
    }
    if (!folders) return { folders, started: false };
    const r = spawnSync('sh', ['-c', `${readFileSync(DISCARD, 'utf8')}\ndiscard`],
      { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: home, ELN_DISCARD_HOME: binHome } }); // not-policy: a bound on starting it
    return r.status === 0 ? { folders, started: true } : { folders, started: false, error: (r.stderr || String(r.error ?? r.status)).slice(0, 200) }; // not-policy: length of one message
  } catch (e) { return { folders, started: false, error: String(e).slice(0, 200) }; } // not-policy: length of one message
}
