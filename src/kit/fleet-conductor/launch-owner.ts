// ONE-FLEET-LAUNCH-ROUND — who may start a reserved batch, and when the reservation ends.
// S: the ledger's turn is held only to write «this goal starts there». The start runs outside it, in a process of its own.
// Q: the process that reserved dies while its starter goes on, or a starter comes up late. How does the goal come back without two bodies?
// A: one small file per batch says who owns the start. The starter makes it before it does anything; whoever takes the reservation back makes it
//    first too. Only one of them can. A starter that lost starts nothing; a reservation with a living starter is not touched until its time is up.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { linkNew } from './turn.js';

type Where = { readonly dir: string };
/** pid 0 = nobody starts this batch any more: only the server can say whether it runs. */
interface LaunchOwner { readonly pid: number; readonly at: string }
export interface Reservation { readonly id: string; readonly launching?: { readonly pid: number; readonly at: string } }

export const launchFilePath = (d: Where, batchId: string): string => join(d.dir, 'launching', `${batchId}.json`);
export const launchOwnerPath = (d: Where, batchId: string): string => join(d.dir, 'launching', `${batchId}.own`);
const ownerOf = (d: Where, batchId: string): LaunchOwner | null => { try { return JSON.parse(readFileSync(launchOwnerPath(d, batchId), 'utf8')) as LaunchOwner; } catch { return null; } };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** The starter leads a process group, so its ssh counts as the starter too. */
const groupAlive = (pid: number): boolean => alive(pid) || alive(-pid);

export function ownLaunch(d: Where, batchId: string, pid = process.pid): boolean {
  return linkNew(launchOwnerPath(d, batchId), JSON.stringify({ pid, at: new Date().toISOString() } satisfies LaunchOwner));
}
export function removeLaunchFiles(d: Where, batchId: string): void {
  rmSync(launchFilePath(d, batchId), { force: true });   // first: a starter that comes now owns a start with nothing in it
  rmSync(launchOwnerPath(d, batchId), { force: true });
  rmSync(startPath(d, batchId), { force: true });
}

/** REPAIR-KEEPS-ITS-START: the merge HQ made and sent for a repair, written before the body starts. When the starter ends without a word the body
 *  goes on, and only this says which commit it began at. `head` = the head of the pull request the merge was made of. */
interface SentStart { readonly head: string; readonly start: string }
const startPath = (d: Where, batchId: string): string => join(d.dir, 'launching', `${batchId}.start`);
export function noteSentStart(d: Where, batchId: string, sent: SentStart): void {
  const tmp = `${startPath(d, batchId)}.${process.pid}.tmp`;
  mkdirSync(dirname(tmp), { recursive: true });
  writeFileSync(tmp, JSON.stringify(sent), { mode: 0o600 });
  renameSync(tmp, startPath(d, batchId));
}
/** null = nothing was sent for this head, or it cannot be read: the repair is then refused at the end, as before. */
export function sentStart(d: Where, batchId: string, head: string): string | null {
  try {
    const sent = JSON.parse(readFileSync(startPath(d, batchId), 'utf8')) as SentStart;
    return sent.head === head && /^[a-f0-9]{40}$/u.test(sent.start) ? sent.start : null;
  } catch { return null; }
}

/** Did this start end without a word? Only looks. */
export function launchCutOff(d: Where, b: Reservation, nowMs: number, staleMs: number): boolean {
  if (!b.launching) return false;
  const at = Date.parse(b.launching.at), late = !Number.isFinite(at) || nowMs - at > staleMs, own = ownerOf(d, b.id);
  if (own) return own.pid <= 0 || late || !groupAlive(own.pid);
  return late || !alive(b.launching.pid);
}
/** Takes the start of a cut-off batch away for good · false = a starter was quicker, or was ended just now and is asked about in the next pass. */
export function takeLaunchBack(d: Where, batchId: string): boolean {
  const own = ownerOf(d, batchId);
  if (!own) return ownLaunch(d, batchId, 0);
  if (own.pid <= 0 || !alive(own.pid)) return true;
  const command = String(spawnSync('ps', ['-o', 'command=', '-p', String(own.pid)], { encoding: 'utf8', timeout: 5_000 }).stdout ?? '');
  if (!command.includes('launch-one') || !command.includes(batchId)) return true;   // the number belongs to another program now
  endLaunchGroup(own.pid);
  return false;
}
export function endLaunchGroup(pid: number): void {
  try { process.kill(-pid, 'SIGKILL'); } catch { /* ended meanwhile */ }
}
