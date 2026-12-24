// Without this rule, a system-landed PR that breaks a test on main stays red until a human notices, or gets blindly reverted without proof.
// Rule: only system landings in windowH; two distinct servers must prove the red is new; open one repair goal first and wait repairWaitMin;
// if still red, open an ordinary revert PR unless conflicted or on a protected path; more than revertMax reverts in revertOf stops the share.
// What stays with a person: hand-landed PRs are never touched, protected paths are never reverted, and conflicts/stops notify the operator.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { handPath } from './fleet-lands.js';

type MaybePromise<T> = T | Promise<T>;
export interface Landing { deskGreen?: { main: string; job: string; gainedJob?: string }; pr: number; head: string; merged: string; parent: string; at: number; files: string[]; }
export interface LandedRedPolicy { windowH: number; candidatesMax: number; repairWaitMin: number; revertMax: number; revertOf: number; }
export type CheckResult = { state: 'done'; host: string; failures: readonly string[] } | { state: 'unmeasured' } | { state: 'waiting' };
export interface LandedRedPorts {
  now: () => MaybePromise<number>;
  book: string;
  landings: () => MaybePromise<readonly Landing[]>;
  /** The tests red on main now. `at` = when that was first seen: a later landing did not cause it. */
  reds: () => MaybePromise<readonly { test: string; seenOn?: string; at?: number }[]>;
  /** May this landing reach this test at all? Absent = every landing is asked. */
  reaches?: (landing: Landing, test: string) => MaybePromise<boolean>;
  check: (landing: Landing, tests: readonly string[], avoid: readonly string[]) => MaybePromise<CheckResult>;
  repair: (landing: Landing, tests: readonly string[]) => MaybePromise<string>;
  /** Is one of these tests red on main at this moment, and was it green before the landing? Asked once more right before a revert. Absent = yes. */
  stillRed?: (landing: Landing, tests: readonly string[]) => MaybePromise<boolean | 'waiting'>;
  repairGreen: (landing: Landing) => MaybePromise<boolean>;
  revert: (landing: Landing) => MaybePromise<{ ok: true; pr: number } | { ok: false; conflict?: boolean; reason?: string }>;
  tell: (line: string) => MaybePromise<void>;
  /** READS-AFTER-LANDING: goes back to measuring every PR before it lands · true = it did not do so yet, and the share stays. */
  tighten?: (why: string) => MaybePromise<boolean>;
  stopShare: (why: string) => MaybePromise<number | void>;
  resumeShare?: (prevShare: number, why: string) => MaybePromise<boolean | void>;
}

/** A revert that fails for another reason than a conflict is tried again at the next ticks, so many times. */
const REVERT_TRIES = 5;

interface TestProof { hosts: string[]; tries: number; ended?: boolean; proven?: boolean; }
interface CaseRecord {
  pr: number; at: number;
  tests: Record<string, TestProof>;
  repairAt?: number; repairId?: string;
  reverted?: boolean; revertTries?: number; told?: boolean; closed?: boolean;
}
interface Book { /** reverts of landings before this no longer count */ tightenedAt?: number; cases: Record<string, CaseRecord>; shareStopped?: boolean; stoppedSharePct?: number; }

function readBook(path: string): Book {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Book>;
    if (!raw || typeof raw !== 'object' || !raw.cases || typeof raw.cases !== 'object') return { cases: {} };
    const stoppedSharePct = typeof raw.stoppedSharePct === 'number' && Number.isFinite(raw.stoppedSharePct) && raw.stoppedSharePct > 0
      ? raw.stoppedSharePct : undefined;
    return { cases: raw.cases, ...(typeof raw.tightenedAt === 'number' ? { tightenedAt: raw.tightenedAt } : {}), shareStopped: Boolean(raw.shareStopped), ...(stoppedSharePct !== undefined ? { stoppedSharePct } : {}) };
  } catch { return { cases: {} }; }
}

function writeBook(path: string, book: Book): void {
  const entries = Object.entries(book.cases);
  if (entries.length > 200) {
    entries.sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0));
    book.cases = Object.fromEntries(entries.slice(0, 200));
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(book, null, 2));
  renameSync(tmp, path);
}

