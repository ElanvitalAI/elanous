// GUARDIAN-KNOB-NOEFFECT-FALSE-FREEZE — sample the queues for queue baselines and due cap rows.
import { readFileSync } from 'node:fs';
import { dispatchLaneRoom, type Job, type JobKinds, type RoomHost } from '../gate-desk/index.js';
import { isRepairParkedNote, landTrainQueuePath, parseQueue, repairParkedHead, type QueueLine } from '../../land-graph/train/queue.js';
import { MIN_MS } from '../elan-ledger/policy.js';
import type { VerifyStage } from './knob.js';

export interface VerificationSource {
  heads: ReadonlyMap<number, string | null>;
  train: readonly QueueLine[];
  jobs: readonly Job[];
  held(job: Job): string | null;
  kinds: JobKinds;
  hosts: readonly RoomHost[];
}

export function stageVerification(source: () => VerificationSource, now: number): VerifyStage {
  return (stage, cap, hostRoom, waiting) => {
    // impl caps openings per tick. Its demand is the hand pool's ready count.
    if (stage !== 'test' && stage !== 'land') return { demand: waiting, hostRoom, capRoom: cap };
    const s = source();
    const parked = new Set(s.train.filter(q => isRepairParkedNote(q.note)).map(q => q.pr));
    const running = s.jobs.filter(j => j.status === 'running');
    const runnable = (j: Job) => {
      if (j.status !== 'queued' || j.cancellation || s.held(j)) return false;
      const pr = Number(j.params.pr);
      if (parked.has(pr) || !j.params.head || j.params.head !== s.heads.get(pr)) return false;
      const kind = s.kinds.kinds.get(j.kind)!;
      const age = Math.floor((now - Date.parse(j.queuedAt)) / MIN_MS);
      return Number.isFinite(age) && (kind.queuedMaxMin === undefined || age <= kind.queuedMaxMin);
    };
    if (stage === 'land') {
      const demand = s.train.filter(q => {
        const head = s.heads.get(q.pr);
        const pinned = repairParkedHead(q.note);
        // A bare train PR resolves to the current head at intake.
        return head && !parked.has(q.pr) && (!pinned || head.startsWith(pinned));
      }).length;
      const occupied = s.jobs.filter(j => j.kind === 'land-run' && (j.status === 'running' || runnable(j))).length;
      return { demand, hostRoom, capRoom: Math.max(0, cap - occupied) };
    }
    const kind = s.kinds.kinds.get('pregate-light')!;
    const demand = s.jobs.filter(j => j.kind === 'pregate-light' && runnable(j)).length;
    const room = dispatchLaneRoom(kind.lane, s.hosts, running, s.kinds, cap);
    return { demand, hostRoom: [...room.free.values()].reduce((a, b) => a + b, 0), capRoom: room.budget ?? null };
  };
}

export function liveStageVerification(root: string, now: number, actions: string[]): VerifyStage {
  const { liveStageWork } = require('./live.js') as typeof import('./live.js');
  const work = liveStageWork(root, now);
  let cached: VerificationSource | undefined;
  const verify = stageVerification(() => {
    if (cached) return cached;
    const desk = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
    const { liveOpenPrHeads } = require('../../loop-agent/v3/scale-dispatch.js') as typeof import('../../loop-agent/v3/scale-dispatch.js');
    const heads = liveOpenPrHeads(root, now);
    if (!heads) throw new Error('current PR heads unavailable');
    const phase = desk.liveDeskPhase(root, now);
    let train: QueueLine[] = [];
    try { train = parseQueue(readFileSync(landTrainQueuePath(root), 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const store = desk.liveDeskStore(root);
    return cached = { heads, train, jobs: store.open(), held: phase.held, kinds: phase.kinds(desk.loadJobKinds()),
      get hosts() { return desk.liveDispatchRoom(root, now, store).room('pregate'); } };
  }, now);
  return (...args) => {
    try {
      const reading = verify(...args);
      const measured = work(args[0], args[4] ?? now);
      if (!measured) actions.push(`knob ${args[0]} verification unavailable: throughput source missing or stale`);
      const adjusted = reading && measured && args[0] === 'fleet-impl' && reading.capRoom !== null
        ? { ...reading, capRoom: Math.max(0, reading.capRoom - measured.running),   // cap and host room both count what runs
          hostRoom: reading.hostRoom === null ? null : Math.max(0, reading.hostRoom - measured.running) } : reading;
      return adjusted && measured ? { ...adjusted, work: measured } : null;
    }
    catch (e) {
      actions.push(`knob ${args[0]} verification unavailable: ${String(e).slice(0, 160)}`);
      return null;
    }
  };
}
