import type { ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { acquireLockAsync } from '../../storage/file-lock.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { mainStatus, watchMainStatus } from './main-status.js';
import { freshenOverall, recordGreen } from './main-red-state.js';
import { mainDoesNotParse } from './parse-before-land.js';
import { mainRedStatePath } from '../../kit/silence-sources/index.js';
import { checkMainWebBuild, webBuildPath, type MainBuild, type WebBuildRow } from './main-web-build.js';
import { checkMainTypes } from './main-types.js';
import { unmeasuredReasonLine } from './live.js';
import type { MainVerifier } from './main-red-kpi.js';
import { MAIN_GATE_LINE as unavailable } from './main-gate-ask.js';
import { during } from './worker-stall.js';

const UNMEASURED_ALERT_AFTER = 3;
type UnmeasuredStreak = { streak: number; since?: string; notifiedAt?: string; lastReason?: string; lastHead?: string; lastAt?: string };
const unmeasuredPath = (root: string) => join(root, 'land-rail', 'main-unmeasured.json');

async function recordUnmeasuredRun(root: string, now: Date, head: string, reason: string) {
  const file = unmeasuredPath(root), at = now.toISOString();
  const prior = readJson<UnmeasuredStreak>(file);
  const streak = prior && prior.streak > 0 ? prior.streak + 1 : 1;
  const since = prior && prior.streak > 0 && prior.since ? prior.since : at;
  let notifiedAt = prior && prior.streak > 0 ? prior.notifiedAt : undefined;
  if (streak >= UNMEASURED_ALERT_AFTER && !notifiedAt) {
    try {
      const { openMsgStore } = await import('../../msg/msg-store.js'), { appendOnce } = await import('../../msg/append-once.js');
      mkdirSync(join(root, 'msg'), { recursive: true });
      const mail = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        appendOnce(mail, `main-unmeasured:${since}`, () => ({
          from: 'TRAIN-MANAGER', to: 'OP', intent: 'alert', needsAck: true, refs: [`main-unmeasured:${head}`],
          body: `Main check unmeasured ${streak} times in a row since ${since} (head ${head.slice(0, 12)}): ${reason}`,
        }));
        notifiedAt = at;
      } finally { mail.close(); }
    } catch (error) { console.error('Main unmeasured OP alert will retry', error); }
  }
  writeJsonAtomic(file, { streak, since, ...(notifiedAt ? { notifiedAt } : {}), lastReason: reason, lastHead: head, lastAt: at });
}

function clearUnmeasuredStreak(root: string) {
  const file = unmeasuredPath(root);
  if (readJson<UnmeasuredStreak>(file)?.streak) writeJsonAtomic(file, { streak: 0 });
}

const pollMs = (root: string) => opsNumber('main-red.yaml#poll_sec', root) * 1000;
async function report(root: string, now: Date, head: string, reason: unknown, more: Record<string, unknown> = {}) {
  const { submitFailure } = await import('../../kit/failure-inbox/index.js');
  await submitFailure(unavailable, { kind: 'host', ref: 'fleet-capacity', by: 'TRAIN-MANAGER',
    evidence: JSON.stringify({ head, reason: String(reason), ...more }) }, root, +now);
}

type AfterworkSlot = { running: Promise<void>; pending?: () => Promise<void> };
const afterworkByRoot = new Map<string, AfterworkSlot>();

function scheduleAfterMainChecked(root: string, fn: () => Promise<void>): void {
  const slot = afterworkByRoot.get(root);
  if (slot) {
    slot.pending = fn;
    return;
  }
  const entry: AfterworkSlot = { running: Promise.resolve() };
  const runNext = (task: () => Promise<void>): Promise<void> =>
    Promise.resolve().then(task).catch(error => console.error('Main afterwork failed', error)).then(() => {
      const next = entry.pending;
      if (next) {
        entry.pending = undefined;
        return runNext(next);
      }
      afterworkByRoot.delete(root);
    });
  entry.running = runNext(fn);
  afterworkByRoot.set(root, entry);
}

