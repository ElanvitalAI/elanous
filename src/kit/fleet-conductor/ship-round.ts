// ONE-FLEET-SPLIT-SHIP — sending finished work to GitHub leaves the round that hands out work.
// S: shipPending ran inside harvest while conductor.turn was held (up to 240 s), blocking seat refills and goal intake.
// Q: how does finished work ship side by side without holding the ledger turn or letting one hanging ship block others?
// A: a short turn claims a ticket on goals in status `ship`, each goal pushes and opens/finds its PR with no turn held, and a short turn
//    writes the result (if the goal still holds that ticket, host and branch).
// 세 얼굴: 관측 = `ship-round` ⊕ `hq-shipped`/`hq-ship-failed`/`ship-late` events / 판단 근거 = isShipTicketLive + ticket match /
//          수복과 인계 = a live round shuts out a second one; a dead round's ticket is taken over once its pid dies or ticket_stale_sec passes.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkNew } from './turn.js';
import {
  readLedger,
  sendShip,
  shipDue,
  takeShipTickets,
  SHIP_WRITE_BUSY as BUSY,
  writeShipResult,
  type ConductorDeps,
  type ShipTicketJob,
  type ShipToHqResult,
} from './graph-nodes.js';

export interface ShipPolicy {
  readonly concurrency: number;
  readonly loopSec: number;
  readonly everySec: number;
  readonly ticketStaleSec: number;
  readonly retryWaitSec: number;
  /** how often the loop looks at the gates of the pull requests it opened */
  readonly gateEverySec?: number;
}
export const SHIP_FILE = 'ship-round.json';
export const SHIP_LOCK = 'ship-round.lock';
export const shipRun = (runId: string): string => `ship-${runId}`;

interface RoundLock { readonly pid: number; readonly run: string; readonly at: string }
const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};
const readLock = (path: string): RoundLock | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as RoundLock; } catch { return null; } };

export function claimShipRound(d: Pick<ConductorDeps, 'dir' | 'runId'> & { now?: Date; policy?: { ship: Pick<ShipPolicy, 'loopSec' | 'ticketStaleSec'> }; ports?: { clock?(): number } }, staleSec?: number): { ok: true; release: () => void } | { ok: false; holder: string } {
  const path = join(d.dir, SHIP_LOCK);
  const nowMs = d.ports?.clock ? d.ports.clock() : d.now ? d.now.getTime() : Date.now();
  const maxAgeMs = (staleSec ?? (d.policy ? d.policy.ship.loopSec + d.policy.ship.ticketStaleSec : 1440)) * 1000;
  const payload = JSON.stringify({ pid: process.pid, run: d.runId, at: new Date(nowMs).toISOString() } satisfies RoundLock);
  if (!linkNew(path, payload)) {
    const cur = readLock(path);
    const atMs = cur ? Date.parse(cur.at) : NaN;
    const stale = Number.isFinite(atMs) && nowMs - atMs > maxAgeMs;
    if (cur && typeof cur.pid === 'number' && pidAlive(cur.pid) && !stale) return { ok: false, holder: cur.run };
    rmSync(path, { force: true });
    if (!linkNew(path, payload)) {
      const again = readLock(path);
      return { ok: false, holder: again?.run ?? 'unknown' };
    }
  }
  return {
    ok: true,
    release: () => {
      const cur = readLock(path);
      if (cur?.pid === process.pid && cur.run === d.runId) rmSync(path, { force: true });
    },
  };
}

const writeRoundState = (d: Pick<ConductorDeps, 'dir' | 'runId'>, extra: Record<string, unknown>): void => {
  mkdirSync(d.dir, { recursive: true });
  const path = join(d.dir, SHIP_FILE), tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), run: d.runId, pid: process.pid, ...extra }));
  renameSync(tmp, path);
};

function pendingShipCount(d: ConductorDeps, retryWaitSec = 0): number {
  const nowMs = d.ports.clock ? d.ports.clock() : d.now.getTime();
  return Object.values(readLedger(d).goals)
    .filter(g => (g.status === 'ship' || g.status === 'outer-check' && g.clockLocal) && g.ship && shipDue(g.ship, nowMs, d.policy.ship.ticketStaleSec, retryWaitSec))
    .length;
}

const WRITE_TRIES = 20; // not-policy: then the ticket goes stale and the next round finds the same pull request
async function runOneJob(fresh: () => ConductorDeps, job: ShipTicketJob, queued: number[]): Promise<string> {
  let r: ShipToHqResult;
  try {
    r = await sendShip(fresh(), job);
  } catch (e) {
    r = { ok: false, detail: String(e).slice(0, 300) };
  }
  // The branch is pushed: its result waits for the turn as long as another holds it, and is not thrown away.
  for (let tries = 0; ; tries++) {
    const res = await writeShipResult(fresh(), job, r, queued);
    if (res !== BUSY || tries >= WRITE_TRIES) return res === BUSY ? 'late' : res ?? 'late';
    await new Promise(done => setTimeout(done, 1_000)); // another writer holds the ledger: give it a second
  }
}

