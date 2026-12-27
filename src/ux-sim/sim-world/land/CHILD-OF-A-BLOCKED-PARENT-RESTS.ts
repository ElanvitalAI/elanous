// CHILD-OF-A-BLOCKED-PARENT-RESTS — a PR stacked on a blocked one is not read again at every look.
//
// S: a line whose read once failed is read alone, in a process of its own (5 s of CPU on 12-26). C: two such PRs were stacked on blocked parents; that answer is
// complete, so nothing made them rest, and they were read 108 times in an hour. A: they rest as long as after a failed read. The shipped queue worker is run.
import { readFileSync } from 'node:fs';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY = new URL('../../../../graphs/policies/land-train.yaml', import.meta.url);
const CHILD = 11, OTHER = 12; // not-policy: PR numbers of the fixture
const MINUTE = 60_000; // not-policy: the fixture's step between two looks

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-OF-A-BLOCKED-PARENT-RESTS', title: 'A PR stacked on a blocked one rests between its reads and lands once its parent is free',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(POLICY, 'utf8'));
    policy.intake.workers = 1;
    const rest = policy.intake.holdBackoffSec * 1000, free = 3 * rest;
    let lines: QueueLine[] = [CHILD, OTHER].map(pr => ({ pr, note: 'unparked: expired; read unknown (was: merge conflict with main)' })), time = 1, looks = 0;
    const read: number[] = [], landed: { pr: number; at: number }[] = [];
    await serveQueue({
      now: () => time, ledger: () => {}, workers: () => 1, onStall: () => {},
      queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); },
        settle: (prs, back, allowed) => { if (!allowed()) return false; lines = [...lines.filter(l => !prs.includes(l.pr)), ...back]; return true; } },
      resolve: async prs => {
        if (prs.includes(CHILD)) read.push(time);
        const blocked = (pr: number) => pr === CHILD && time < free;
        return { cars: prs.filter(pr => !blocked(pr)).map((pr): Car => ({ pr, head: String(pr).padStart(40, 'a'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true })),
          skipped: prs.filter(blocked).map(pr => ({ pr, why: 'stacked on blocked base PR9', wait: 'stacked-base' })) };
      },
      runTrain: async cars => {
        const result = emptyTrainResult(); result.status = 'done';
        for (const c of cars) { landed.push({ pr: c.pr, at: time }); result.landed.push({ pr: c.pr, head: c.head, train: 1 }); }
        return result;
      },
      wait: async () => { looks++; time += MINUTE; await new Promise<void>(r => setTimeout(r, 1)); }, // wait-reason: lets the worker of the queue take its turn
      stop: () => landed.length === 2 || looks > 600,
    }, policy);
    ctx.recorder.event('stacked.rest', { reads: read.length, landed });
    const at = (pr: number) => landed.find(l => l.pr === pr)?.at;
    if (at(CHILD) === undefined || at(OTHER) === undefined) return simWorldFailure(JSON.stringify({ landed, looks }), 'both land in the end');
    if (at(OTHER)! >= rest) return simWorldFailure(String(at(OTHER)), 'the one beside it does not wait');
    if (read.some((t, i) => i > 0 && t - read[i - 1]! < rest)) return simWorldFailure(JSON.stringify(read), 'the child rests between two reads');
    if (at(CHILD)! - free > rest + 2 * MINUTE) return simWorldFailure(String(at(CHILD)), 'the child lands within one rest after its parent is free');
    return { ok: true };
  },
}];
