// UPGRADE-STOPS-BOARDING — 12-23 15:12 KST: the worker of the new install was ready in 4 s. The old one was reading its intake and picking,
// boarded eight PRs four minutes later and kept the queue six minutes more: 10 min 17 s on the old version.
// Real: serveQueue, pickTrain and the shipped policy. Given: the queue, and when the new worker is ready.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { individualLane } from '../../../land-graph/train/individual.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Moment = 'intake' | 'pick' | 'hung' | 'landing' | 'slow' | 'verify' | 'landed' | 'never' | 'unreadable';
async function serve(ready: Moment): Promise<{ boarded: number[]; left: number[]; picks: number; restarted: number; errors: number; oneByOne: number; timed: number }> {
  let lines = [1, 2, 3].map(pr => ({ pr, note: 'sim' })), intakes = 0, picks = 0, restarted = 0, errors = 0, oneByOne = 0, now = false, ticks = 0;
  const boarded: number[] = [], steps: Record<string, number>[] = [];
  // the cars of one departure land one after the other (12-24 14:00: eight of them, and the new worker waited 8 min 16 s)
  const alone = ['landing', 'slow', 'verify', 'landed'].includes(ready), root = mkdtempSync(join(tmpdir(), 'upgrade-')), start = Date.UTC(2026, 11, 24);
  const receipt = (pr: number) => { const head = `${pr}`.padStart(40, 'a'), dir = join(root, 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-sim`); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' })); return dir; };
  const lane = individualLane({ ledger: () => {}, now: () => start + 3_600_000, history: () => [{ at: new Date(start).toISOString(), event: 'train.landed' }], main: async () => 'm',
    build: async (_base, own) => ({ merged: [...own], conflicts: [], commit: `m+${own[0]!.pr}` }), fast: { cut: () => false, async post() {}, check: async (_c, _m, own) => { if (ready === 'slow' && own[0]!.pr === 3) await new Promise(() => {}); return { verdict: 'green', detail: '' }; } },
    verifyReceipt: async c => { if (ready === 'verify' && oneByOne === 1) now = true; return { reviewRequired: false, receipt: c.receipt, head: c.head }; }, async land(c) { oneByOne++; boarded.push(c.pr); if (ready === 'landing' || ready === 'slow') now = true; return { landed: true, detail: 'merged' }; } }, root);
  let wakeUp!: () => void; const wake = new Promise<void>(done => { wakeUp = done; });
  await serveQueue({
    queue: { read: () => lines.slice(), take: (prs: readonly number[]) => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: (back: readonly QueueLine[]) => { lines = [...back.map(l => ({ pr: l.pr, note: l.note ?? '' })), ...lines]; } },
    // the intake is read twice before the first pick: at the top of the round and right before the pick
    greenIntake: async () => { if (++intakes === 2 && ready === 'intake') now = true; },
    resolve: async (prs: readonly number[]) => { picks++; if (ready === 'pick') now = true;
      if (ready === 'hung') { now = true; wakeUp(); await new Promise<void>(() => {}); }   // 12-24 12:15: this read held the queue for 143 s
      return { cars: prs.map(pr => ({ pr, head: `${pr}`.padStart(40, 'a'), files: [`src/f${pr}.ts`], receipt: alone ? receipt(pr) : 'GREEN', changedLines: 1, priorRefusals: 0, reviewCleared: true }) as unknown as Car), skipped: [] }; },
    runTrain: async (train: readonly Car[]) => { boarded.push(...train.map(c => c.pr)); return { status: 'done', landed: train.map(c => ({ pr: c.pr, head: c.head, train: 0, mergeSha: 'm' })), culprits: [], refused: [], sentBack: [], rounds: 1, checks: [] }; },
    ...(alone ? { individual: lane } : {}),
    upgrade: { pending: () => { if (ready === 'unreadable') throw Error('install link unreadable'); return now ? { from: 'old', to: 'new' } : null; }, restart: () => { restarted++; } },
    ledger: (e: Record<string, unknown>) => { if (e.event === 'train.upgrade-error') errors++; if (e.event === 'train.pick-time') steps.push(e.ms as Record<string, number>); },
    ...(ready === 'hung' ? { handoff: { reserve: () => ({ files: [], prs: [] }), release: async () => true, intake: () => {}, composed: () => {}, wake } } : {}), wait: async () => { ticks++; }, stop: () => !lines.length || ticks > 50,
  } as unknown as ServeDeps, parseLandTrainPolicy(loadLandTrainPolicyFile()));
  rmSync(root, { recursive: true, force: true });
  return { boarded: boarded.sort(), left: lines.map(l => l.pr).sort(), picks, restarted, errors, oneByOne, timed: steps.length };
}
const WANT: Record<Moment, { title: string; ok(r: Awaited<ReturnType<typeof serve>>): boolean }> = {
  intake: { title: 'ready while the intake is read: nothing is picked and the queue goes to the new version whole', ok: r => !r.boarded.length && r.left.length === 3 && r.picks === 0 && r.restarted === 1 },
  pick: { title: 'ready while the PRs are read: none boards and the queue goes to the new version whole', ok: r => !r.boarded.length && r.left.length === 3 && r.restarted === 1 },
  hung: { title: 'ready while a read of the PRs hangs: the read is left and the queue goes to the new version whole', ok: r => !r.boarded.length && r.left.length === 3 && r.picks === 1 && r.restarted === 1 },
  landing: { title: 'ready while the cars of a departure land: the one under way lands and the others go to the new version', ok: r => r.oneByOne === 1 && r.boarded.length === 1 && r.left.length === 2 && r.restarted === 1 },
  slow: { title: 'ready while the check of the last car hangs: that check does not hold the new version', ok: r => r.oneByOne === 1 && r.left.length === 2 && r.restarted === 1 },
  verify: { title: 'ready while the second car is looked at once more: it does not land', ok: r => r.oneByOne === 1 && r.left.length === 2 && r.restarted === 1 },
  landed: { title: 'no new version while they land: all of them land', ok: r => r.oneByOne === 3 && r.boarded.length === 3 && !r.left.length && r.restarted === 0 },
  never: { title: 'no new version: every PR boards, and each train says where its time went', ok: r => r.timed > 0 && r.boarded.length === 3 && !r.left.length && r.restarted === 0 },
  unreadable: { title: 'the installed version cannot be read: the train goes on and says so', ok: r => r.boarded.length === 3 && r.restarted === 0 && r.errors > 0 },
};
export const CASES = Object.keys(WANT) as Moment[];
export async function redOf(name: Moment): Promise<string | null> { const r = await serve(name); return WANT[name].ok(r) ? null : JSON.stringify(r); }
export const simWorldScenarios: readonly SimWorldScenario[] = CASES.map(name => ({ id: `UPGRADE-STOPS-BOARDING-${name.toUpperCase()}`, title: WANT[name].title, async run(ctx) {
  const red = await redOf(name); ctx.recorder.event('upgrade-stops-boarding', { ok: !red }); return red ? simWorldFailure('the queue did not go over whole', red) : { ok: true }; } }));
