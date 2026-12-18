// TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY scenes (land audit 12-18: «queue resolution did not return a result or claim was busy» = refusal #1).
// Two real causes hid behind that one line:
//   ① the train's take waited on tick.lock, which the single-PR land tick holds for its whole run (decide · finisher · post) →
//      every pick during a tick dropped its whole composed train. Now both lanes claim under a short claim.lock.
//   ② a re-gate in flight (resolveCars' receipt-regate branch) returned neither a car nor a skip → logged as «unresolved».
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveClaimTake } from '../../cli/land-train-cli.js';
import { acquireLock, readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../land-graph.js';
import { parseLandTrainPolicy, type Car } from './plan.js';
import { parseQueue, pickTrain, type QueueLine, type ServeDeps } from './queue.js';
import { regateWorld } from '../../ux-sim/sim-world/land/GOAL-TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY-PROOF.js';

const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
const car = (pr: number): Car => ({ pr, head: String(pr % 10).repeat(40), files: [`src/cb/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' });

function serve(root: string, queue: string, resolve: ServeDeps['resolve'], lock?: { tries: number }) {
  let lines: QueueLine[] = parseQueue(queue);
  const rows: Record<string, unknown>[] = [];
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: () => {} },
    resolve, ledger: (r) => { rows.push(r); }, runTrain: async () => { throw new Error('unused'); }, wait: async () => {},
    claimTake: liveClaimTake(root, lock),
  };
  return { deps, rows, lines: () => lines.map((l) => l.pr) };
}

test('① a land tick running (tick.lock held) no longer drops the composed train — the take uses the short claim lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-claim-busy-'));
  const release = acquireLock(root)!; // the single-PR tick, mid-run
  try {
    const s = serve(root, '1\n2', async () => ({ cars: [car(1), car(2)], skipped: [] }));
    expect((await pickTrain(s.deps, policy, new Set(), new Set())).map((c) => c.pr)).toEqual([1, 2]);
    expect(s.rows).toEqual([{ event: 'train.take', prs: [1, 2] }]);
    expect(s.lines()).toEqual([]);
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});

test('① a claim lock that stays busy logs «claim-busy» (not «unresolved») and keeps the cars queued', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-claim-busy-'));
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const release = acquireLock(root, Date.now(), undefined, 'claim.lock')!;
  try {
    const s = serve(root, '1\n2', async () => ({ cars: [car(1), car(2)], skipped: [] }), { tries: 1 });
    expect(await pickTrain(s.deps, policy, new Set(), new Set())).toEqual([]);
    expect(s.rows).toEqual([{ event: 'train.intake-skip', skipped: [1, 2].map((pr) => expect.objectContaining({ pr, reason: 'claim-busy' })) }]);
    expect(s.lines()).toEqual([1, 2]);
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});

test('① a single-lane claim found at the take is named «lane-claimed»', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-claim-busy-'));
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  appendFileSync(join(root, 'land-graph', 'ledger.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), mode: 'live', event: 'landing', pr: 1, head: car(1).head })}\n`);
  try {
    const s = serve(root, '1\n2', async () => ({ cars: [car(1), car(2)], skipped: [] }));
    expect((await pickTrain(s.deps, policy, new Set(), new Set())).map((c) => c.pr)).toEqual([2]);
    expect(s.rows[0]).toEqual({ event: 'train.intake-skip', skipped: [expect.objectContaining({ pr: 1, reason: 'lane-claimed' })] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('② the real resolveCars re-gate branch → pickTrain: stays queued · no strike · logged «receipt-regate»', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-claim-busy-'));
  try {
    const w = await regateWorld(root, 47714);
    expect(w.took).toEqual([]);
    expect(w.rows.filter((e) => e.event === 'train.receipt-regate').map((e) => e.pr)).toEqual([47714]);
    expect(w.rows.filter((e) => e.event === 'train.intake-skip')).toEqual([{ event: 'train.intake-skip',
      skipped: [expect.objectContaining({ pr: 47714, kind: 'defer', reason: 'receipt-regate' })] }]);
    expect(w.queued).toEqual([47714]);
    expect(w.strikes).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('① the tick yields at the reservation to a PR a train took after the tick started (no double claim)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-claim-busy-'));
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const pr = (n: number): PrInfo => ({ number: n, head: String(n % 10).repeat(40), base: 'main', draft: false, state: 'OPEN',
    title: `feat: claim-busy #${n}`, author: 'HAND-100', files: [`src/cb/${n}.ts`], headRef: `h/${n}` });
  const prs = [pr(11), pr(12)];
  const rcpt = (p: PrInfo): Receipt => ({ dir: `/sim/PREGATE-GREEN/${p.number}-sim`, head: p.head, host: 'sim', focused: [`src/cb/${p.number}.test.ts`], rawDir: '', focusedExit: 0, grade: 'L2' });
  const landed: number[] = [];
  const deps: LandDeps = {
    now: () => new Date(), stateRoot: root, mode: 'live', slots: 4,
    listPrs: async () => prs, prNow: async (n) => prs.find((p) => p.number === n) ?? null,
    receipt: (n, head) => { const p = prs.find((x) => x.number === n); return p && p.head === head ? rcpt(p) : null; },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    // the train takes #11 while this tick is between its decide snapshot and the reservation
    staleRevert: (p) => {
      if (p.number === 11) appendFileSync(join(root, 'land-graph', 'train.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), event: 'train.take', prs: [11] })}\n`);
      return { ok: true };
    },
    land: async (p) => { landed.push(p.number); return { rc: 0, text: 'merged' }; },
    post: () => {}, record: () => {},
  };
  try {
    const out = await tickLand(deps);
    const rows = readLedger(root);
    expect(rows.filter((r) => r.pr === 11 && r.event === 'landing')).toEqual([]);
    expect(out.decisions.find((d) => d.pr === 11 && d.action === 'wait')?.why).toContain('boarded on a land train');
    expect(rows.some((r) => r.pr === 12 && r.event === 'landing')).toBe(true);
    expect(landed).not.toContain(11);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
