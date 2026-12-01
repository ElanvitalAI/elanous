// HAND-MISSION-WRAP-PILOT (0.4.4 P0) — managed `eln mission` wrapper for federation hands.
//
// Bridges federation mail -> `eln mission reply` (kind, deadline, priority, replyTo) with:
// - consumption confirmation strictly by `workerState` + accepted `sequence` receipt
// - automatic consumption of passive informational mail without interrupting active turns
// - parent `eln` seat identity preserved across child restarts, rail updates, context compaction, and remote hosts
// - uniform support across all three CLI backends (`agy`, `claude`, `codex`) and pilot pair (`agy` + `claude`).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WorkerState } from '../worker/contract.js';
import type { MissionAgent, MissionReplyMessageFields } from './mission-out.js';

export type FederationMailKind = 'request' | 'reply' | 'report' | 'status' | 'note';
export type FederationMailIntent = 'decision' | 'alert' | 'info' | 'work';
export type FederationMailPriority = 'P0' | 'P1' | 'P2';

export interface FederationMailItem {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly kind: FederationMailKind;
  readonly intent?: FederationMailIntent;
  readonly priority?: FederationMailPriority;
  readonly deadline?: string;
  readonly replyTo?: number;
  readonly needsReply?: boolean;
  readonly body: string;
  readonly createdAt: string;
}

export type MailDisposition = 'auto-consume-info' | 'deliver-request';

export interface MissionReplyReceipt {
  readonly accepted: true;
  readonly sequence: number;
}

export interface MissionReplyRejection {
  readonly accepted: false;
  readonly reason: string;
}

export type MissionReplyDelivery = MissionReplyReceipt | MissionReplyRejection;

export interface HandWorkerSnapshot {
  readonly state: WorkerState;
  readonly humanActive?: boolean;
  readonly hostHealthy?: boolean;
}

export interface HandMissionWrapPorts {
  fetchMail(seatId: string, afterId: number): Promise<readonly FederationMailItem[]> | readonly FederationMailItem[];
  ackMail(seatId: string, mailId: number, reason: string): Promise<void> | void;
  postReply(msg: {
    readonly from: string;
    readonly to: string;
    readonly replyTo: number;
    readonly body: string;
    readonly kind: 'reply' | 'report';
  }): Promise<number | string> | number | string;
  workerState(): Promise<HandWorkerSnapshot> | HandWorkerSnapshot;
  sendMissionReply(
    missionId: string,
    text: string,
    fields: MissionReplyMessageFields,
  ): Promise<MissionReplyDelivery> | MissionReplyDelivery;
  respawnMission?(opts: { readonly seatId: string; readonly agent: MissionAgent; readonly host: string }): Promise<{ readonly missionId: string }> | { readonly missionId: string };
}

export interface InFlightMailDelivery {
  readonly mail: FederationMailItem;
  readonly missionId: string;
  readonly sequence: number;
  readonly deliveredAtMs: number;
}

export interface HandMissionWrapMetrics {
  fetchedTotal: number;
  autoConsumedInfo: number;
  deliveredRequests: number;
  completedReplies: number;
  rejectedDeliveries: number;
  midTurnDeferrals: number;
  approvalHolds: number;
  humanYields: number;
  respawns: number;
  requeuedOnFault: number;
  compactionsSurvived: number;
  remoteHostRefusals: number;
  totalReplyLatencyMs: number;
}

export interface HandMissionWrapState {
  readonly v: 1;
  readonly seatId: string;
  readonly agent: MissionAgent;
  readonly host: string;
  readonly missionId: string;
  readonly cursorMsgId: number;
  readonly lastAcceptedSequence: number;
  readonly pending: readonly FederationMailItem[];
  readonly inFlight: readonly InFlightMailDelivery[];
  readonly consumedIds: readonly number[];
  readonly metrics: HandMissionWrapMetrics;
}

export interface HandMissionTickReport {
  readonly seatId: string;
  readonly missionId: string;
  readonly workerState: WorkerState;
  readonly fetched: number;
  readonly autoConsumed: number;
  readonly delivered: readonly { readonly mailId: number; readonly sequence: number }[];
  readonly deferredReason: string | null;
  readonly respawned: boolean;
  readonly pendingCount: number;
  readonly inFlightCount: number;
}

const priorityOrder: Readonly<Record<FederationMailPriority, number>> = { P0: 0, P1: 1, P2: 2 };
const consumedHistoryCap = 2_000;

/**
 * Passive informational mail (status/report/note without needsReply, decision/alert intent, or P0 priority)
 * is auto-consumed by the parent wrapper without interrupting the child mission turn.
 */
