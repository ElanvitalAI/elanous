// TRAIN-DRAIN-RELEASE (12-09 03:3x KST 실측 · train.jsonl 12-08 04:30Z~18:07Z): 8 managed upgrades drained 37–3947 s (sum ≈ 4 h of
// 14 h). The successor's reservation was the snapshot at release (in-flight ⊕ repairing ⊕ parked PRs · in-flight files) and held
// until the retiring worker exited: 18:06Z handoff held 27 PRs for 2137 s — 3 parked before the release (#44413 since 16:36),
// 6 parked by trains that finished during the drain — and the new serve composed 1-car trains from what was left (17:34–18:13Z
// every take = 1 car · busy-files 14 · class 10). The first pick after the 9 were requeued took 6 cars.
// Scene: a retiring serve keeps its reservation live — a train that ends gives its files and PRs back, a parked car whose backoff
// is over goes back to the queue file at once (no wait for the last train), and the successor reads the live reservation.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseQueue, serveQueue, type QueueLine } from './queue.js';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { liveReservations, writeLiveReservations, type TrainReservations } from './upgrade-handoff.js';

const head = 'a'.repeat(40);
const car = (pr: number) => ({ pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' });

test('TRAIN-DRAIN-RELEASE · a draining serve gives back finished trains and due parked cars while its last train still runs', async () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
  policy.intake = { ...policy.intake, workers: 2, idleSec: 0.01, holdBackoffSec: 0.05 };
  let lines: QueueLine[] = parseQueue('1|p1\n2|p1\n3|p1\n');
  const rows: Record<string, unknown>[] = [];
  const updates: TrainReservations[] = [];
  let released: TrainReservations | null = null;
  let upgradeAsked = false;
  let openFirst!: () => void; const first = new Promise<void>((r) => { openFirst = r; });
  let openLast!: () => void; const last = new Promise<void>((r) => { openLast = r; });
  let restarted = false;
  const served = serveQueue({
    ledger: (r) => rows.push(r),
    wait: (ms) => Bun.sleep(ms),
    queue: {
      read: () => lines,
      take: (prs) => { lines = lines.filter((q) => !prs.includes(q.pr)); },
      requeue: (items) => { lines = [...items, ...lines]; },
    },
    resolve: async (prs) => ({ cars: prs.map(car), skipped: [] }),
    // two trains: [1,2] (1 lands · 2 parked on a hold backoff) and [3] (the last one — still running while 2 comes back)
    runTrain: async (cars) => {
      const prs = cars.map((c) => c.pr);
      if (prs.includes(3)) {
        await last;
        return { ...emptyTrainResult(), status: 'done', landed: [{ pr: 3, head, train: 2 }], culprits: [], refused: [], sentBack: [] };
      }
      await first;
      return { ...emptyTrainResult(), status: 'done', landed: [{ pr: 1, head, train: 1 }], culprits: [], refused: [],
        sentBack: [{ pr: 2, why: 'red that is not clearly the car (classify-red hold) — HOLD', park: { head, backoff: true } }] };
    },
    handoff: {
      reserve: () => ({ files: [], prs: [] }),
      release: async (_u, r) => { released = r; return true; },
      update: (r) => { updates.push(r); },
      intake: () => {},
      composed: () => {},
      wake: new Promise<void>(() => {}),
    },
    upgrade: {
      pending: () => (upgradeAsked ? { from: 'old', to: 'new' } : null),
      restart: () => { restarted = true; },
    },
  }, { ...policy, train: { ...policy.train, maxCars: 2, minCars: 2 } });
  // both trains in flight before the upgrade is seen
  for (let i = 0; i < 200 && rows.filter((r) => r.event === 'train.take').length < 2; i++) await Bun.sleep(5);
  expect(rows.filter((r) => r.event === 'train.take').map((r) => r.prs)).toEqual([[1, 2], [3]]);
  upgradeAsked = true;
  for (let i = 0; i < 200 && !updates.length; i++) await Bun.sleep(5);
  expect(released).toBeNull();
  expect(updates[0]!.prs.sort()).toEqual([1, 2, 3]);
  openFirst();
  // the [1,2] train ends · car 2 parks (backoff 50 ms) · the drain gives it back and drops the finished files while [3] still runs
  for (let i = 0; i < 400 && !rows.some((r) => r.event === 'train.drain-release'); i++) await Bun.sleep(5);
  expect(restarted).toBe(false);
  expect(lines.map((q) => q.pr)).toEqual([2]);
  expect(lines[0]!.note).toContain('parked:');
  const live = updates.at(-1)!;
  expect(live.prs).toEqual([3]);
  expect(live.identities).toEqual({ 3: { head } });
  expect(live.files).toEqual(['src/3.ts']);
  expect(rows.some((r) => r.event === 'train.drain-release' && (r.prs as number[]).includes(2))).toBe(true);
  openLast();
  await served;
  expect(restarted).toBe(true);
  expect<TrainReservations | null>(released).toEqual({ files: [], prs: [] });
  // the exit requeue has nothing left to give back (car 2 went back once, during the drain)
  expect(lines.filter((q) => q.pr === 2)).toHaveLength(1);
});

// DRAIN-LEAVES-THE-READ, 12-24 11:34: the read of the parked cars hung for its whole 600 s while the new worker stood ready.
test('a worker that is asked to go leaves a hanging read of the parked cars, loses none of them and boards nothing new', async () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
  policy.intake = { ...policy.intake, workers: 1, idleSec: 0.01, holdBackoffSec: 0.05 };
  let lines: QueueLine[] = parseQueue('1|p1\n2|p1\n'), hanging = false, asked = false, released = 0, restarted = false;
  const rows: Record<string, unknown>[] = [];
  let wakeUp!: () => void; const wake = new Promise<void>(r => { wakeUp = r; });
  const served = serveQueue({
    ledger: r => rows.push(r), wait: ms => Bun.sleep(ms),
    queue: { read: () => lines, take: prs => { lines = lines.filter(q => !prs.includes(q.pr)); }, requeue: items => { lines = [...items, ...lines]; } },
    resolve: async prs => {
      if (rows.some(r => r.event === 'train.serve-done')) { hanging = true; await new Promise<void>(() => {}); }
      return { cars: prs.map(car), skipped: [] };
    },
    runTrain: async () => ({ ...emptyTrainResult(), status: 'done', landed: [{ pr: 1, head, train: 1 }], culprits: [], refused: [],
      sentBack: [{ pr: 2, why: 'red that is not clearly the car (classify-red hold) — HOLD', park: { head, backoff: true } }] }),
    handoff: { reserve: () => ({ files: [], prs: [] }), release: async () => { released++; return true; }, update: () => {}, intake: () => {}, composed: () => {}, wake },
    upgrade: { pending: () => asked ? { from: 'old', to: 'new' } : null, restart: () => { restarted = true; } },
  }, { ...policy, train: { ...policy.train, maxCars: 2, minCars: 2 } });
  for (let i = 0; i < 400 && !hanging; i++) await Bun.sleep(5);
  expect(hanging).toBe(true);
  lines = [...lines, ...parseQueue('3|p1\n')];
  asked = true; wakeUp();
  expect(await Promise.race([served.then(() => 'left'), Bun.sleep(3_000).then(() => 'still reads')])).toBe('left');
  expect([released, restarted]).toEqual([1, true]);
  expect(lines.map(q => q.pr).sort()).toEqual([2, 3]);
  expect(rows.filter(r => r.event === 'train.take')).toHaveLength(1);
  expect(rows.some(r => r.event === 'train.drain-left-read')).toBe(true);
});

