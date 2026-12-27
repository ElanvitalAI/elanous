// TRAIN-WAITS-READ-FRESH: real train and watch, fake queue, clock and external doors.
import { mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveQueue, trainAsidesPath, type TrainAsides } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-WAITS-READ-FRESH', title: 'Train waits are measured only while reported',
  async run(ctx) {
    const root = ctx.universeRoot, start = Date.UTC(2026, 11, 23), minute = 60000;
    let clock = start, ticks = 0;
    const writes: TrainAsides[] = [];
    const read = parseLandTrainPolicy(readFileSync(join(policiesDir(), 'land-train.yaml'), 'utf8'));
    // Longer than the scene: the wait stays one wait, whatever the train waits today before it asks again.
    const policy = { ...read, intake: { ...read.intake, holdBackoffSec: 200 * 60 } };
    let lines = [{ pr: 7, note: '' }];
    const car = { pr: 7, head: 'a'.repeat(40), files: ['src/example.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' as const, reviewCleared: true };
    await serveQueue({
      queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines = [...back, ...lines]; } },
      resolve: async prs => ({ cars: prs.includes(7) ? [car] : [], skipped: [] }),
      runTrain: async () => ({ ...emptyTrainResult(), status: 'done', sentBack: [{ pr: 7, why: 'check', park: { head: car.head, jobKey: 'check-7' } }] }),
      cheapPending: () => true,
      ledger: () => {}, now: () => clock, stop: () => ticks >= 145,
      wait: async () => { clock += minute; ticks++; },
      asides: row => { writes.push(row); writeJsonAtomic(trainAsidesPath(root), row); },
    }, policy);
    const io = { snapshot: { at: clock, count: 1 }, decisions: [], hosts: () => [],
      git: (args: readonly string[]) => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? 'a'.repeat(40) : '25' }),
      door: () => ({ rc: 0, out: '' }) };
    const errors: string[] = [];
    const waitingWrites = writes.filter(w => w.waiting.length === 1 && w.waiting[0]?.pr === 7);
    if (waitingWrites.length < 2 || waitingWrites[0]?.at === waitingWrites.at(-1)?.at || waitingWrites[0]?.waiting[0]?.since !== waitingWrites.at(-1)?.waiting[0]?.since) errors.push('unchanged list must be written again');
    const running = catchTick(root, clock, io).result;
    if (running.missing.includes('train asides')) errors.push('running train list must be measured');
    const fresh = running;
    if (!fresh.active.includes('Train wakes nobody:land')) errors.push('fresh waiting PR must be heard');
    // Replace the still-fresh report with a directory: readFileSync fails even as root.
    const report = readFileSync(trainAsidesPath(root));
    unlinkSync(trainAsidesPath(root));
    mkdirSync(trainAsidesPath(root));
    const unread = catchTick(root, clock + minute, io).result;
    if (!unread.missing.includes('train asides') || unread.active.includes('Train wakes nobody:land')) errors.push('unreadable list must be unmeasured');
    const after = readJson<any>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    if (after.episodes['Train wakes nobody:land'].status === 'closed') errors.push('unreadable list must not be healed');
    if (!(unread.missing.includes('train asides') && !unread.active.includes('Train wakes nobody:land') && after.episodes['Train wakes nobody:land'].status !== 'closed')) errors.push('W1');
    rmdirSync(trainAsidesPath(root));
    writeFileSync(trainAsidesPath(root), report);
    const stopped = catchTick(root, clock + 60 * minute, io).result;
    if (!stopped.missing.includes('train asides') || stopped.active.includes('Train wakes nobody:land')) errors.push('stopped train must be unmeasured, not waiting');
    const state = readJson<any>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    if (state.episodes['Train wakes nobody:land'].status === 'closed') errors.push('stopped train must not be healed');
    if (!(waitingWrites.length >= 2 && waitingWrites[0]?.at !== waitingWrites.at(-1)?.at && waitingWrites[0]?.waiting[0]?.since === waitingWrites.at(-1)?.waiting[0]?.since && !running.missing.includes('train asides') && fresh.active.includes('Train wakes nobody:land') && stopped.missing.includes('train asides') && !stopped.active.includes('Train wakes nobody:land') && state.episodes['Train wakes nobody:land'].status !== 'closed')) errors.push('C1');
    ctx.recorder.event('train-waits', { writes: writes.length, errors });
    return errors.length ? simWorldFailure(errors.join('; ')) : { ok: true };
  },
}];