export function classifyMailDisposition(mail: FederationMailItem): MailDisposition {
  if (mail.needsReply === true) return 'deliver-request';
  if (mail.priority === 'P0') return 'deliver-request';
  if (mail.intent === 'decision' || mail.intent === 'alert' || mail.intent === 'work') return 'deliver-request';
  if (mail.kind === 'request') return 'deliver-request';
  return 'auto-consume-info';
}

/** Build the structured `eln mission reply` fields preserving parent identity, kind, deadline, priority, and reply-to. */
export function buildMissionReplyFields(
  mail: FederationMailItem,
  parentSeat: string,
  agent: MissionAgent,
): MissionReplyMessageFields {
  const fields: MissionReplyMessageFields = {
    kind: mail.kind,
    ...(mail.deadline ? { deadline: mail.deadline } : {}),
    ...(mail.priority ? { priority: mail.priority } : {}),
    replyTo: mail.id,
    who: parentSeat,
    what: `${mail.from}#${mail.id}`,
    lineType: 'ask',
    source: `federation-mail:${parentSeat}`,
    ...(agent === 'codex' || agent === 'claude' ? { agent } : {}),
  };
  return fields;
}

export function emptyWrapMetrics(): HandMissionWrapMetrics {
  return {
    fetchedTotal: 0,
    autoConsumedInfo: 0,
    deliveredRequests: 0,
    completedReplies: 0,
    rejectedDeliveries: 0,
    midTurnDeferrals: 0,
    approvalHolds: 0,
    humanYields: 0,
    respawns: 0,
    requeuedOnFault: 0,
    compactionsSurvived: 0,
    remoteHostRefusals: 0,
    totalReplyLatencyMs: 0,
  };
}

export function loadWrapState(statePath: string): HandMissionWrapState | null {
  if (!existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<HandMissionWrapState> | null;
    if (!parsed || parsed.v !== 1 || typeof parsed.seatId !== 'string' || typeof parsed.missionId !== 'string') {
      return null;
    }
    return {
      v: 1,
      seatId: parsed.seatId,
      agent: parsed.agent ?? 'agy',
      host: parsed.host ?? 'local',
      missionId: parsed.missionId,
      cursorMsgId: typeof parsed.cursorMsgId === 'number' ? parsed.cursorMsgId : 0,
      lastAcceptedSequence: typeof parsed.lastAcceptedSequence === 'number' ? parsed.lastAcceptedSequence : 0,
      pending: Array.isArray(parsed.pending) ? parsed.pending : [],
      inFlight: Array.isArray(parsed.inFlight) ? parsed.inFlight : [],
      consumedIds: Array.isArray(parsed.consumedIds) ? parsed.consumedIds : [],
      metrics: { ...emptyWrapMetrics(), ...(parsed.metrics ?? {}) },
    };
  } catch {
    return null;
  }
}

