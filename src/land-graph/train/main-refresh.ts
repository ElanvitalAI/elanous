import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockAsync } from '../../storage/file-lock.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { mainStatus, watchMainStatus } from './main-status.js';
import { recordGreen } from './main-red-state.js';
import { mainRedStatePath } from '../../kit/silence-sources/index.js';
import type { MainVerifier } from './main-red-kpi.js';

const pollMs = (root: string) => opsNumber('main-red.yaml#poll_sec', root) * 1000;
const unavailable = 'Main verification gate host unavailable';
async function report(root: string, now: Date, head: string, reason: unknown) {
  const { submitFailure } = await import('../../kit/failure-inbox/index.js');
  await submitFailure(unavailable, { kind: 'host', ref: 'fleet-capacity', by: 'TRAIN-MANAGER',
    evidence: JSON.stringify({ head, reason: String(reason) }) }, root, +now);
}

// Serve, manager and the independent breach action contend for the same measurement.
export async function refreshMain(root: string, verifier: MainVerifier, stop?: AbortSignal) {
  const dir = join(root, 'land-rail');
  mkdirSync(dir, { recursive: true });
  let lock;
  try { lock = await acquireLockAsync(join(dir, 'main-verify.lock'), { maxTries: 1, breakDeadHolder: true }); }
  catch (error) {
    if (!String(error).includes('acquireLockAsync: timed out')) throw error;
    return;
  }
  const controller = new AbortController();
  const signal = stop ? AbortSignal.any([stop, controller.signal]) : controller.signal;
  let monitor;
  let head = '';
  try {
    const { gate, clock } = verifier;
    const now = clock();
    head = verifier.ready() ? gate.tip() : '';
    const { stale, row, age, limit } = mainStatus(root, now, head);
    if (stale) watchMainStatus(root, now, head);
    if (!/^[a-f0-9]{40}$/i.test(head)) throw Error('Shared origin/main unavailable');
    if (signal.aborted) return;
    const period = Math.min(limit, opsNumber('main-red.yaml#period_min', root));
    if (!stale && row?.head === head && age < period) return;
    // MAIN-STATUS-LIVE-WIRING: a newer tip no longer cancels the run. Lands every 1–5 min against a 4–5 min check meant no
    // run ever finished (12-21 11:44Z → 12:2xZ). A finished GREEN on an ancestor is evidence; fast-main edges carry it forward.
    monitor = setInterval(() => {
      try { if (!lock.stillHeld()) controller.abort(); }
      catch (error) { controller.abort(); console.error('Main verify lock unavailable', error); }
    }, pollMs(root));
    const before = readJson<{ checkedAt?: string }>(mainRedStatePath(root))?.checkedAt;
    const run = await verifier.check(head, period * 60_000, signal);
    if (signal.aborted || !lock.stillHeld()) return;
    if (!run || ![0, 1].includes(run.rc) || run.out.includes('RATCHET_INCOMPLETE')) throw Error('No measured gate result');
    if (gate.tip() === head) await gate.measured(head, run);
    // Moved tip: keep only a GREEN, and only when no other writer recorded a verdict during the run.
    else if (run.rc === 0 && readJson<{ checkedAt?: string }>(mainRedStatePath(root))?.checkedAt === before) recordGreen(root, head, clock());
    else return;
    const { failures, closeFailure } = await import('../../kit/failure-inbox/index.js');
    const prior = failures(root).find(r => !r.closed && r.line === unavailable && r.ref === 'fleet-capacity');
    if (prior) await closeFailure(prior.id, 'host ready ' + head, root, +clock());
  } catch (error) {
    if (!signal.aborted) await report(root, verifier.clock(), head, error);
  } finally { clearInterval(monitor); lock.release(); }
}

// Sample before refresh, including time spent waiting for a gate. Keep the last hour of polls.
export function serveMainStatus(root: string, verifier: MainVerifier) {
  const stop = new AbortController();
  const file = join(root, 'land-rail', 'main-age.json');
  const interval = pollMs(root);
  let active: { cancel: AbortController; done: Promise<void> } | undefined;
  let polling: Promise<void> | undefined;
  const sample = async () => {
    const fresh = await verifier.poll?.(interval);
    if (stop.signal.aborted) return;
    const now = verifier.clock();
    const head = verifier.gate.tip();
    if (!active && !stop.signal.aborted) {
      const cancel = new AbortController();
      const ready = () => fresh?.ok ?? verifier.ready();
      const done = refreshMain(root, { ...verifier, ready }, cancel.signal)
        .catch(console.error).finally(() => { active = undefined; });
      active = { cancel, done };
    }
    const { age, limit, status } = mainStatus(root, now, head);
    const samples = (readJson<{ samples: (number | null)[] }>(file)?.samples ?? []).slice(1 - Math.ceil(3_600_000 / interval));
    samples.push(Number.isFinite(age) && age >= 0 ? age : null);
    const sorted = samples.filter((x): x is number => x !== null).sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(samples.length * .95) - 1] ?? null;
    writeJsonAtomic(file, { at: now.toISOString(), head, age, status, samples, p95, overLimit: Number(p95 === null || p95 > limit) });
  };
  const poll = () => { polling ??= sample().catch(console.error).finally(() => { polling = undefined; }); };
  poll();
  const timer = setInterval(poll, interval);
  return async () => {
    clearInterval(timer);
    stop.abort(); // Stop admission. The check keeps its own timeout and lock monitor.
    await polling;
    await active?.done;
  };
}