// Serve, manager and the independent breach action contend for the same measurement.
export async function refreshMain(root: string, verifier: MainVerifier, stop?: AbortSignal, movedRed?: () => void) {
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
  let monitor: ReturnType<typeof setInterval> | undefined;
  let lockReleased = false;
  const releaseLock = () => {
    if (lockReleased) return;
    lockReleased = true;
    clearInterval(monitor);
    lock.release();
  };
  let head = '', again = false, measured = false;
  let afterwork: (() => Promise<void>) | undefined;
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
    const limitMs = opsNumber('main-red.yaml#check_limit_min', root) * 60_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<undefined>(resolve => {
      // Bound the lock lifetime by the configured check limit; abort also signals the verifier to stop.
      timer = setTimeout(() => { controller.abort(); resolve(undefined); }, limitMs);
    });
    let run;
    try { run = await Promise.race([verifier.check(head, limitMs, signal), deadline]); }
    finally { clearTimeout(timer); }
    if (signal.aborted || !lock.stillHeld()) return;
    // A missing or unfinished measurement is not evidence that the gate host is down.
    // Report it once as unmeasured so the same head is not filed as a recurring host failure.
    if (!run || ![0, 1].includes(run.rc) || run.out.includes('RATCHET_INCOMPLETE')) {
      const checkedAt = clock();
      const reason = (run?.out ? unmeasuredReasonLine(run.out) : undefined) ?? 'No measured gate result';
      const { submitFailure } = await import('../../kit/failure-inbox/index.js');
      await submitFailure('Main verification gate result unmeasured', { kind: 'host', ref: 'main-unmeasured:' + head,
        by: 'TRAIN-MANAGER', evidence: JSON.stringify({ head, reason }) }, root, +checkedAt);
      await recordUnmeasuredRun(root, checkedAt, head, reason);
      return;
    }
    clearUnmeasuredStreak(root);
    if (gate.tip() === head) await gate.measured(head, run);
    // Moved tip: the verdict belongs to the measured commit, and only when no other writer (a merged repair, a newer check) wrote during the run.
    else if (readJson<{ checkedAt?: string }>(mainRedStatePath(root))?.checkedAt !== before) return;
    else if (run.rc === 0) {
      recordGreen(root, head, clock());
      // Main moved during the check without a fast-main path; re-check the new tip immediately instead of waiting a full poll interval.
      if (mainStatus(root, clock(), gate.tip()).stale) again = true;
    }
    // At a landing every 20 s the tip always moves. A dropped RED left an old GREEN on file for 32 min (12-22 02:28Z).
    else { await gate.measured(head, run, true); again = true; }
    measured = true;
    afterwork = verifier.onMainChecked ? () => verifier.onMainChecked!(head, run, stop) : undefined;
  } catch (error) {
    if (!signal.aborted) await report(root, verifier.clock(), head, error);
  } finally { releaseLock(); }
  if (afterwork) {
    const work = afterwork;
    scheduleAfterMainChecked(root, async () => {
      // Keep separate processes from consuming the same after-work concurrently.
      let held;
      try { held = await acquireLockAsync(join(dir, 'main-afterwork.lock'), { maxTries: 1, breakDeadHolder: true }); }
      catch (error) {
        if (!String(error).includes('acquireLockAsync: timed out')) console.error('Main after-work lock failed', error);
        return;
      }
      try { await work(); }
      finally { held.release(); }
    });
  }
  if (again) movedRed?.(); // the lock is free: measure the new tip now
  if (measured) void (async () => {
    try {
      const { failures, closeFailure } = await import('../../kit/failure-inbox/index.js');
      const prior = failures(root).find(r => !r.closed && r.line === unavailable && r.ref === 'fleet-capacity');
      if (prior) await closeFailure(prior.id, 'host ready ' + head, root, +verifier.clock());
    } catch (error) { console.error('Main capacity failure cleanup will retry', error); }
  })();
}

