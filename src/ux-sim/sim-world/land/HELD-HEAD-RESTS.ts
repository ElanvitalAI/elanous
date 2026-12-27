// HELD-HEAD-RESTS — 12-25 16:50 to 18:50 KST: 28 heads that a failed review, a missing scene or a clash holds were read 108 times, each in a process of its
// own that takes 17 to 30 s on the busy HQ. Nothing had changed, 38 reads passed their time, and each pick stood still for a minute.
// Real: serveQueue with the shipped policy, and the reader of the org file. Given: the queue, the clock, what a read of each PR answers.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { loadOrgMap } from '../../../org/org-map.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY = new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), MIN = 60_000;
const head = (pr: number, n = 0): string => `${n}`.padEnd(8, 'a') + String(pr).padStart(32, '0');

/** The shipped queue worker for `minutes` over PRs that are held for `why`; `read` = the minutes at which each was read. */
async function drive(whys: Record<number, string>, minutes: number, o: { headAt?: (pr: number, min: number) => string; ruled?: (pr: number, min: number) => boolean } = {}) {
  const policy = parseLandTrainPolicy(readFileSync(POLICY, 'utf8')); policy.intake.workers = 1; policy.intake.stallSec = 0.04;
  let lines: QueueLine[] = Object.keys(whys).map(pr => ({ pr: Number(pr), note: '' })), time = 1, looks = 0;
  const min = () => Math.floor(time / MIN), at = o.headAt ?? ((pr: number) => head(pr)), read: Record<number, number[]> = {}, landed: number[] = [];
  await serveQueue({
    now: () => time, workers: () => 1, onStall: () => {}, ledger: () => {},
    queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); },
      settle: (prs, back, allowed) => { if (!allowed()) return false; lines = [...lines.filter(l => !prs.includes(l.pr)), ...back]; return true; } },
    headsNow: prs => new Map(prs.map(pr => [pr, at(pr, min())])), readNow: car => o.ruled?.(car.pr, min()) ?? false,
    resolve: async prs => {
      for (const pr of prs) (read[pr] ??= []).push(min());
      const now = prs.map(pr => ({ pr, head: at(pr, min()) })), free = now.filter(x => x.head !== head(x.pr));
      return { cars: free.map(({ pr, head: h }): Car => ({ pr, head: h, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true })),
        skipped: now.filter(x => !free.includes(x)).map(x => ({ pr: x.pr, why: whys[x.pr]!, hold: { head: x.head } })) };
    },
    runTrain: async cars => { const r = emptyTrainResult(); r.status = 'done'; for (const c of cars) { landed.push(c.pr); r.landed.push({ pr: c.pr, head: c.head, train: 1 }); } return r; },
    wait: async () => { looks++; time += MIN; await new Promise<void>(r => setTimeout(r, 1)); }, stop: () => looks >= minutes,
  }, policy);
  return { read, landed };
}

const FAIL = 'review fail by the reviewer on this head — blocks until a new PR-own diff clears', MISS = 'goal-floor-miss: scene:land/X', CLASH = 'merge conflict with main: src/a.ts', OTHER = 'review pending on this head';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HELD-HEAD-RESTS', title: 'A held head that nothing changed is read each half hour, and at once when its head or its ruling changes',
  async run(ctx) {
    const said = (name: string, got: unknown, want: string) => simWorldFailure(`${name}: ${JSON.stringify(got)}`, want);
    // two hours, nothing changes: every half hour, and what may change by itself every ten minutes as before
    const quiet = await drive({ 1: FAIL, 2: MISS, 3: CLASH, 4: OTHER }, 119), n = [1, 2, 3, 4].map(pr => quiet.read[pr]!.length);
    ctx.recorder.event('held.quiet', { reads: n });
    if (n.slice(0, 3).some(x => x < 3 || x > 5) || n[3]! < 9) return said('reads in two hours', n, 'three to five for each held head, nine or more for the one whose review is pending');
    // its head changes at minute 14: read then, and it lands
    const moved = await drive({ 1: FAIL }, 20, { headAt: (pr, m) => head(pr, m >= 14 ? 1 : 0) });
    if (!moved.landed.includes(1) || !moved.read[1]!.some(m => m >= 14 && m <= 15)) return said('new head', moved, 'read within a minute and landed');
    // DIRECTOR rules on the head at minute 13: read then, once
    const ruled = await drive({ 1: FAIL }, 25, { ruled: (_, m) => m >= 13 });
    if (ruled.read[1]!.filter(m => m >= 13 && m <= 14).length !== 1 || ruled.read[1]!.length > 3) return said('ruling', ruled.read, 'one read at once, then it rests again');
    // the org file: a hundred questions cost little more than one, and a changed file is seen
    const at = join(ctx.universeRoot, 'org'), path = join(at, 'federation.yaml'); mkdirSync(at, { recursive: true });
    const text = (seat: string) => `org:\n  duties:\n    landing: ${seat}\nother:\n${Array.from({ length: 6000 }, (_, i) => `  - { name: row-${i}, text: "a line" }`).join('\n')}\n`;
    writeFileSync(path, text('OP')); const t0 = performance.now(), first = loadOrgMap({ path }).org.duties['landing'], once = performance.now() - t0;
    const t1 = performance.now(); for (let i = 0; i < 100; i++) loadOrgMap({ path }); const hundred = performance.now() - t1;
    writeFileSync(path, text('GUARDIAN')); const second = loadOrgMap({ path }).org.duties['landing'];
    ctx.recorder.event('org.read', { once, hundred });
    if (hundred > once * 10 || first !== 'OP' || second !== 'GUARDIAN') return said('org file', { once, hundred, first, second }, 'parsed once for each state of the file');
    return { ok: true };
  },
}];
