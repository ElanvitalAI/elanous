import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { inboxLiveness, seatInboxAlivePath, writeInboxBeatAtomic } from '../../loops/inbox-liveness.js';
import { resolveSeatStateRoot } from '../../loops/msg-wake.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { debug } from '../../debug/log.js';
import { defaultMsgStorePath } from '../../msg/msg-path.js';
import { openMsgStore, openMsgStoreReadOnly } from '../../msg/msg-store.js';
import { leaderHandCard, loadFederationLadder, openHands, readLeaderHandMemories, spawnHandDecision, sweepHandRaises } from '../../msg/hand-raise-ladder.js';
import { questionAnsweredOn, sweepWaitContracts } from '../../msg/msg-wait-contract.js';
import { readQueueResetSignal, writeQueueResetDone } from '../../msg/seat-queue-reset.js';
import { seatMemoryDir } from '../../seat-memory/seat-memory.js';
import { liveHumanLeadPort } from '../../seat/space-lead-live.js';
import { handRaiseClosedOn, isHandRaiseMail } from '../../tui/hand-raise-reply-gate.js';
import { readAckedSeatMailIds, readSeatMailMessagesForSeat } from '../../tui/seat-message-receipts.js';
import { ackSeatDigest, seatBusDigests } from '../../op-context-bus/seat-turn.js';
import { liveBusSpacesForSeat } from '../../op-context-bus/spaces.js';
import { upwardHandLadder } from '../mail-route/upward-mail.js';
import { sweepLoopHandSla } from '../mail-route/dormant-watch.js';
import type { GateQuery, HqMailRestPort, HqMailRestRequest, MailSweepResult, QueueFacts, ResetCounts } from './hq-mail-rest-contract.js';

const isId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const query = (value: unknown): value is GateQuery => {
  const row = value as Partial<GateQuery> | null;
  return !!row && isId(row.msgId) && typeof row.sender === 'string' &&
    (row.correlationId === undefined || typeof row.correlationId === 'string');
};
const listOf = <T>(value: unknown, valid: (item: unknown) => item is T): value is T[] =>
  Array.isArray(value) && value.length <= 2000 && value.every(valid);
const countKeys = ['before', 'after', 'seatMailBefore', 'seatMailAfter', 'dropped'] as const;

export function parseHqMailRest(args: Record<string, unknown>): HqMailRestRequest {
  switch (args.op) {
    case 'park-check': return { op: args.op };
    case 'queue':
      if (listOf(args.ids, isId)) return { op: args.op, ids: args.ids };
      break;
    case 'check-gates':
    case 'sweep':
      if (listOf(args.hands, query) && listOf(args.questions, query)) return { op: args.op, hands: args.hands, questions: args.questions };
      break;
    case 'reset-done': {
      const counts = args.counts as ResetCounts | null;
      if (typeof args.at === 'string' && counts && countKeys.every((key) => counts[key] === 0 || isId(counts[key]))) {
        const { before, after, seatMailBefore, seatMailAfter, dropped } = counts;
        return { op: args.op, at: args.at, counts: { before, after, seatMailBefore, seatMailAfter, dropped } };
      }
      break;
    }
    case 'inbox-beat': {
      const beat = args.beat as Extract<HqMailRestRequest, { op: 'inbox-beat' }>['beat'] | null;
      if (beat && inboxLiveness(beat, { host: beat.host }, Date.parse(beat.beatAt)).state === 'live') {
        const { pid, host, sessionId, startedAt, beatAt } = beat;
        return { op: args.op, beat: { pid, host, sessionId, startedAt, beatAt } };
      }
      break;
    }
    case 'bus-digest': return { op: args.op };
    case 'bus-ack':
      if (Array.isArray(args.blocks) && args.blocks.length <= 32 && args.blocks.every((b) =>
        b && typeof b.space === 'string' && (b.ackTo === null || typeof b.ackTo === 'string'))) {
        return { op: args.op, blocks: args.blocks.map(({ space, ackTo }) => ({ space, ackTo })) };
      }
      break;
  }
  throw new Error('Invalid HQ seat mail request');
}

