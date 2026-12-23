// UPGRADE-STOPS-BOARDING — 12-23 15:12 KST: the worker of the new install was ready in 4 s. The old one was reading its intake and picking,
// boarded eight PRs four minutes later and kept the queue six minutes more: 10 min 17 s on the old version.
// Real: serveQueue, pickTrain and the shipped policy. Given: the queue, and when the new worker is ready.
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Moment = 'intake' | 'pick' | 'never' | 'unreadable';
async function serve(ready: Moment): Promise<{ boarded: number[]; left: number[]; picks: number; restarted: number; errors: number }> {
  let lines = [1, 2, 3].map(pr => ({ pr, note: 'sim' })), intakes = 0, picks = 0, restarted = 0, errors = 0, now = false, ticks = 0;
  const boarded: number[] = [];
  await serveQueue({
    queue: { read: () => lines.slice(), take: (prs: readonly number[]) => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: (back: readonly QueueLine[]) => { lines = [...back.map(l => ({ pr: l.pr, note: l.note ?? '' })), ...lines]; } },
    // the intake is read twice before the first pick: at the top of the round and right before the pick
    greenIntake: async () => { if (++intakes === 2 && ready === 'intake') now = true; },
    resolve: async (prs: readonly number[]) => { picks++; if (ready === 'pick') now = true;
      return { cars: prs.map(pr => ({ pr, head: `h${pr}`, files: [`src/f${pr}.ts`], receipt: 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true }) as unknown as Car), skipped: [] }; },
    runTrain: async (train: readonly Car[]) => { boarded.push(...train.map(c => c.pr)); return { status: 'done', landed: train.map(c => ({ pr: c.pr, head: c.head, train: 0, mergeSha: 'm' })), culprits: [], refused: [], sentBack: [], rounds: 1, checks: [] }; },
    upgrade: { pending: () => { if (ready === 'unreadable') throw Error('install link unreadable'); return now ? { from: 'old', to: 'new' } : null; }, restart: () => { restarted++; } },
    ledger: (e: Record<string, unknown>) => { if (e.event === 'train.upgrade-error') errors++; }, wait: async () => { ticks++; }, stop: () => !lines.length || ticks > 50,
  } as unknown as ServeDeps, parseLandTrainPolicy(loadLandTrainPolicyFile()));
  return { boarded: boarded.sort(), left: lines.map(l => l.pr).sort(), picks, restarted, errors };
}
const WANT: Record<Moment, { title: string; ok(r: Awaited<ReturnType<typeof serve>>): boolean }> = {
  intake: { title: 'ready while the intake is read: nothing is picked and the queue goes to the new version whole', ok: r => !r.boarded.length && r.left.length === 3 && r.picks === 0 && r.restarted === 1 },
  pick: { title: 'ready while the PRs are read: none boards and the queue goes to the new version whole', ok: r => !r.boarded.length && r.left.length === 3 && r.restarted === 1 },
  never: { title: 'no new version: every PR boards', ok: r => r.boarded.length === 3 && !r.left.length && r.restarted === 0 },
  unreadable: { title: 'the installed version cannot be read: the train goes on and says so', ok: r => r.boarded.length === 3 && r.restarted === 0 && r.errors > 0 },
};
export const CASES = Object.keys(WANT) as Moment[];
export async function redOf(name: Moment): Promise<string | null> { const r = await serve(name); return WANT[name].ok(r) ? null : JSON.stringify(r); }
export const simWorldScenarios: readonly SimWorldScenario[] = CASES.map(name => ({ id: `UPGRADE-STOPS-BOARDING-${name.toUpperCase()}`, title: WANT[name].title, async run(ctx) {
  const red = await redOf(name); ctx.recorder.event('upgrade-stops-boarding', { ok: !red }); return red ? simWorldFailure('the queue did not go over whole', red) : { ok: true }; } }));
