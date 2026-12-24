// TRAIN-VERIFY-RECEIPT-TRANSIENT scenes (OP 12-08 · train.jsonl 18:15 KST: a GREEN 7-car train [44054 43932 44210 44212 44218 43646
// 44224] went back WHOLE — every car «Pull request commit could not be verified» within 20 s at the land re-verify · a read outage,
// not 7 facts · landed 0). The REAL graph (graphs/land/train.yaml) over fake ports with the SHIPPED land-train.yaml («after») and the
// same file without its `verify:` block («before» = one read). No shadow mode.
//   ① RED→GREEN: ONE shared 20-s read outage (virtual clock) at the land re-verify → before: 0 land · 7 back · after: 7 land on ONE check (2 re-reads · 20 s)
//   ② a read that stays down past the retries → the cars go back (never land unverified) after exactly read_retries re-reads
//   ③ a real fact (head moved · not transient) is never retried — it goes back on the first read
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../kit/gh-governor/index.js';
import { runLandTrain, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from './plan.js';

const ROOT = resolve(import.meta.dir, '../../..');
const SRC = readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8');
const AFTER = parseLandTrainPolicy(SRC);
const BEFORE = parseLandTrainPolicy(SRC.replace(/^verify:\n(?:[ \t]+.*\n)+/mu, ''));
const sha = (n: number) => n.toString(16).padStart(40, '0');
const PRS = [44054, 43932, 44210, 44212, 44218, 43646, 44224];
const car = (pr: number): Car => ({ pr, head: sha(pr), files: [`src/k/${pr}.ts`], changedLines: 40, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-sim` });

/** `down(pr, call, clock, checkedAt)` = the verify read of this car fails (transient) · `checkedAt` = the virtual time the combined
 *  check returned (null before) · `moved` = the head really moved (a fact). */
function world(down: (pr: number, call: number, clock: number, checkedAt: number | null) => boolean, moved: ReadonlySet<number> = new Set()) {
  let main = 1; let clock = Date.parse('2026-12-08T09:15:00Z'); let checkedAt: number | null = null;
  const checks: number[][] = []; const lands: number[] = []; const waits: number[] = []; const rows: Record<string, unknown>[] = [];
  const calls = new Map<number, number>();
  const ports: TrainPorts = {
    async main() { return sha(0xa000 + main); },
    async build(_m, cars) { return { commit: sha(0xb000 + checks.length), merged: [...cars], conflicts: [] }; },
    async check(_c, _m, cars) { checks.push(cars.map((c) => c.pr)); clock += 5 * 60_000; checkedAt = clock; return { verdict: 'green', detail: 'sim green', signature: '' }; },
    async land(c) { lands.push(c.pr); main++; clock += 60_000; return { landed: true, detail: 'sim land', mergeSha: sha(0xa000 + main) }; },
    async verifyReceipt(c) {
      const n = (calls.get(c.pr) ?? 0) + 1; calls.set(c.pr, n);
      if (moved.has(c.pr) && n > 1) return { why: 'head moved: new commits', reboard: { to: sha(c.pr + 1) } };
      if (down(c.pr, n, clock, checkedAt)) return { why: 'Pull request commit could not be verified', reboard: { to: null }, transient: true };
      return { reviewRequired: false, head: c.head, receipt: c.receipt };
    },
    async wait(ms) { waits.push(ms); clock += ms; },
    now: () => clock,
    ledger: (e) => { rows.push(e); },
  };
  return { ports, checks, lands, waits, rows, calls };
}
const run = async (w: ReturnType<typeof world>, policy: LandTrainPolicy) => {
  const root = mkdtempSync(join(tmpdir(), 'train-verify-transient-'));
  try { return await runLandTrain(PRS.map(car), w.ports, policy, { root }); } finally { rmSync(root, { recursive: true, force: true }); }
};

describe('TRAIN-VERIFY-RECEIPT-TRANSIENT (shipped policy · real graph)', () => {
  test('the shipped verify block parses · absent = one read', () => {
    expect([AFTER.verify, BEFORE.verify]).toMatchObject([{ readRetries: 3, readRetrySec: 45 }, undefined]);
  });

  test('LAND-LOCAL-GIT-REFRESH-TIMEOUT: the retries span one local-git-latest refresh cadence (gh-governor.yaml)', () => {
    const gov = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(ROOT), 'utf8'));
    const v = AFTER.verify!;
    expect(v.readRetries * v.readRetrySec).toBeGreaterThan(gov.localGitLatest.refreshIntervalSec);
  });

  test('LAND-LOCAL-GIT-REFRESH-TIMEOUT scene: a 125-s stale read (one refresh cadence) at the re-verify — 10 s retries lose the GREEN train · 45 s land it', async () => {
    const STALE_MS = 125_000;
    const down = (_pr: number, _n: number, now: number, at: number | null) => at !== null && now >= at && now < at + STALE_MS;
    const old = world(down);
    await run(old, { ...AFTER, verify: { ...AFTER.verify!, readRetrySec: 10 } });
    expect(old.lands.length).toBeLessThan(PRS.length);
    const now = world(down);
    await run(now, AFTER);
    expect(now.lands.length).toBe(PRS.length);
    expect(now.checks.length).toBe(1);
    expect(now.waits).toEqual([45_000, 45_000, 45_000]);
  });

  test('① RED→GREEN: a 20-s read outage at the land re-verify — before 0 land · after 7 land on one check', async () => {
    // ONE shared 20-s outage on the virtual clock, starting when the combined check returns (the land re-verify) — every car's read
    // inside it fails, any read after it works (the 12-08 18:15 shape: 7 cars «could not be verified» within 20 s)
    const OUTAGE_MS = 20_000;
    const down = (_pr: number, _n: number, now: number, at: number | null) => at !== null && now >= at && now < at + OUTAGE_MS;
    const b = world(down); const rb = await run(b, BEFORE);
    const a = world(down); const ra = await run(a, AFTER);
    console.log(`[verify-transient ①] before: landed ${b.lands.length} · sent back ${rb.sentBack.length} · checks ${b.checks.length} | after: landed ${a.lands.length} · checks ${a.checks.length} · re-reads ${a.rows.filter((r) => r.event === 'train.verify-retry').length} · waited ${a.waits.reduce((x, y) => x + y, 0) / 1000}s`);
    expect([b.lands, rb.sentBack.map((s) => s.pr).sort()]).toEqual([[], [...PRS].sort()]);
    expect([a.lands, a.checks]).toEqual([PRS, [PRS]]);
  });

  test('② a read that stays down → the cars go back after read_retries re-reads (never land unverified)', async () => {
    const w = world((_pr, n) => n >= 2); // the read never comes back
    const r = await run(w, AFTER);
    expect([w.lands, r.sentBack.map((s) => s.pr).sort(), w.calls.get(PRS[0]!)]).toEqual([[], [...PRS].sort(), 1 + 1 + 3]);
  });

  test('③ a real fact (head moved) is never retried, and holds back only its own PR', async () => {
    const w = world(() => false, new Set([44210]));
    const r = await run(w, AFTER);
    expect([w.rows.filter((x) => x.event === 'train.verify-retry').length, [...w.lands].sort(), r.sentBack.map((s) => s.pr)]).toEqual([0, [43646, 43932, 44054, 44212, 44218, 44224], [44210]]);
  });
});
