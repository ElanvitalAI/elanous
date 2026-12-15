import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { isInside, type HandProcess } from './index.js';

/** ④ processes whose cwd is inside `roots` — `lsof -d cwd` (macOS · Linux) — minus this process and its ancestors. */
export function processesUnder(roots: readonly string[], selfPid = process.pid): HandProcess[] {
  if (!roots.length) return [];
  const ps = spawnSync(existsSync('/bin/ps') ? '/bin/ps' : 'ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  const parent = new Map<number, number>();
  for (const line of String(ps.stdout ?? '').split('\n')) { const [a, b] = line.trim().split(/\s+/u).map(Number); if (a && b !== undefined) parent.set(a, b); }
  const spared = new Set<number>(); for (let p: number | undefined = selfPid; p && !spared.has(p); p = parent.get(p)) spared.add(p);
  const real = roots.map((root) => { let r = root; try { r = realpathSync(root); } catch { r = resolve(root); } return { root: resolve(root), real: r }; });
  // lsof lives in /usr/sbin on macOS — not on every PATH (the pregate runner's is one): the absolute path first.
  const bin = ['/usr/sbin/lsof', '/usr/bin/lsof'].find((b) => existsSync(b)) ?? 'lsof';
  const ls = spawnSync(bin, ['-w', '-d', 'cwd', '-Fpn'], { encoding: 'utf8' });
  if (ls.error || !String(ls.stdout ?? '').trim()) throw new Error(`lsof unavailable (${bin}: ${ls.error?.message ?? `exit ${ls.status}`})`);
  const out: HandProcess[] = []; let pid = 0;
  for (const line of String(ls.stdout ?? '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1)) || 0;
    else if (line.startsWith('n') && pid && !spared.has(pid)) {
      // lsof reports the real path (/private/var/… on macOS): match on real roots, report the cwd under the caller's root.
      const cwd = line.slice(1); const hit = real.find((r) => isInside(cwd, r.real));
      if (hit) out.push({ pid, cwd: hit.root + cwd.slice(hit.real.length) });
    }
  }
  return out;
}

export function stopPid(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; }
}