// Sample before refresh, including time spent waiting for a gate. Keep the last hour of polls.
export function serveMainStatus(root: string, verifier: MainVerifier) {
  const stop = new AbortController();
  const file = join(root, 'land-rail', 'main-age.json');
  const interval = pollMs(root);
  let active: { cancel: AbortController; done: Promise<void> } | undefined;
  let polling: Promise<void> | undefined;
  const from = +verifier.clock();
  let askedAt = 0;
  const sample = async () => {
    const fresh = await verifier.poll?.(interval);
    if (stop.signal.aborted) return;
    const now = verifier.clock();
    const head = verifier.gate.tip();
    if (!active && !stop.signal.aborted) {
      const cancel = new AbortController();
      const ready = () => fresh?.ok ?? verifier.ready();
      let again = false;
      const done = during('the check of main', () => refreshMain(root, { ...verifier, ready }, cancel.signal, () => { again = true; }))
        .catch(console.error).finally(() => { active = undefined; if (again && !stop.signal.aborted) setTimeout(poll, 0); });
      active = { cancel, done };
    }
    if (verifier.web && /^[a-f0-9]{40}$/i.test(head)) void during('the web build of main', () => checkMainWebBuild(root, head, verifier.web!)).catch(console.error);
    if (verifier.desktop && /^[a-f0-9]{40}$/i.test(head)) void during('the desktop build of main', () => checkMainWebBuild(root, head, verifier.desktop!, 'desktop')).catch(console.error);
    if (verifier.start && /^[a-f0-9]{40}$/i.test(head)) void during('the start of main', () => checkMainWebBuild(root, head, verifier.start!, 'start')).catch(console.error);
    if (verifier.types && /^[a-f0-9]{40}$/i.test(head)) void during('the types of main', () => checkMainTypes(root, head, verifier.types!)).catch(console.error);
    if (verifier.landed) void during('the check after a landing', () => verifier.landed!()).catch(console.error);
    freshenOverall(root);
    const { age, limit, status, checkStatus, web, summary, row } = mainStatus(root, now, head);
    // MAIN-ASKS-FOR-A-GATE: no result for so long, whatever became of the checks. Told again at the pace of the check itself.
    const without = Number.isFinite(age) ? age : (+now - from) / 60_000;   // never a result: counted from the start of this service
    if (verifier.refusals && without > opsNumber('main-red.yaml#result_overdue_min', root) && +now - askedAt >= opsNumber('main-red.yaml#period_min', root) * 60_000) {
      askedAt = +now;
      const minutes = Math.round(without);
      try {
        await report(root, now, head, `No result for main for ${minutes} min`,
          { ageMin: minutes, last: row?.head ?? null, refused: verifier.refusals() });
      } catch (error) { console.error('Main gate request will retry', error); }
    }
    // The web screen: broken for as long is said the same way, once (12-23 23:54: 45 minutes, 42 records, nobody knew).
    for (const [what, screen] of [['web', 'web screen'], ['desktop', 'desktop program']] as [MainBuild, string][]) {
      const web = readJson<WebBuildRow>(webBuildPath(root, what));
      const since = web?.since ?? (web?.ok === false ? web.at : undefined);   // a row of an older version has no start
      if (web && since && !web.ok) {
        const { openMsgStore } = await import('../../msg/msg-store.js'), { appendOnce } = await import('../../msg/append-once.js');
        mkdirSync(join(root, 'msg'), { recursive: true });
        const mail = openMsgStore(join(root, 'msg', 'messages.db'));
        try {
          appendOnce(mail, `main-${what}-broken:${since}`, () => ({ from: 'TRAIN-MANAGER', to: 'TC', intent: 'request', needsAck: true, refs: [`main-${what}-build`],
            body: `Main cannot build the ${screen} since ${since}. Last tried commit ${web.commit}. The failure inbox has the build output (ref main-${what}-build).` }));
        } catch (error) { console.error('Web build notice will retry', error); } finally { mail.close(); }
      }
    }
    const samples = (readJson<{ samples: (number | null)[] }>(file)?.samples ?? []).slice(1 - Math.ceil(3_600_000 / interval));
    samples.push(Number.isFinite(age) && age >= 0 ? age : null);
    const sorted = samples.filter((x): x is number => x !== null).sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(samples.length * .95) - 1] ?? null;
    // The screen of the headquarters says a file main cannot parse beside a web screen that does not build.
    const said = [summary, ...mainDoesNotParse(root)].filter(Boolean).join(' ') || undefined;
    writeJsonAtomic(file, { at: now.toISOString(), head, age, status, checkStatus, web, summary: said, samples, p95, overLimit: Number(p95 === null || p95 > limit) });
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

/**
 * MAIN-CHECK-OUTLIVES-TRAIN-BLOCK: the check of main in its own process (`eln land train main-status`). Inside the serve it stood still
 * whenever the intake did synchronous work: on 12-23 for 473 s, and an install waited for a newer green main. The child ends with the
 * serve (its channel closes). If it dies on its own, the serve starts it again after retryMs.
 */
export function childMainStatus(o: { retryMs: number; ledger: (e: Record<string, unknown>) => void; bin?: string }) {
  let child: ChildProcess | undefined, retry: ReturnType<typeof setTimeout> | undefined, stopping = false;
  let ended = Promise.resolve();
  const start = () => {
    const env = { ...process.env };
    delete env.ELANOUS_LAND_TRAIN_WORKER; // this child is not a train worker
    const c = child = spawnElanous(['land', 'train', 'main-status'], { bin: o.bin, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env });
    ended = new Promise(done => {
      const end = (why: string) => {
        if (child !== c) return;
        child = undefined;
        if (!stopping) {
          o.ledger({ event: 'train.main-status-child-ended', why, next: { action: `starts again in ${Math.round(o.retryMs / 1000)} s` } });
          // the child main check ended: start it again after retryMs, unless the serve is stopping
          retry = setTimeout(start, o.retryMs);
        }
        done();
      };
      c.once('error', error => end(error.message));
      c.once('close', (code, signal) => end(`code ${code ?? signal}`));
    });
  };
  start();
  return async () => {
    stopping = true;
    clearTimeout(retry);
    child?.kill('SIGTERM');
    await ended;
  };
}