export function readHqSeatMail(seat: string, afterId: number, msgPath = defaultMsgStorePath()) {
  const read = readSeatMailMessagesForSeat(seat, afterId, { msgPath });
  if (!read.messages.some(isHandRaiseMail)) return read;
  try {
    const store = openMsgStoreReadOnly(msgPath);
    try {
      const opens = openHands(store, { now: Date.now(), involving: seat });
      return { ...read, leaderHandCard: leaderHandCard({ seat, opens, memories: readLeaderHandMemories(seatMemoryDir(seat)) }) };
    } finally { store.close(); }
  } catch (error) {
    log('leader-card-failed', { seat, error: String(error).slice(0, 200) });
    return read;
  }
}

const log = (event: string, data: Record<string, unknown>): void => debug.log('remote-hand.mail-rest', event, data);

export function createHqMailRest(paths: {
  msgPath: () => string; instanceRoot: () => string; seatStateRoot: () => string; busRoot: () => string;
}): HqMailRestPort {
  return (seat, req) => {
    switch (req.op) {
      case 'park-check': return (require('../../tui/hand-idle.js') as typeof import('../../tui/hand-idle.js')).leaseQuiet(seat, paths.instanceRoot());
      case 'queue': return {
        ackedIds: [...readAckedSeatMailIds(seat, req.ids, { msgPath: paths.msgPath() })],
        reset: readQueueResetSignal(paths.instanceRoot(), seat),
      } satisfies QueueFacts;
      case 'reset-done': {
        const root = paths.instanceRoot();
        const signal = readQueueResetSignal(root, seat);
        if (!signal || signal.at !== req.at) return false;
        writeQueueResetDone(root, signal, { ...req.counts, appliedAt: new Date().toISOString() });
        return true;
      }
      case 'inbox-beat': {
        // HQ time determines freshness. A delayed network write does not replay a queued heartbeat.
        const age = Date.now() - Date.parse(req.beat.beatAt);
        if (Math.abs(age) > 90_000) throw new Error('HQ inbox heartbeat is outside its freshness window');
        writeInboxBeatAtomic(seatInboxAlivePath(paths.seatStateRoot(), seat), req.beat);
        return true;
      }
      case 'bus-digest': return seatBusDigests(paths.busRoot(), { seat, now: Date.now() });
      case 'bus-ack': {
        const root = paths.busRoot();
        const spaces = new Set(liveBusSpacesForSeat(seat).map((one) => one.space));
        return req.blocks.filter((b) => spaces.has(b.space) && ackSeatDigest(root, seat, b.ackTo, b.space)).map((b) => b.space);
      }
      case 'check-gates':
      case 'sweep': {
        const store = req.op === 'sweep' ? openMsgStore(paths.msgPath()) : openMsgStoreReadOnly(paths.msgPath());
        try {
          if (req.op === 'sweep') {
            const now = Date.now();
            const ladder = loadFederationLadder();
            const humanLead = liveHumanLeadPort();
            sweepHandRaises(store, { ladder: upwardHandLadder(ladder), involving: seat, now: () => now,
              ...(humanLead ? { humanLead } : {}), raiseDecision: spawnHandDecision, log });
            sweepLoopHandSla(store, { nowMs: now, hq: ladder.hq, parentOf: ladder.parentOf, involving: seat, log });
            sweepWaitContracts(store, { now, involving: seat, parentOf: ladder.parentOf, log });
          }
          const closed = (queries: readonly GateQuery[], check: typeof handRaiseClosedOn): number[] =>
            queries.flatMap(({ msgId }) => {
              const mail = store.getMessage(msgId);
              if (!mail || (mail.to !== seat && mail.to !== 'ALL')) return [];
              return check(store, { msgId, seat, sender: mail.from, correlationId: mail.correlationId }) ? [msgId] : [];
            });
          return {
            handsClosed: closed(req.hands, handRaiseClosedOn),
            questionsClosed: closed(req.questions, questionAnsweredOn),
          } satisfies MailSweepResult;
        } finally { store.close(); }
      }
    }
  };
}

export const liveHqMailRest = createHqMailRest({
  msgPath: defaultMsgStorePath, instanceRoot: effectiveInstanceRoot, seatStateRoot: resolveSeatStateRoot, busRoot: elanousStateRoot,
});
