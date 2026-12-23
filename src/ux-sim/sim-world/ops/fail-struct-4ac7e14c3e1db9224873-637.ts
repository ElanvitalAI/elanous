// FAIL-STRUCT-4AC7E14C3E1DB9224873-637 — "unclassified refusal train.intake-skip" x3 (46×/38PR · ref #49343).
// TRAIN-BOARD-REVIEW-GATE-FIRST parks a car whose clearing review is pending; when the hold port was wired the car's
// intake exclusion row carried NO kind/reason, so the refusal readers (codeOf · foldRefusals) folded it to the
// event-name fallback code `train.intake-skip`, classify() had no row for it, and the supervision promoted the pile
// as «unclassified refusal» (blocker «review pending before boarding: release-cut» · 12-22). The repair names both
// emission shapes like every other exclusion path (12-18 TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY: one omission reason per
// cause). The live pickTrain assertions below are the repair: revert the naming and the scene goes red.
import { readFileSync } from 'node:fs';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { pickTrain, type ServeDeps } from '../../../land-graph/train/queue.js';
import { classify, refusalWindow } from '../../../land-graph/train/refusals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Row = Record<string, unknown>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAIL-STRUCT-4AC7E14C3E1DB9224873-637',
  title: 'A review-pending car leaves a named review-wait intake row with and without the hold port',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const t = parseTrainSituations(readFileSync(new URL('../../../../graphs/land/train-situations.yaml', import.meta.url), 'utf8')).refusals;
    if (!t) return simWorldFailure('train-situations.yaml missing refusals table', 'missing refusals table');
    const bad: string[] = [];
    const at = new Date().toISOString();
    const ms = Date.parse(at);
    const intakeRows: Row[] = [];
    const base = 63700;
    const [pendingA, pendingB, clearedC] = [base + 1, base + 2, base + 3];
    const head = (pr: number) => String(pr % 10).repeat(40);
    const why = 'review pending before boarding: release-cut';
    const pending = (pr: number): Car => ({ pr, head: head(pr), files: [`src/rw/${pr}.ts`], changedLines: 1, priorRefusals: 0,
      receipt: 'GREEN', reviewRequired: true, reviewCleared: false,
      boarding: { fingerprint: `f${pr}`, lane: 'review', receipt: 'GREEN', ownDiff: { mergeBase: 'main', changedLines: 1 }, reviewCleared: false, reviewWhy: 'release-cut' } });
    const cleared = (pr: number): Car => ({ pr, head: head(pr), files: [`src/rw/${pr}.ts`], changedLines: 1, priorRefusals: 0,
      receipt: 'GREEN', reviewRequired: false, reviewCleared: true,
      boarding: { fingerprint: `f${pr}`, lane: 'board', receipt: 'GREEN', ownDiff: { mergeBase: 'main', changedLines: 1 }, reviewCleared: true } });

    const world = () => {
      let lines = [pendingA, pendingB, clearedC].map((pr) => ({ pr, note: '' }));
      const rows: Row[] = [];
      const deps: ServeDeps = {
        queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } },
        resolve: async () => ({ cars: [pending(pendingA), pending(pendingB), cleared(clearedC)], skipped: [] }),
        runTrain: async () => { throw new Error('pickTrain never runs a train'); },
        ledger: (e) => { rows.push(e); intakeRows.push({ at, ...e }); },
        wait: async () => {},
      };
      return { deps, rows, lines: () => lines.map((l) => l.pr) };
    };
    const skips = (rows: Row[]) => (rows.find((e) => e.event === 'train.intake-skip')?.skipped ?? []) as Row[];

    { // with the hold port (serveQueue's park path): the exclusion row is named AND keeps its hold head
      const w = world();
      const holds: { pr: number; why: string; head: string }[] = [];
      const train = await pickTrain(w.deps, policy, new Set(), new Set(), (h) => holds.push(h));
      if (train.map((c) => c.pr).join() !== String(clearedC)) bad.push(`hold port: the cleared car must board alone, took [${train.map((c) => c.pr)}]`);
      if (JSON.stringify(holds) !== JSON.stringify([pendingA, pendingB].map((pr) => ({ pr, why, head: head(pr) })))) bad.push(`hold port: holds ${JSON.stringify(holds)}`);
      const got = skips(w.rows);
      const want = [pendingA, pendingB].map((pr) => ({ pr, kind: 'defer', reason: 'review-wait', why, hold: { head: head(pr) } }));
      if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`hold port: unnamed or wrong intake row — got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
      if (w.lines().join() !== `${pendingA},${pendingB}`) bad.push(`hold port: pending cars left the queue file [${w.lines()}]`);
      ctx.recorder.event('intake.review-wait.hold-port', { skipped: got });
    }
    { // without the hold port (the defer path): the row stays the named review-wait deferral
      const w = world();
      const train = await pickTrain(w.deps, policy, new Set(), new Set());
      if (train.map((c) => c.pr).join() !== String(clearedC)) bad.push(`defer port: the cleared car must board alone, took [${train.map((c) => c.pr)}]`);
      const got = skips(w.rows);
      const want = [pendingA, pendingB].map((pr) => ({ pr, kind: 'defer', reason: 'review-wait', why }));
      if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`defer port: unnamed or wrong intake row — got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
      ctx.recorder.event('intake.review-wait.defer-port', { skipped: got });
    }
    { // the refusal readers see the named code via the real intake reader and repo policy, never the event-name fallback
      const named = refusalWindow(intakeRows, ms - 1, ms + 1, t);
      if (JSON.stringify(named.top.map((c) => [c.code, c.count, c.prs])) !== JSON.stringify([['review-wait', 4, 2]]))
        bad.push(`classifier: named rows must fold to review-wait only — ${JSON.stringify(named.top)}`);
      // the historical kindless shape is what made the pile unclassified (pin the mechanism, not just the fix):
      const legacy = refusalWindow([{ at, event: 'train.intake-skip', skipped: [{ pr: 49343 }] }], ms - 1, ms + 1, t);
      if (legacy.top[0]?.code !== 'train.intake-skip' || classify('train.intake-skip', t, {}) !== null)
        bad.push(`classifier: the kindless shape must fold to the unclassified fallback — ${JSON.stringify(legacy.top)}`);
      if (classify('review-wait', t, {}) !== 'review') bad.push('classifier: review-wait must route to its review category');
      ctx.recorder.event('intake.review-wait.classifier', { named: named.top, legacy: legacy.top });
    }
    return bad.length ? simWorldFailure('a review-pending car left an unnamed intake exclusion row', bad.join('\n')) : { ok: true };
  },
}];
