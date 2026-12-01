// ── external-events — 외부 운영 사건(과부하·drain·디스크·축출)의 그래프 런 투영 ──
//
// 실행 중인 그래프 런 밖에서 발생하는 인프라 압박 사건을 구조화된 판정으로 투영한다.
//   - overload      : warn → throttle, critical → checkpoint-and-pause
//   - disk-pressure : warn → throttle, critical → checkpoint-and-pause
//   - drain         : checkpoint-and-pause (노드 경계 체크포인트 후 재개 대기)
//   - eviction      : checkpoint-and-abort (즉시 체크포인트 후 축출 종료)

import { randomUUID } from 'node:crypto';
import type { GraphEventBus } from './graph-events.js';

export type ExternalRunEventKind =
  | 'overload'
  | 'drain'
  | 'disk-pressure'
  | 'eviction';

export type ExternalEventSeverity = 'warn' | 'critical';

export type ExternalEventDisposition =
  | 'continue'
  | 'throttle'
  | 'checkpoint-and-pause'
  | 'checkpoint-and-abort';

export interface ExternalRunEventInput {
  readonly eventId?: string;
  readonly runId: string;
  readonly graphId: string;
  readonly kind: ExternalRunEventKind;
  readonly severity?: ExternalEventSeverity;
  readonly source: string;
  readonly reason: string;
  readonly observedAt?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ExternalRunEvent {
  readonly eventId: string;
  readonly sequence: number;
  readonly runId: string;
  readonly graphId: string;
  readonly kind: ExternalRunEventKind;
  readonly severity: ExternalEventSeverity;
  readonly source: string;
  readonly reason: string;
  readonly observedAt: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface ExternalEventProjection {
  readonly event: ExternalRunEvent;
  readonly disposition: ExternalEventDisposition;
  readonly requiresCheckpoint: boolean;
  readonly resumable: boolean;
  readonly summary: string;
}

const DISPOSITION_PRIORITY: Readonly<Record<ExternalEventDisposition, number>> = {
  continue: 0,
  throttle: 1,
  'checkpoint-and-pause': 2,
  'checkpoint-and-abort': 3,
};

function defaultSeverityFor(kind: ExternalRunEventKind): ExternalEventSeverity {
  if (kind === 'eviction' || kind === 'drain') return 'critical';
  return 'warn';
}

/** 외부 사건 하나를 런 제어 판정으로 결정론적 투영한다. */
export function projectExternalEventToRunAction(
  event: ExternalRunEvent,
): ExternalEventProjection {
  switch (event.kind) {
    case 'eviction':
      return {
        event,
        disposition: 'checkpoint-and-abort',
        requiresCheckpoint: true,
        resumable: true,
        summary: `eviction from ${event.source}: checkpoint immediately and stop run (${event.reason})`,
      };
    case 'drain':
      return {
        event,
        disposition: 'checkpoint-and-pause',
        requiresCheckpoint: true,
        resumable: true,
        summary: `drain requested by ${event.source}: checkpoint at node boundary and pause (${event.reason})`,
      };
    case 'disk-pressure':
      if (event.severity === 'critical') {
        return {
          event,
          disposition: 'checkpoint-and-pause',
          requiresCheckpoint: true,
          resumable: true,
          summary: `critical disk pressure on ${event.source}: checkpoint and pause (${event.reason})`,
        };
      }
      return {
        event,
        disposition: 'throttle',
        requiresCheckpoint: false,
        resumable: true,
        summary: `disk pressure warning on ${event.source}: throttle writes (${event.reason})`,
      };
    case 'overload':
      if (event.severity === 'critical') {
        return {
          event,
          disposition: 'checkpoint-and-pause',
          requiresCheckpoint: true,
          resumable: true,
          summary: `critical overload on ${event.source}: checkpoint and pause (${event.reason})`,
        };
      }
      return {
        event,
        disposition: 'throttle',
        requiresCheckpoint: false,
        resumable: true,
        summary: `overload warning on ${event.source}: throttle fan-out (${event.reason})`,
      };
  }
}

export interface ExternalEventLedgerOptions {
  readonly bus?: GraphEventBus;
  readonly now?: () => Date;
}

/** 외부 사건을 멱등(eventId 중복 제거) 기록하고 런별 유효 판정을 투영하는 원장. */
export class ExternalEventProjectionLedger {
  readonly #now: () => Date;
  readonly #bus?: GraphEventBus;
  readonly #seenIds = new Map<string, ExternalEventProjection>();
  readonly #byRun = new Map<string, ExternalEventProjection[]>();
  #sequence = 0;

  constructor(options: ExternalEventLedgerOptions = {}) {
    this.#now = options.now ?? (() => new Date());
    this.#bus = options.bus;
    if (this.#bus) {
      for (const kind of ['overload', 'drain', 'disk-pressure', 'eviction'] as const) {
        const eventType = `external.${kind}`;
        if (!this.#bus.hasType(eventType)) this.#bus.registerType(eventType);
      }
    }
  }

  /** 외부 사건을 기록·투영한다. 동일 eventId 재전달은 기존 투영 결과를 멱등 반환한다. */
  async ingest(input: ExternalRunEventInput): Promise<ExternalEventProjection> {
    const eventId = input.eventId?.trim() || `ext-${randomUUID()}`;
    const existing = this.#seenIds.get(eventId);
    if (existing) return existing;

    this.#sequence += 1;
    const event: ExternalRunEvent = {
      eventId,
      sequence: this.#sequence,
      runId: input.runId,
      graphId: input.graphId,
      kind: input.kind,
      severity: input.severity ?? defaultSeverityFor(input.kind),
      source: input.source,
      reason: input.reason,
      observedAt: input.observedAt ?? this.#now().toISOString(),
      metadata: { ...(input.metadata ?? {}) },
    };

    const projection = projectExternalEventToRunAction(event);
    this.#seenIds.set(eventId, projection);
    const list = this.#byRun.get(event.runId) ?? [];
    list.push(projection);
    this.#byRun.set(event.runId, list);

    if (this.#bus) {
      await this.#bus.publish({
        eventId: event.eventId,
        graphId: event.graphId,
        runId: event.runId,
        type: `external.${event.kind}`,
        emittedAt: event.observedAt,
        source: { kind: 'runner' },
        data: {
          kind: event.kind,
          severity: event.severity,
          disposition: projection.disposition,
          requiresCheckpoint: projection.requiresCheckpoint,
          reason: event.reason,
        },
      });
    }

    return projection;
  }

  /** 특정 런에 누적된 모든 외부 사건 투영 목록을 시퀀스 순으로 반환한다. */
  listForRun(runId: string): readonly ExternalEventProjection[] {
    return [...(this.#byRun.get(runId) ?? [])];
  }

  /** 특정 런에 대해 가장 강한(우선순위가 높은) 유효 판정을 계산한다. */
  effectiveDisposition(runId: string): ExternalEventDisposition {
    const projections = this.#byRun.get(runId);
    if (!projections || projections.length === 0) return 'continue';
    let strongest: ExternalEventDisposition = 'continue';
    for (const item of projections) {
      if (DISPOSITION_PRIORITY[item.disposition] > DISPOSITION_PRIORITY[strongest]) {
        strongest = item.disposition;
      }
    }
    return strongest;
  }
}
