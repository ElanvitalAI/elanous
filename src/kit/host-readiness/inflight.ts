// A server whose own new verdict was lost waits one sweep, never longer, and the other servers are never touched.
// Lost = its probe was cut off with the sweep, or the write of its verdict was refused. A probe hold is written when the server's
// first probe starts and cleared the moment its own verdict is written; while the sweep that wrote it is still alive the last good
// verdict stays valid (the hold counts only once that sweep — its pid and start time — is gone). Each hold carries its own end.
// A file that cannot be read holds nobody: one error never stops placement. It is said once as an event.
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { refuseProductionLedgerWriteInTest } from '../../harness/ledger-write-guard.js';

export type ReadinessHoldWhy = 'probe-cut-off' | 'verdict-write-failed';
export interface SweepId { readonly pid: number; readonly startedAtMs: number }
type Holds = Record<string, { readonly untilMs: number; readonly why: ReadinessHoldWhy; readonly sweep?: SweepId }>;

const dir = (root: string) => join(root, 'host-readiness');
const file = (root: string) => join(dir(root), 'pending.json');
const running = (root: string) => join(dir(root), 'sweep-running.json');

function read(root: string): Holds {
  let text: string;
  try { text = readFileSync(file(root), 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('readiness holds are not an object');
  for (const [host, hold] of Object.entries(data as Record<string, unknown>)) {
    const h = hold as { untilMs?: unknown; why?: unknown; sweep?: { pid?: unknown; startedAtMs?: unknown } } | null;
    if (!h || typeof h.untilMs !== 'number' || !Number.isFinite(h.untilMs) || (h.why !== 'probe-cut-off' && h.why !== 'verdict-write-failed')
      || (h.sweep !== undefined && (typeof h.sweep?.pid !== 'number' || typeof h.sweep?.startedAtMs !== 'number')))
      throw new Error(`readiness hold of ${host} is malformed`);
  }
  return data as Holds;
}

const said = new Set<string>();
function sayUnreadable(root: string, error: unknown): void {
  const why = String(error instanceof Error ? error.message : error).slice(0, 200); // not-policy: length of one event line
  if (said.has(`${root}\0${why}`)) return;
  said.add(`${root}\0${why}`);
  debug.log('host-readiness.pending', 'unreadable', { root, why, effect: 'holds nobody' }, { level: 'warn' });
  try { mkdirSync(dir(root), { recursive: true }); appendFileSync(join(dir(root), 'events.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), event: 'pending-unreadable', why, effect: 'holds nobody' })}\n`); }
  catch { /* the debug line above already says it */ }
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
/** The sweep that wrote a probe hold is still running: its marker names the same pid and start, and that pid lives. */
function sweepAlive(root: string, sweep: SweepId | undefined): boolean {
  if (!sweep) return false;
  try {
    const marker = JSON.parse(readFileSync(running(root), 'utf8')) as Partial<SweepId>;
    return marker.pid === sweep.pid && marker.startedAtMs === sweep.startedAtMs && pidAlive(sweep.pid);
  } catch { return false; }
}

/** Is this server waiting for its own lost verdict? An unreadable file answers no for everybody, and says so. */
export function readinessPending(host: string, root = effectiveInstanceRoot(), nowMs = Date.now()): boolean {
  let holds: Holds;
  try { holds = read(root); } catch (e) { sayUnreadable(root, e); return false; }
  const hold = holds[host.toLowerCase()];
  if (!hold || hold.untilMs <= nowMs) return false;
  return hold.why === 'verdict-write-failed' || !sweepAlive(root, hold.sweep);
}

/** A sweep says it runs (pid and start), so its own probe holds do not take servers out while it works. */
export function sweepStarted(root: string, sweep: SweepId): void {
  mkdirSync(dir(root), { recursive: true });
  const tmp = `${running(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(sweep) + '\n'); renameSync(tmp, running(root));
}
/** The sweep ended: its marker goes (only its own). Holds it left for servers whose verdict it did not write now count. */
export function sweepEnded(root: string, sweep: SweepId): void {
  try {
    const marker = JSON.parse(readFileSync(running(root), 'utf8')) as Partial<SweepId>;
    if (marker.pid === sweep.pid && marker.startedAtMs === sweep.startedAtMs) rmSync(running(root), { force: true });
  } catch { /* no marker: nothing to end */ }
}

function update(root: string, nowMs: number, fn: (current: Holds) => Holds): void {
  if (refuseProductionLedgerWriteInTest(root, 'host-readiness-pending')) throw new Error('refused readiness hold write into production state');
  mkdirSync(dir(root), { recursive: true });
  const release = acquireLockSync(file(root) + '.lock', { breakDeadHolder: true });
  try {
    let current: Holds;
    try { current = read(root); } catch (e) { sayUnreadable(root, e); current = {}; }
    const next = Object.fromEntries(Object.entries(fn(current)).filter(([, h]) => h.untilMs > nowMs));
    const tmp = `${file(root)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next) + '\n'); renameSync(tmp, file(root));
  } finally { release(); }
}

/** Hold these servers until `nowMs + holdS`: a later hold of the same server moves its end, nothing else changes. */
export function holdReadiness(root: string, hosts: readonly string[], why: ReadinessHoldWhy, nowMs: number, holdS: number, sweep?: SweepId): void {
  if (!hosts.length) return;
  const untilMs = nowMs + holdS * 1000; // not-policy: seconds to milliseconds
  update(root, nowMs, current => ({ ...current, ...Object.fromEntries(hosts.map(h => [h.toLowerCase(), { untilMs, why, ...(sweep ? { sweep } : {}) }])) }));
}

/** These servers' verdicts were written: they wait for nothing. */
export function clearReadiness(root: string, hosts: readonly string[], nowMs: number): void {
  const done = new Set(hosts.map(h => h.toLowerCase()));
  update(root, nowMs, current => Object.fromEntries(Object.entries(current).filter(([h]) => !done.has(h))));
}
