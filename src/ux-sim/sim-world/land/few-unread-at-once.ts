// FEW-UNREAD-AT-ONCE — 12-25 06:40 to 07:50: of 24 places in a look, 20 held PRs whose read had failed. Each was read in a process of its own, all at the same
// time, so every read passed its limit and was asked again a minute later. Two green PRs stood behind them and one train left in 50 minutes.
import { readFileSync } from 'node:fs';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY = new URL('../../../../graphs/policies/land-train.yaml', import.meta.url);
const car = (pr: number): Car => ({ pr, head: String(pr).padStart(40, 'a'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true });

/** The shipped queue worker over a line of PRs; a single read of one of `slow` lasts longer than the time a look gives it. */
async function drive(slow: ReadonlySet<number>, start: QueueLine[], opts: { until: (landed: readonly number[], reads: ReadonlyMap<number, number>) => boolean; hold?: ReadonlySet<number>; answersAfter?: number; rejectSlow?: boolean; /** how many ride together */ cars?: number; /** the head of a PR now, by how often it was read */ headAt?: (pr: number, reads: number) => string }) {
  const policy = parseLandTrainPolicy(readFileSync(POLICY, 'utf8'));
  policy.intake.workers = 1; policy.intake.stallSec = 0.04; policy.train.maxCars = opts.cars ?? 2; // a read has 20 ms here
  let lines = start.slice(), time = 1, running = 0, most = 0, looks = 0;
  const landed: number[] = [], reads = new Map<number, number>(), at = new Map<number, number[]>(), held = new Set(opts.hold ?? []), events: Record<string, unknown>[] = [];
  await serveQueue({
    now: () => time, ledger: e => { events.push(e); }, workers: () => 1, onStall: () => {},
    queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); },
      settle: (prs, back, allowed) => { if (!allowed()) return false; lines = [...lines.filter(l => !prs.includes(l.pr)), ...back]; return true; } },
    ...(opts.headAt ? { headsNow: (prs: readonly number[]) => new Map(prs.map(pr => [pr, opts.headAt!(pr, reads.get(pr) ?? 0)])) } : {}),
    resolve: async prs => {
      const one = prs.length === 1 && slow.has(prs[0]!) && !held.has(prs[0]!) ? prs[0]! : 0;
      if (!one) return { cars: prs.map(car), skipped: [] };
      reads.set(one, (reads.get(one) ?? 0) + 1); at.set(one, [...(at.get(one) ?? []), time]);
      running++; most = Math.max(most, running);
      const fast = opts.answersAfter !== undefined && reads.get(one)! > opts.answersAfter;
      await new Promise<void>(r => setTimeout(r, fast ? 1 : 45));
      running--;
      if (opts.rejectSlow && !fast) throw new Error("unreadable PR");
      return { cars: [car(one)], skipped: [] };
    },
    runTrain: async cars => {
      const result = emptyTrainResult(); result.status = 'done';
      for (const c of cars) {
        if (held.delete(c.pr)) result.sentBack.push({ pr: c.pr, why: 'merge conflict with main', park: { head: c.head, backoff: true } });
        else { landed.push(c.pr); result.landed.push({ pr: c.pr, head: c.head, train: 1 }); }
      }
      return result;
    },
    wait: async () => { looks++; time += 60_000; await new Promise<void>(r => setTimeout(r, 1)); },
    stop: () => opts.until(landed, reads) || looks > 600,
  }, policy);
  return { landed, reads, at, most, looks, events };
}

const id = 'FEW-UNREAD-AT-ONCE';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'PRs that nobody can read take four places of a look at most, and the green ones behind them ride',
  async run(ctx) {
    const unread = Array.from({ length: 40 }, (_, i) => 1001 + i), unreadLine = (pr: number): QueueLine => ({ pr, note: 'unparked: expired; read unknown (was: merge conflict with main)' });
    // 1 · forty unread ones stand before two green ones
    const front = await drive(new Set(unread), [...unread.map(unreadLine), { pr: 1, note: '' }, { pr: 2, note: '' }], { until: l => l.includes(1) && l.includes(2) });
    ctx.recorder.event('unread.front', { landed: front.landed, most: front.most, looks: front.looks });
    if (!(front.landed.includes(1) && front.landed.includes(2)) || front.looks > 6) return simWorldFailure(JSON.stringify({ landed: front.landed, looks: front.looks }), 'both green PRs land within the first looks');
    if (front.most > 4) return simWorldFailure(String(front.most), 'four single reads at the same time at most');
    // 2 · one that failed rests, and each of the forty has its turn
    const turns = await drive(new Set(unread), unread.map(unreadLine), { rejectSlow: true, until: (_, r) => r.size === 40 });
    const gaps = [...turns.at.values()].flatMap(t => t.slice(1).map((x, i) => x - t[i]!));
    ctx.recorder.event('unread.turns', { read: turns.reads.size, most: turns.most, shortestRestMs: gaps.length ? Math.min(...gaps) : null });
    if (turns.reads.size !== 40 || turns.most > 4) return simWorldFailure(JSON.stringify({ read: turns.reads.size, most: turns.most }), 'all forty were read, four at a time');
    if (gaps.some(ms => ms < 600_000)) return simWorldFailure(String(Math.min(...gaps)), 'a read that failed rests ten minutes');
    // 3 · twelve set aside at the same moment wake together: four at a time, and nobody is forgotten
    const aside = Array.from({ length: 12 }, (_, i) => 2001 + i);
    const woke = await drive(new Set(aside), aside.map(pr => ({ pr, note: '' })), { hold: new Set(aside), answersAfter: 0, until: l => aside.every(pr => l.includes(pr)) });
    ctx.recorder.event('unread.woke', { landed: woke.landed.length, most: woke.most });
    if (woke.landed.length !== 12 || woke.most > 4) return simWorldFailure(JSON.stringify({ landed: woke.landed.length, most: woke.most }), 'all twelve land, four read at a time');
    // 4 · the reads of these six last longer than their look. Each is read once: the answer that comes late is there for the next look
    const late = Array.from({ length: 6 }, (_, i) => 3001 + i), again = { cars: 6, until: (l: readonly number[]) => late.every(pr => l.includes(pr)) };
    const once = await drive(new Set(late), late.map(unreadLine), again);
    ctx.recorder.event('unread.late', { landed: once.landed.length, reads: [...once.reads.values()].reduce((a, b) => a + b, 0) });
    if (once.landed.length !== 6 || [...once.reads.values()].some(n => n !== 1)) return simWorldFailure(JSON.stringify({ landed: once.landed.length, reads: [...once.reads] }), 'all six land, each read once');
    // 5 · a head that moved after it was asked gets a read of its own; the old answer is not used for it
    const moved = await drive(new Set(late), late.map(unreadLine), { ...again, headAt: (pr, reads) => `${pr === 3001 && reads ? 'b' : 'a'}${pr}` });
    ctx.recorder.event('unread.moved', { landed: moved.landed.length, readsOfMoved: moved.reads.get(3001) ?? 0 });
    if (moved.landed.length !== 6 || (moved.reads.get(3001) ?? 0) < 2 || late.slice(1).some(pr => moved.reads.get(pr) !== 1)) return simWorldFailure(JSON.stringify({ landed: moved.landed.length, reads: [...moved.reads] }), 'the one with a new head is read again, the others once');
    return { ok: true };
  },
}];