export function saveWrapState(statePath: string, state: HandMissionWrapState): void {
  mkdirSync(dirname(statePath), { recursive: true });
  const tmp = `${statePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  renameSync(tmp, statePath);
}

export interface HandMissionWrapperOpts {
  readonly seatId: string;
  readonly agent: MissionAgent;
  readonly host?: string;
  readonly missionId: string;
  readonly statePath?: string;
  readonly batchCap?: number;
  readonly ports: HandMissionWrapPorts;
  readonly now?: () => number;
}

/**
 * Managed `eln mission` wrapper for one federation hand seat.
 * Keeps parent seat identity authoritative, confirms delivery via `workerState` + accepted `sequence`,
 * auto-consumes passive info mail, and persists durable state across parent restarts / rail updates.
 */
export class HandMissionWrapper {
  readonly seatId: string;
  readonly agent: MissionAgent;
  readonly host: string;
  private missionId: string;
  private readonly statePath?: string;
  private readonly batchCap: number;
  private readonly ports: HandMissionWrapPorts;
  private readonly nowFn: () => number;

  private cursorMsgId = 0;
  private lastAcceptedSequence = 0;
  private readonly pending: FederationMailItem[] = [];
  private readonly inFlight = new Map<number, InFlightMailDelivery>();
  private readonly consumedIds = new Set<number>();
  private readonly metrics: HandMissionWrapMetrics = emptyWrapMetrics();

  constructor(opts: HandMissionWrapperOpts) {
    this.seatId = opts.seatId;
    this.agent = opts.agent;
    this.host = opts.host ?? 'local';
    this.missionId = opts.missionId;
    this.statePath = opts.statePath;
    this.batchCap = Math.max(1, Math.floor(opts.batchCap ?? 4));
    this.ports = opts.ports;
    this.nowFn = opts.now ?? (() => Date.now());

    const restored = this.statePath ? loadWrapState(this.statePath) : null;
    if (restored && restored.seatId === this.seatId) {
      this.missionId = restored.missionId;
      this.cursorMsgId = restored.cursorMsgId;
      this.lastAcceptedSequence = restored.lastAcceptedSequence;
      this.pending.push(...restored.pending);
      for (const item of restored.inFlight) this.inFlight.set(item.mail.id, item);
      for (const id of restored.consumedIds) this.consumedIds.add(id);
      Object.assign(this.metrics, restored.metrics);
    }
  }

  currentMissionId(): string {
    return this.missionId;
  }

  snapshotState(): HandMissionWrapState {
    const consumedTrimmed = [...this.consumedIds].slice(-consumedHistoryCap);
    return {
      v: 1,
      seatId: this.seatId,
      agent: this.agent,
      host: this.host,
      missionId: this.missionId,
      cursorMsgId: this.cursorMsgId,
      lastAcceptedSequence: this.lastAcceptedSequence,
      pending: [...this.pending],
      inFlight: [...this.inFlight.values()],
      consumedIds: consumedTrimmed,
      metrics: { ...this.metrics },
    };
  }

  private persist(): void {
    if (this.statePath) saveWrapState(this.statePath, this.snapshotState());
  }

  private hasMail(mailId: number): boolean {
    return this.consumedIds.has(mailId)
      || this.inFlight.has(mailId)
      || this.pending.some((m) => m.id === mailId);
  }

  private sortPending(): void {
    this.pending.sort((a, b) => {
      const pa = a.priority ? priorityOrder[a.priority] : 2;
      const pb = b.priority ? priorityOrder[b.priority] : 2;
      return pa - pb || a.id - b.id;
    });
  }

  /** Record a child context compaction while preserving parent seat identity, cursor, and active reply bindings. */
  handleContextCompact(): void {
    this.metrics.compactionsSurvived += 1;
    this.persist();
  }

  /**
   * Run one parent-wrapper tick:
   * 1. Fetch new federation mail after `cursorMsgId`
   * 2. Auto-consume passive informational mail without interrupting the child turn
   * 3. Gate delivery on live `workerState`, `humanActive`, and remote `hostHealthy`
   * 4. Recover stalled/failed children via `respawnMission` without losing unconfirmed requests
   * 5. Deliver prioritized requests via `eln mission reply` and record accepted `sequence` receipts
   */
  async tick(nowMs = this.nowFn()): Promise<HandMissionTickReport> {
    const incoming = await this.ports.fetchMail(this.seatId, this.cursorMsgId);
    let fetched = 0;
    let autoConsumed = 0;

    for (const mail of incoming) {
      if (mail.id > this.cursorMsgId) this.cursorMsgId = mail.id;
      if (this.hasMail(mail.id)) continue;
      fetched += 1;
      this.metrics.fetchedTotal += 1;

      if (classifyMailDisposition(mail) === 'auto-consume-info') {
        await this.ports.ackMail(this.seatId, mail.id, 'auto-consumed:info');
        this.consumedIds.add(mail.id);
        this.metrics.autoConsumedInfo += 1;
        autoConsumed += 1;
      } else {
        this.pending.push(mail);
      }
    }

    this.sortPending();
    const worker = await this.ports.workerState();
    let respawned = false;
    let deferredReason: string | null = null;
    const delivered: Array<{ readonly mailId: number; readonly sequence: number }> = [];

    if (worker.hostHealthy === false) {
      this.metrics.remoteHostRefusals += 1;
      deferredReason = `remote-host-unhealthy:${this.host}`;
      this.persist();
      return {
        seatId: this.seatId,
        missionId: this.missionId,
        workerState: worker.state,
        fetched,
        autoConsumed,
        delivered,
        deferredReason,
        respawned,
        pendingCount: this.pending.length,
        inFlightCount: this.inFlight.size,
      };
    }

    if (worker.humanActive === true) {
      this.metrics.humanYields += 1;
      deferredReason = 'human-active';
      this.persist();
      return {
        seatId: this.seatId,
        missionId: this.missionId,
        workerState: worker.state,
        fetched,
        autoConsumed,
        delivered,
        deferredReason,
        respawned,
        pendingCount: this.pending.length,
        inFlightCount: this.inFlight.size,
      };
    }

    if (worker.state === 'stalled' || worker.state === 'failed') {
      // Never ack unconfirmed in-flight requests on stall/crash: requeue them cleanly and respawn under parent identity.
      for (const entry of [...this.inFlight.values()]) {
        this.inFlight.delete(entry.mail.id);
        this.pending.unshift(entry.mail);
        this.metrics.requeuedOnFault += 1;
      }
      this.sortPending();
      if (this.ports.respawnMission) {
        const next = await this.ports.respawnMission({ seatId: this.seatId, agent: this.agent, host: this.host });
        this.missionId = next.missionId;
        this.metrics.respawns += 1;
        respawned = true;
      } else {
        deferredReason = `worker-${worker.state}`;
      }
      this.persist();
      return {
        seatId: this.seatId,
        missionId: this.missionId,
        workerState: worker.state,
        fetched,
        autoConsumed,
        delivered,
        deferredReason,
        respawned,
        pendingCount: this.pending.length,
        inFlightCount: this.inFlight.size,
      };
    }

    if (worker.state === 'needs-approval') {
      this.metrics.approvalHolds += 1;
      deferredReason = 'needs-approval';
      this.persist();
      return {
        seatId: this.seatId,
        missionId: this.missionId,
        workerState: worker.state,
        fetched,
        autoConsumed,
        delivered,
        deferredReason,
        respawned,
        pendingCount: this.pending.length,
        inFlightCount: this.inFlight.size,
      };
    }

    if (worker.state === 'working') {
      if (this.pending.length > 0) {
        this.metrics.midTurnDeferrals += 1;
        deferredReason = 'mid-turn-working';
      }
      this.persist();
      return {
        seatId: this.seatId,
        missionId: this.missionId,
        workerState: worker.state,
        fetched,
        autoConsumed,
        delivered,
        deferredReason,
        respawned,
        pendingCount: this.pending.length,
        inFlightCount: this.inFlight.size,
      };
    }

    // Worker is idle/ready -> deliver up to batchCap prioritized requests via `eln mission reply`.
    let sentThisTick = 0;
    while (this.pending.length > 0 && sentThisTick < this.batchCap) {
      const next = this.pending[0]!;
      const fields = buildMissionReplyFields(next, this.seatId, this.agent);
      const res = await this.ports.sendMissionReply(this.missionId, next.body, fields);
      if (!res.accepted) {
        this.metrics.rejectedDeliveries += 1;
        deferredReason = `mission-reply-rejected:${res.reason}`;
        break;
      }
      this.pending.shift();
      this.lastAcceptedSequence = Math.max(this.lastAcceptedSequence, res.sequence);
      this.inFlight.set(next.id, {
        mail: next,
        missionId: this.missionId,
        sequence: res.sequence,
        deliveredAtMs: nowMs,
      });
      this.metrics.deliveredRequests += 1;
      delivered.push({ mailId: next.id, sequence: res.sequence });
      sentThisTick += 1;
    }

    this.persist();
    return {
      seatId: this.seatId,
      missionId: this.missionId,
      workerState: worker.state,
      fetched,
      autoConsumed,
      delivered,
      deferredReason,
      respawned,
      pendingCount: this.pending.length,
      inFlightCount: this.inFlight.size,
    };
  }

  /**
   * Confirm child turn completion for a delivered mail:
   * validates accepted sequence receipt, posts federation reply as the parent `eln` seat (with replyTo),
   * and only THEN acks the original mail (guaranteeing 0 silent drops and 0 false acks).
   */
  async confirmReply(input: {
    readonly mailId: number;
    readonly sequence: number;
    readonly replyBody: string;
    readonly nowMs?: number;
  }): Promise<{ readonly ok: true; readonly replyMsgId: number | string } | { readonly ok: false; readonly reason: string }> {
    const entry = this.inFlight.get(input.mailId);
    if (!entry) return { ok: false, reason: `mail-not-in-flight:${input.mailId}` };
    if (entry.sequence !== input.sequence) {
      return { ok: false, reason: `sequence-mismatch:expected-${entry.sequence}-got-${input.sequence}` };
    }
    const nowMs = input.nowMs ?? this.nowFn();
    const replyMsgId = await this.ports.postReply({
      from: this.seatId,
      to: entry.mail.from,
      replyTo: entry.mail.id,
      body: input.replyBody,
      kind: 'reply',
    });
    await this.ports.ackMail(this.seatId, entry.mail.id, `mission-reply-seq:${entry.sequence}`);
    this.inFlight.delete(entry.mail.id);
    this.consumedIds.add(entry.mail.id);
    this.metrics.completedReplies += 1;
    this.metrics.totalReplyLatencyMs += Math.max(0, nowMs - entry.deliveredAtMs);
    this.persist();
    return { ok: true, replyMsgId };
  }
}

/** Pilot 2-hand specification: 1 agy hand + 1 claude hand wrapped by parent `eln` mission manager. */
export interface PilotHandSpec {
  readonly seatId: string;
  readonly agent: MissionAgent;
  readonly host: string;
}

export function defaultPilotHandPair(host = 'local'): readonly PilotHandSpec[] {
  return [
    { seatId: 'pilot-agy-1', agent: 'agy', host },
    { seatId: 'pilot-claude-1', agent: 'claude', host },
  ];
}