export function revertBranch(repo: string, landing: Landing): { ok: true; branch: string } | { ok: false; conflict?: boolean; reason?: string } {
  const branch = `fleet/revert-${landing.pr}`;
  const wt = mkdtempSync(join(tmpdir(), 'fleet-revert-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  try {
    // An earlier try pushed the branch and stopped before its pull request.
    if (git(repo, 'ls-remote', 'origin', `refs/heads/${branch}`)) return { ok: true, branch };
    git(repo, 'worktree', 'add', '--detach', wt, 'origin/main');
    try {
      git(wt, 'revert', '--no-edit', landing.merged);
    } catch {
      try { git(wt, 'revert', '--abort'); } catch { /* ignore */ }
      return { ok: false, conflict: true };
    }
    git(wt, 'push', 'origin', `HEAD:refs/heads/${branch}`);
    return { ok: true, branch };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    try { git(repo, 'worktree', 'remove', '--force', wt); } catch { /* ignore */ }
    rmSync(wt, { recursive: true, force: true });
  }
}

export async function landedRedTick(ports: LandedRedPorts, policy: LandedRedPolicy): Promise<void> {
  const book = readBook(ports.book);
  const now = await ports.now();
  const landings = await ports.landings();
  const reds = await ports.reds();
  const windowMs = policy.windowH * 3_600_000;
  const inWindow = landings.filter(l => now - l.at <= windowMs);

  // Map each landing PR to the red tests for which it is among the newest candidatesMax landings
  const testsByPr = new Map<number, string[]>();
  for (const r of reds) {
    const before = inWindow.filter(l => r.at === undefined || l.at <= r.at).slice(0, policy.candidatesMax);
    for (const l of before) {
      const known = book.cases[String(l.pr)];
      if (known?.closed || known?.tests[r.test]?.ended) continue;
      if (ports.reaches && !known?.tests[r.test] && !await ports.reaches(l, r.test)) continue;
      const list = testsByPr.get(l.pr) ?? [];
      if (!list.includes(r.test)) list.push(r.test);
      testsByPr.set(l.pr, list);
    }
  }

  for (const landing of inWindow) {
    const key = String(landing.pr);
    const rec: CaseRecord = book.cases[key] ?? { pr: landing.pr, at: landing.at, tests: {} };
    book.cases[key] = rec;
    if (rec.closed) continue;

    try {
      if (rec.repairAt !== undefined) {
        const proven = Object.keys(rec.tests).filter(t => rec.tests[t]!.proven);
        if (await ports.repairGreen(landing)) { rec.closed = true; continue; }
        if (now - rec.repairAt < policy.repairWaitMin * 60_000) continue;

        const protectedReason = handPath(landing.files);
        if (protectedReason) {
          if (!rec.told) { await ports.tell(`PR #${landing.pr} on protected path (${protectedReason}); keeping repair ${rec.repairId ?? ''}`); rec.told = true; }
          rec.closed = true;
          continue;
        }
        // Another pull request can have made main green again: then nothing is left to take back.
        const still = ports.stillRed ? await ports.stillRed(landing, proven) : true;
        if (still === 'waiting') continue;
        if (!still) { rec.closed = true; continue; }
        const rev = await ports.revert(landing);
        if (!rev.ok && !rev.conflict && (rec.revertTries = (rec.revertTries ?? 0) + 1) < REVERT_TRIES) continue;
        if (!rev.ok) {
          if (!rec.told) { await ports.tell(`PR #${landing.pr} revert blocked (${rev.conflict ? 'conflict' : rev.reason ?? 'error'}); keeping repair ${rec.repairId ?? ''}`); rec.told = true; }
          rec.closed = true;
          continue;
        }
        rec.reverted = true;
        rec.closed = true;
        continue;
      }

      const candidates = (testsByPr.get(landing.pr) ?? []).filter(t => !rec.tests[t]?.ended && !rec.tests[t]?.proven).slice(0, policy.candidatesMax);
      if (candidates.length === 0) continue;

      const avoid = [...new Set(candidates.flatMap(t => rec.tests[t]?.hosts ?? []))];
      const res = await ports.check(landing, candidates, avoid);
      if (res.state === 'waiting') continue;

      const provenTests: string[] = [];
      for (const t of candidates) {
        const p: TestProof = rec.tests[t] ?? { hosts: [], tries: 0 };
        rec.tests[t] = p;
        if (res.state === 'unmeasured') {
          p.tries += 1;
          if (p.tries >= 3) p.ended = true;
        } else if (!res.failures.includes(t)) {
          p.ended = true;
        } else if (p.hosts.includes(res.host)) {
          p.tries += 1;
          if (p.tries >= 3) p.ended = true;
        } else {
          p.hosts.push(res.host);
          if (p.hosts.length >= 2) { p.proven = true; p.ended = true; provenTests.push(t); }
        }
      }

      if (provenTests.length > 0 && rec.repairAt === undefined) {
        rec.repairId = await ports.repair(landing, provenTests);
        rec.repairAt = now;
      }
    } catch {
      // Leave other landings alone; this case will be tried again at the next tick.
    }
  }

  // Counted at every tick, so a stop or resume that failed is tried again, and the prior share is restored once reverts clear.
  const reverts = landings.slice(0, policy.revertOf).filter(l => l.at > (book.tightenedAt ?? 0) && book.cases[String(l.pr)]?.reverted).length;
  try {
    if (reverts <= policy.revertMax) {
      if (book.shareStopped) {
        const why = `${reverts} reverts in the last ${policy.revertOf} system landings`;
        const prevShare = book.stoppedSharePct;
        const resumed = prevShare && prevShare > 0 && ports.resumeShare ? await ports.resumeShare(prevShare, why) : false;
        book.shareStopped = false;
        delete book.stoppedSharePct;
        if (resumed !== false && prevShare && prevShare > 0 && ports.resumeShare) {
          await ports.tell(`The system may land again: ${why} (system_share_pct -> ${prevShare})`);
        }
      }
    } else if (!book.shareStopped) {
      const why = `${reverts} reverts in the last ${policy.revertOf} system landings`;
      if (await ports.tighten?.(why)) {
        book.tightenedAt = now;
        await ports.tell(`The system measures every PR again before it lands: ${why} (freshness.reads_after_landing -> 0)`);
      } else {
        const prev = await ports.stopShare(why);
        book.shareStopped = true;
        if (typeof prev === 'number' && Number.isFinite(prev) && prev > 0) book.stoppedSharePct = prev;
        else delete book.stoppedSharePct;
        await ports.tell(`The system lands nothing more: ${why}`);
      }
    }
  } finally { writeBook(ports.book, book); }
}
