// CAPTAIN-SAYS-WHERE-IT-WORKS: a captain (a union, a goal cell) places bodies on servers itself, so neither the ledger of the
// fleet nor the check desk knows them, and a server with a working member looks idle. One small file per captain names its servers
// while they work. 관측 = the file · 판단 근거 = the captain's process lives · 수복 = a file whose captain is gone counts for nothing.
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { pidAlive } from '../../loop-agent/v5/elan-ledger.js';

const dirOf = (root: string): string => join(root, 'captain-working');

/** Called with the bodies per server each time one is placed or ends; no body left = no file. */
export function recordWorking(root: string, runId: string, pid = process.pid): (bodies: ReadonlyMap<string, number>) => void {
  const file = join(dirOf(root), `${runId}.json`), startedAt = new Date().toISOString();
  return bodies => {
    const hosts = Object.fromEntries([...bodies].filter(([, n]) => n > 0));
    if (Object.keys(hosts).length) writeJsonAtomic(file, { runId, pid, startedAt, hosts }); else rmSync(file, { force: true });
  };
}

/** Bodies of living captains per server. `unreadable` = files that could not be read: their servers are unknown, not idle. */
export function workingHosts(root: string, alive: (pid: number) => boolean = pidAlive): { readonly hosts: Record<string, number>; readonly unreadable: readonly string[] } {
  const hosts: Record<string, number> = {}, unreadable: string[] = [];
  let names: string[];
  try { names = readdirSync(dirOf(root)).filter(n => n.endsWith('.json')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { hosts, unreadable }; return { hosts, unreadable: [dirOf(root)] }; }
  for (const name of names) {
    try {
      const row = JSON.parse(readFileSync(join(dirOf(root), name), 'utf8')) as { pid: number; hosts: Record<string, number> };
      if (!Number.isInteger(row.pid) || typeof row.hosts !== 'object' || !row.hosts || Array.isArray(row.hosts)) throw Error('not a working record');
      if (alive(row.pid)) for (const [h, n] of Object.entries(row.hosts)) hosts[h] = (hosts[h] ?? 0) + n;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.push(name); }
  }
  return { hosts, unreadable };
}

/** Minutes since an unreadable record last changed. While one stands no server counts as idle, so an old one has to be told. */
export function unreadMinutes(root: string, name: string, now = Date.now()): number {
  try { return Math.max(0, Math.floor((now - statSync(join(dirOf(root), name)).mtimeMs) / 60_000)); } catch { return 0; }
}
