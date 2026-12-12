// TRAIN-BOARD-REVIEW-GATE-FIRST (0.4.13 P0) — 12-12 13:17Z~14:34Z train.jsonl: 6 trains · 3 landed 0 · 19 cars sent back. Every PR
// needs a clearing review since the absence delegation expired; cars on admission lane 'review' boarded while their review ran
// (train.review-ask-ahead state in-flight), the bundle check went green on 3 hosts, and only the land verify read «review fail by
// terra on this head» (13:36Z #45741: check green → done landed [] sentBack [44263,45741]). #45744 landed 14:05:33Z with its review
// still running (FAIL 14:06:14Z). Replay with the shipped policy: a car without a clearing review takes 0 checks; a cleared one lands.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy, type LandTrainPolicy } from './plan.js';
import { pickTrain, type ServeDeps } from './queue.js';
import { CLEAR, FAIL, FAIL_WHY, NEED, PASS, cleared, head, pending, serveTrio } from '../../ux-sim/sim-world/land/train-board-review-gate-first.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const off: LandTrainPolicy = { ...policy, intake: { ...policy.intake, boardReviewClearedOnly: false } };
/** pickTrain fixture: #45741 · #45723 pending their review · #45670 cleared (the intake lanes the scene module builds). */
function world(reviewTicks: number) {
  let lines = [FAIL, PASS, CLEAR].map((pr) => ({ pr, note: '' }));
  let t = 0; let ticks = 0;
  const events: Record<string, unknown>[] = [];
  const done = () => ticks >= reviewTicks;
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } },
    resolve: async (prs) => ({
      cars: prs.flatMap((pr) => pr === CLEAR ? [cleared(pr)] : pr === PASS ? [done() ? cleared(pr) : pending(pr)] : pr === FAIL && !done() ? [pending(pr)] : []),
      skipped: prs.filter((pr) => pr === FAIL && done()).map((pr) => ({ pr, why: FAIL_WHY, hold: { head: head(pr) } })),
    }),
    reviewAskAhead: async () => ({ state: done() ? 'queued' : 'in-flight', line: 'fixture review ask' }),
    reviewSettled: (pr) => pr === PASS && done(),
    runTrain: async () => { throw new Error('pickTrain never runs a train'); },
    ledger: (e) => { events.push(e); },
    wait: async (ms) => { ticks++; t += ms; },
    now: () => t,
    stop: () => ticks > 60,
  };
  return { deps, events, lines: () => lines };
}

describe('TRAIN-BOARD-REVIEW-GATE-FIRST: no clearing review on this head → no boarding · no check', () => {
  test('12-12 replay through the real train graph (runLandTrain): FAIL car 0 checks · cleared car first · PASS car merges after its review', async () => {
    const w = await serveTrio(policy);
    expect(w.checks.flat().filter((pr) => pr === FAIL)).toEqual([]);           // FAIL: 0 boardings · 0 bundle checks
    expect(w.checks[0]).toEqual([CLEAR]);                                     // the cleared car does not wait for the others
    expect([...w.merged].sort()).toEqual([CLEAR, PASS]);                      // the merge port ran for the cleared and the PASS car
    expect(w.events.filter((e) => e.event === 'train.landed').map((e) => e.pr).sort()).toEqual([CLEAR, PASS]);
    expect(w.lines().map((l) => l.pr)).toEqual([FAIL]);                       // the FAIL car stays queued (a waiver / new head re-reads it)
    const parks = w.events.filter((e) => e.event === 'train.parked');
    expect(parks.map((e) => [e.pr, String(e.why).startsWith('review hold (queued): review pending before boarding: review (absence delegation')]))
      .toEqual(expect.arrayContaining([[FAIL, true], [PASS, true]]));
    // the settled review brings the PASS car back before the hold backoff (TRAIN-REVIEW-READBACK-EARLY)
    expect(w.events.find((e) => e.event === 'train.unpark' && e.pr === PASS)).toMatchObject({ why: 'review settled' });
    // the FAIL car: one park while pending, one when the FAIL arrives (a new reason) — re-reads of the same hold write nothing
    const failParks = parks.filter((e) => e.pr === FAIL).map((e) => String(e.why));
    expect(failParks).toHaveLength(2);
    expect(failParks[1]).toStartWith(`review hold (queued): ${FAIL_WHY}`);
  });

  test('policy off through the real train graph = the 12-12 waste: the FAIL car takes a bundle check and the land verify sends it back', async () => {
    const w = await serveTrio(off);
    expect(w.checks.some((c) => c.includes(FAIL))).toBe(true);
    expect(w.merged).not.toContain(FAIL);
  });

  test('pickTrain: the pending car is held with the admission why · the cleared car boards · the review is still asked ahead', async () => {
    const w = world(99);
    const holds: { pr: number; why: string; head: string }[] = [];
    const train = await pickTrain(w.deps, policy, new Set(), new Set(), (h) => holds.push(h));
    expect(train.map((c) => c.pr)).toEqual([45670]);
    expect(holds).toEqual([45741, 45723].map((pr) => ({ pr, head: head(pr), why: `review pending before boarding: ${NEED}` })));
    expect(w.events.filter((e) => e.event === 'train.review-ask-ahead').map((e) => e.pr)).toEqual([45741, 45723]);
    expect(w.lines().map((l) => l.pr)).toEqual([45741, 45723]);               // held cars never leave the queue file
  });

  test('pickTrain without a hold port defers the pending car (review-wait) and keeps its line', async () => {
    const w = world(99);
    const train = await pickTrain(w.deps, policy, new Set(), new Set());
    expect(train.map((c) => c.pr)).toEqual([45670]);
    const skip = w.events.find((e) => e.event === 'train.intake-skip') as { skipped: { pr: number; reason?: string }[] };
    expect(skip.skipped.filter((s) => s.reason === 'review-wait').map((s) => s.pr)).toEqual([45741, 45723]);
    expect(w.lines().map((l) => l.pr)).toEqual([45741, 45723]);
  });

  test('policy off (board_review_cleared_only: false) = the old race: the pending cars board', async () => {
    const w = world(99);
    const train = await pickTrain(w.deps, off, new Set(), new Set(), () => { throw new Error('no hold expected'); });
    expect(train.map((c) => c.pr).sort()).toEqual([45670, 45723, 45741]);
  });

  test('the shipped policy turns the gate on', () => {
    expect(policy.intake.boardReviewClearedOnly).toBe(true);
    expect(parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8')
      .replace('board_review_cleared_only: true', 'board_review_cleared_only: false')).intake.boardReviewClearedOnly).toBeUndefined();
  });
});
