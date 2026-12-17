// One lock queue per agent home protects board moves and their restart journal.
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface PullJournal { from: string; to: string; moved: string[] }
const journalPath = (home: string): string => join(home, 'pull-journal.json');
export const readPullJournal = (home: string): PullJournal | null => {
  try { const j = JSON.parse(readFileSync(journalPath(home), 'utf8')) as PullJournal; return Array.isArray(j.moved) ? j : null; }
  catch { return null; }
};
export const writePullJournal = (home: string, j: PullJournal | null): boolean => {
  try {
    mkdirSync(home, { recursive: true });
    if (!j) { if (existsSync(journalPath(home))) unlinkSync(journalPath(home)); return true; }
    writeFileSync(journalPath(home), JSON.stringify(j));
    return true;
  } catch { return false; }
};

const pullLocks = new Map<string, Promise<void>>();
export async function withPullLock<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const prev = pullLocks.get(home) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const lockPath = join(home, 'pull.lock');
    const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    let acquired = false;
    try {
      mkdirSync(home, { recursive: true });
      for (let i = 0; i < 200 && !acquired; i += 1) {
        try {
          writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now(), token }), { flag: 'wx' });
          acquired = true;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code !== 'EEXIST') break;
          try {
            const raw = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: unknown; at?: unknown };
            const deadPid = typeof raw.pid === 'number' && raw.pid > 0 && (() => { try { process.kill(raw.pid, 0); return false; } catch { return true; } })();
            const stale = typeof raw.at === 'number' && Date.now() - raw.at > 30_000;
            if (deadPid || stale) { try { unlinkSync(lockPath); } catch {} continue; }
          } catch {
            try { unlinkSync(lockPath); } catch {}
            continue;
          }
          await new Promise(r => setTimeout(r, 10));
        }
      }
    } catch { /* disk failure surfaces cleanly inside fn or caller */ }
    try { return await fn(); } finally {
      if (acquired) {
        try {
          const cur = JSON.parse(readFileSync(lockPath, 'utf8')) as { token?: string };
          if (cur.token === token) unlinkSync(lockPath);
        } catch {}
      }
    }
  });
  const tail = run.then(() => {}, () => {});
  pullLocks.set(home, tail);
  void tail.finally(() => { if (pullLocks.get(home) === tail) pullLocks.delete(home); });
  return run;
}
