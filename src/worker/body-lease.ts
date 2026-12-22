// BODY-LEASE, the body's half. HQ may start the same goal on another machine once this one has been silent for long enough, so a body that HQ
// has stopped renewing must stop first. Only this machine's own clock is used: how long ago the mark was written here.
// Observation: the mark HQ rewrites in the batch folder. Decision: stop after the minutes the mark itself names. Recovery: the ordinary stop
// path keeps the work and names where it is; no PR is opened.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';

export const LEASE_FILE = 'body-lease', LEASE_READ_FILE = 'body-lease.read';
/** The first words of a body that stopped this way; the conductor reads it as the machine's fault, never the goal's. */
export const LEASE_LOST = 'HQ stopped renewing this body';

/** One look at the mark. Its age is counted from when it was written on this machine, not from when the body noticed it: a machine that fell
 *  asleep right after a renewal must not take that renewal for a new one when it wakes. */
export function leaseJudge(read: () => { text: string; writtenAt: number } | null, now: () => number) {
  return (): { lost: boolean; silentMin: number } => {
    const mark = read();
    // No mark, or one that names no limit: HQ does not renew this batch, so nothing here may stop it.
    if (!mark) return { lost: false, silentMin: 0 };
    const stopMin = Number(mark.text.split(' ')[0]), silentMin = (now() - mark.writtenAt) / 60_000;
    return { lost: Number.isFinite(stopMin) && stopMin > 0 && silentMin >= stopMin, silentMin };
  };
}

let current: ReturnType<typeof leaseJudge> | null = null;
/** Asked right before a PR leaves this machine: a body that slept through its limit must not publish what another body may be redoing. */
export function leaseLostNow(): string | null { return current?.().lost ? `${LEASE_LOST}; no PR is opened` : null; }

/** Tells HQ that this build obeys the mark, then looks every `everyMs`. Returns the stop of the watch. */
export function watchLease(work: string, onLost: (why: string) => void, everyMs = 20_000): () => void {
  const file = join(work, LEASE_FILE);
  const read = () => { try { const text = readFileSync(file, 'utf8').trim(); return text ? { text, writtenAt: statSync(file).mtimeMs } : null; } catch { return null; } };
  if (!existsSync(work)) return () => {};
  const judge = leaseJudge(read, Date.now); current = judge;
  writeFileSync(join(work, LEASE_READ_FILE), `${process.pid}\n`);
  const timer = setInterval(() => {
    const v = judge(); if (!v.lost) return;
    clearInterval(timer);
    const why = `${LEASE_LOST} for ${Math.round(v.silentMin)} min; the work is kept and no PR is opened`;
    debug.log('fleet-batch', 'body-lease-lost', { work, silentMin: Math.round(v.silentMin) }); onLost(why);
  }, everyMs);
  timer.unref();
  return () => { clearInterval(timer); current = null; };
}
