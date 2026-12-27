// USAGE-READ-ONCE — one `<vendor> -p /usage` answer for every process of this machine.
// S: a subscription's room is read by starting the vendor's whole CLI (agy: one core for about ten seconds).
// C: the answer was kept inside each process. 12-25 HQ: the relay, the usage bar of a terminal and every `eln usage --json` started their
//    own, 0.9 to 1.0 core all the time, and a caller that ended first left its CLI behind.
// Q: how does each of them see the same answer?
// A: <state>/status/acp-usage-<backend>.json. A fresh answer is taken from it; one caller at a time reads a new one, and the others
//    take the last answer meanwhile. A failed read is told to the others for a while too, never as an old success.
// 세 얼굴: 관측 = that file (`at`, `by`) / 판단 근거 = shareMs, failMs / 수복과 인계 = a dead reader's claim falls after claimMs.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface Kept<T> { at: number; by: number; value?: T; failed?: { at: number; why: string } }
export interface SharedUsageDeps {
  readonly stateRoot: string; readonly shareMs: number; readonly failMs: number; readonly claimMs: number;
  readonly now?: () => number; readonly sleep?: (ms: number) => Promise<void>;
}

export async function sharedAcpUsage<T>(backend: string, read: () => Promise<T>, d: SharedUsageDeps): Promise<{ at: number; value: T }> {
  const now = d.now ?? Date.now, sleep = d.sleep ?? ((ms: number) => Bun.sleep(ms)); // the pause between two looks at a first reading
  const path = join(d.stateRoot, 'status', `acp-usage-${backend}.json`), claim = `${path}.reading`;
  const kept = (): Kept<T> | null => { try { const k = JSON.parse(readFileSync(path, 'utf8')) as Kept<T>; return Number.isFinite(k.at) ? k : null; } catch { return null; } };
  const keep = (k: Kept<T>): void => { const tmp = `${path}.${process.pid}`; writeFileSync(tmp, JSON.stringify(k)); renameSync(tmp, path); };
  const fresh = (k: Kept<T> | null): { at: number; value: T } | null => {
    const failedAgo = k?.failed ? now() - k.failed.at : Infinity;
    if (failedAgo >= 0 && failedAgo < d.failMs) throw new Error(k!.failed!.why);
    const age = k && k.value !== undefined ? now() - k.at : Infinity;
    return age >= 0 && age < d.shareMs ? { at: k!.at, value: k!.value as T } : null;
  };
  const claimed = (): boolean => {
    for (;;) {
      try { mkdirSync(claim); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      let old: number; try { old = Date.now() - statSync(claim).mtimeMs; } catch { continue; } // it was just given back
      if (old < d.claimMs) return false;
      rmSync(claim, { recursive: true, force: true });
    }
  };
  const seen = fresh(kept());
  if (seen) return seen;
  try { mkdirSync(dirname(path), { recursive: true }); } catch { /* the claim below says why */ }
  const until = Date.now() + d.claimMs;
  while (!claimed()) {
    const k = kept();
    const got = fresh(k);
    if (got) return got;
    if (k?.value !== undefined && !k.failed && now() - k.at < 4 * d.shareMs) return { at: k.at, value: k.value }; // somebody reads the new one now
    if (Date.now() > until) break;
    await sleep(500); // reason: only a first reading, with no older answer to give, is waited for; it takes about ten seconds
  }
  try {
    const again = fresh(kept()); // the one before us may have just written it
    if (again) return again;
    try {
      const value = await read(), at = now();
      keep({ at, by: process.pid, value });
      return { at, value };
    } catch (e) {
      const k = kept(), why = e instanceof Error ? e.message : String(e);
      keep({ at: k?.at ?? 0, by: process.pid, ...(k?.value !== undefined ? { value: k.value } : {}), failed: { at: now(), why } });
      throw e;
    }
  } finally { rmSync(claim, { recursive: true, force: true }); }
}