test('TRAIN-DRAIN-RELEASE · the successor reads the live reservation (only ever smaller than the transfer) · anything else = the transfer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'drain-release-'));
  const file = join(dir, 'queue.handoff.json');
  try {
    const transfer = { from: 'old', to: 'new', releasedAt: 1000, reserved: { files: ['src/1.ts', 'src/3.ts'], prs: [1, 2, 3] } };
    // no live file yet (an old retiring worker never writes one) → the transfer
    expect(liveReservations(transfer, file)).toEqual(transfer.reserved);
    writeLiveReservations(file, transfer, { files: ['src/3.ts', 'src/9.ts'], prs: [3, 9] });
    // intersection: a live row can only give back, never reserve a car the transfer did not name
    expect(liveReservations(transfer, file)).toEqual({ files: ['src/3.ts'], prs: [3] });
    // a row of another handoff (an older release) is not this one
    expect(liveReservations({ ...transfer, releasedAt: 2000 }, file)).toEqual(transfer.reserved);
    writeFileSync(file, '{not json');
    expect(liveReservations(transfer, file)).toEqual(transfer.reserved);
    // A syntactically valid but corrupt row is also unknown, never an empty reservation.
    writeFileSync(file, 'null');
    expect(liveReservations(transfer, file)).toEqual(transfer.reserved);
    for (const row of [
      { files: [null], prs: [3] },
      { files: ['src/3.ts'], prs: ['3'] },
      { files: [42], prs: [] },
    ]) {
      writeFileSync(file, JSON.stringify({ from: transfer.from, to: transfer.to, releasedAt: transfer.releasedAt, ...row }));
      expect(liveReservations(transfer, file)).toEqual(transfer.reserved);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