/** One pass: claim up to `ship.concurrency` tickets under a short turn, send them side by side with no turn held, and write each result under a short turn. */
export async function nodeShipRound(deps: ConductorDeps): Promise<{ outcome: 'ok' | 'none'; shipped: Record<string, string>; queued: number[] }> {
  const d: ConductorDeps = { ...deps, runId: shipRun(deps.runId) };
  if (pendingShipCount(d) === 0) return { outcome: 'none', shipped: {}, queued: [] };
  const jobs = await takeShipTickets(d, { limit: d.policy.ship.concurrency });
  if (!jobs.length) return { outcome: 'none', shipped: {}, queued: [] };
  const shipped: Record<string, string> = {};
  const queued: number[] = [];
  await Promise.all(jobs.map(async job => {
    shipped[job.goalId] = await runOneJob(() => d, job, queued);
  }));
  return { outcome: 'ok', shipped, queued };
}

/** Trigger body: polls every `everySec` up to `loopSec`, keeping up to `concurrency` ships in flight side by side. */
export async function shipLoop(fresh: () => ConductorDeps, p: ShipPolicy, gates?: () => Promise<string>): Promise<Record<string, unknown> & { outcome: string }> {
  const base = fresh();
  const mine: ConductorDeps = { ...base, runId: shipRun(base.runId) };
  const claim = claimShipRound(mine, p.loopSec + p.ticketStaleSec);
  if (!claim.ok) return { outcome: 'busy', holder: claim.holder };
  const until = Date.now() + p.loopSec * 1000;
  const inFlight = new Set<Promise<void>>();
  const shipped: Record<string, string> = {};
  const queued: number[] = [];
  // A look reads the whole ledger, which costs HQ a second: only when the file changed, and every half minute for a retry that is due.
  const changedAt = (): number => { try { return statSync(join(base.dir, 'ledger.json')).mtimeMs; } catch { return -1; } };
  let passes = 0, stamp = -2, lookedAt = 0;
  let lastError: string | undefined, gateAt = 0, gate: Promise<void> | null = null;
  const looks: Record<string, number> = {};
  writeRoundState(mine, { passes, inFlight: 0 });
  try {
    for (;;) {
      passes++;
      try {
        const now = changedAt(), look = now !== stamp || Date.now() - lookedAt >= 30_000; // not-policy: the slowest look, for retries
        if (look) { stamp = now; lookedAt = Date.now(); }
        while (look && inFlight.size < p.concurrency) {
          const d = fresh();
          if (pendingShipCount(d, p.retryWaitSec) === 0) break;
          const jobs = await takeShipTickets({ ...d, runId: shipRun(d.runId) }, { limit: p.concurrency - inFlight.size, retryWaitSec: p.retryWaitSec });
          if (!jobs.length) break;
          for (const job of jobs) {
            const task = runOneJob(() => { const f = fresh(); return { ...f, runId: shipRun(f.runId) }; }, job, queued)
              .then(res => { shipped[job.goalId] = res; })
              .catch(e => { lastError = String(e).slice(0, 300); })
              .finally(() => { inFlight.delete(task); });
            inFlight.add(task);
          }
        }
        writeRoundState(mine, { passes, inFlight: inFlight.size, shipped: Object.keys(shipped).length });
        if (gates && !gate && Date.now() - gateAt >= (p.gateEverySec ?? p.everySec) * 1000) {
          gateAt = Date.now();
          gate = gates().then(r => { looks[r] = (looks[r] ?? 0) + 1; }).catch(e => { lastError = String(e).slice(0, 300); looks.error = (looks.error ?? 0) + 1; }).finally(() => { gate = null; });
        }
      } catch (e) {
        lastError = String(e).slice(0, 300);
      }
      if (Date.now() + p.everySec * 1000 >= until) break;
      await new Promise(r => setTimeout(r, p.everySec * 1000)); // nothing to send yet: look at the ledger again after this
    }
    await Promise.allSettled([...inFlight, ...(gate ? [gate] : [])]);
    writeRoundState(mine, { passes, inFlight: 0, shipped: Object.keys(shipped).length });
  } finally {
    claim.release();
  }
  return { outcome: lastError && !Object.keys(shipped).length ? 'error' : 'ok', passes, shipped, queued, ...(gates ? { looks } : {}), ...(lastError ? { lastError } : {}) };
}
