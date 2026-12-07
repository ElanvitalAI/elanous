// HAND-MISSION-GRAPH-NODE (HAND-MESSAGING §7 ④ · HAND-CONTRACT §6):
// Provider-neutral graph-runner v2 domain capability for launching a managed hand mission
// (`hand.turn@1`), judging its turn receipt via `checkHandTurn`, bounding retries, and
// issuing a secret-redacted HITL handoff card receipt (`hand.handoff@1`) on exhaustion or
// non-retryable failure. Zero new primitive node kinds; zero provider-name branching.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../../debug/log.js';
import type { DecisionEntry, DecisionLedger } from '../../decisions/decision-ledger.js';
import {
  checkHandTurn,
  type HandEvent,
  type HandFailureClass,
  type HandTerminalDisposition,
  type HandTerminalEvent,
  type HandTerminalStatus,
} from '../../kit/hand/contract.js';
import { supportsHandCapability, type HandDeclaration } from '../../kit/hand/declaration.js';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityContract,
  type GraphCapabilityProvider,
  type GraphCapabilityRegistry,
} from '../capabilities.js';
import type { InProcessHandlerContext } from '../in-process-registry.js';

export const HAND_TURN_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: 'hand.turn@1',
  input: {
    type: 'object',
    required: ['task'],
    properties: {
      runtime: { type: 'string' },
      verb: { type: 'string' },
      task: { type: 'string' },
      requiredCapabilities: { type: 'array', items: { type: 'string' } },
      maxRetries: { type: 'number' },
      budget: { type: 'object' },
      permissions: { type: 'array', items: { type: 'string' } },
    },
  },
  output: {
    type: 'object',
    required: ['status', 'attempt', 'maxRetries', 'receipt', 'attemptReceipts'],
    properties: {
      status: { type: 'string', enum: ['done', 'retry', 'usage_limit', 'needs-human'] },
      attempt: { type: 'number' },
      maxRetries: { type: 'number' },
      receipt: { type: 'object' },
      attemptReceipts: { type: 'array', items: { type: 'object' } },
      resetAt: { type: 'string' },
      handoffCard: { type: 'object' },
      triggerEvent: { type: 'object' },
    },
  },
});

export const HAND_HANDOFF_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: 'hand.handoff@1',
  input: {
    type: 'object',
    properties: {
      sourceNode: { type: 'string' },
      handoffCard: { type: 'object' },
      summary: { type: 'string' },
    },
  },
  output: {
    type: 'object',
    required: ['delivered', 'card', 'receiptSha256'],
    properties: {
      delivered: { type: 'boolean' },
      card: { type: 'object' },
      receiptSha256: { type: 'string' },
      receiptPath: { type: 'string' },
      decisionId: { type: 'string' },
    },
  },
});

export type HandMissionInstanceState = 'idle' | 'busy' | 'cooldown' | 'broken';

export interface HandMissionInstance {
  readonly instanceId: string;
  readonly declaration: HandDeclaration;
  readonly state?: HandMissionInstanceState;
  readonly resetAt?: string;
}

export interface HandMissionTriggerEventRef {
  readonly eventId: string;
  readonly type: string;
  readonly dedupeKey: string;
  readonly at: string;
  readonly sequence?: number;
}

export interface HandMissionDeliveryReceipt {
  readonly deliveredAt: string;
  readonly acceptedSeq: number;
  readonly consumedAt?: string;
  readonly actedAt?: string;
}

export interface HandMissionTurnRequest {
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly attempt: number;
  readonly maxRetries: number;
  readonly task: string;
  readonly runtime?: string;
  readonly verb?: string;
  readonly requiredCapabilities: readonly string[];
  readonly instanceId: string;
  readonly triggerEvent?: HandMissionTriggerEventRef;
  readonly budget?: Readonly<Record<string, unknown>>;
  readonly permissions?: readonly string[];
  readonly priorFailure?: {
    readonly attempt: number;
    readonly failureClass: HandMissionFailureClass;
    readonly reason: string;
    readonly missionId: string;
    readonly turnId: string;
  };
}

export interface HandMissionTurnResponse {
  readonly missionId: string;
  readonly turnId: string;
  readonly instanceId?: string;
  readonly events: readonly HandEvent[];
  readonly artifactRefs?: readonly string[];
  readonly deliveryReceipt?: HandMissionDeliveryReceipt;
  readonly summary?: string;
}

export interface HandMissionDriver {
  executeTurn(
    request: HandMissionTurnRequest,
    signal?: AbortSignal,
  ): Promise<HandMissionTurnResponse> | HandMissionTurnResponse;
}

export type HandMissionFailureClass =
  | HandFailureClass
  | 'approval_required'
  | 'no_capable_hand'
  | 'interrupted'
  | 'cancelled';

export interface HandMissionAttemptReceipt {
  readonly attempt: number;
  readonly missionId: string;
  readonly turnId: string;
  readonly instanceId: string;
  readonly status: HandTerminalStatus | 'invalid';
  readonly disposition: HandTerminalDisposition | 'unknown';
  readonly failureClass?: HandMissionFailureClass;
  readonly resetAt?: string;
  readonly eventCount: number;
  readonly lastEventType: string;
  readonly verified: boolean;
  readonly receiptSha256: string;
  readonly deliveryReceipt?: HandMissionDeliveryReceipt;
  readonly artifactRefs: readonly string[];
  readonly errors: readonly string[];
  readonly summary?: string;
}

export interface HandMissionHandoffCard {
  readonly cardId: string;
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly triggerEvent?: HandMissionTriggerEventRef;
  readonly missionId: string;
  readonly turnId: string;
  readonly instanceId: string;
  readonly attempts: number;
  readonly maxRetries: number;
  readonly failureClass: HandMissionFailureClass;
  readonly lastStatus: HandTerminalStatus | 'invalid';
  readonly lastDisposition: HandTerminalDisposition | 'unknown';
  readonly resetAt?: string;
  readonly reason: string;
  readonly evidenceRefs: readonly string[];
  readonly attemptReceipts: readonly HandMissionAttemptReceipt[];
  readonly receiptSha256: string;
  readonly createdAt: string;
}

export type HandTurnReceiptJudgment = {
  readonly verdict: 'done' | 'retryable-failure' | 'usage_limit' | 'needs-human' | 'invalid';
  readonly retryable: boolean;
  readonly reason: string;
  readonly receipt: HandMissionAttemptReceipt;
};

export interface HandMissionCapabilityOptions {
  readonly driver: HandMissionDriver;
  readonly instances?: readonly HandMissionInstance[] | (() => readonly HandMissionInstance[]);
  readonly now?: () => Date;
  readonly id?: () => string;
  readonly handoffDir?: string;
  readonly ledger?: Pick<DecisionLedger, 'raise'>;
  readonly onHandoffCard?: (card: HandMissionHandoffCard, context: InProcessHandlerContext) => Promise<void> | void;
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function extractTriggerEvent(graphInput: unknown): HandMissionTriggerEventRef | undefined {
  const root = asRecord(graphInput);
  const raw = asRecord(root?.graphEvent);
  if (!raw) return undefined;
  if (typeof raw.eventId !== 'string' || typeof raw.type !== 'string'
    || typeof raw.dedupeKey !== 'string' || typeof raw.at !== 'string') {
    return undefined;
  }
  return {
    eventId: raw.eventId,
    type: raw.type,
    dedupeKey: raw.dedupeKey,
    at: raw.at,
    ...(typeof raw.sequence === 'number' && Number.isSafeInteger(raw.sequence) ? { sequence: raw.sequence } : {}),
  };
}

function extractPriorAttempts(nodeOutput: unknown): readonly HandMissionAttemptReceipt[] {
  const parsed = typeof nodeOutput === 'string'
    ? (() => { try { return JSON.parse(nodeOutput) as unknown; } catch { return undefined; } })()
    : nodeOutput;
  const envelope = asRecord(parsed);
  const result = asRecord(envelope?.result);
  const list = result?.attemptReceipts;
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is HandMissionAttemptReceipt => {
    const rec = asRecord(item);
    return Boolean(rec && typeof rec.attempt === 'number' && typeof rec.missionId === 'string'
      && typeof rec.turnId === 'string' && typeof rec.receiptSha256 === 'string');
  });
}

function sanitizeText(text: string): string {
  return redactSecretText(text).trim();
}

/**
 * Capability-only instance selector (HAND-CONTRACT §1b · §6):
 * picks the first available instance satisfying EVERY required capability path.
 * Never branches on provider/kind names.
 */
export function selectCapableHandInstance(
  instances: readonly HandMissionInstance[],
  requiredCapabilities: readonly string[],
  nowMs = Date.now(),
): HandMissionInstance | undefined {
  for (const instance of instances) {
    const state = instance.state ?? 'idle';
    if (state === 'busy' || state === 'broken') continue;
    if (state === 'cooldown') {
      const resetMs = instance.resetAt ? Date.parse(instance.resetAt) : NaN;
      if (!Number.isFinite(resetMs) || resetMs > nowMs) continue;
    }
    if (requiredCapabilities.every((cap) => supportsHandCapability(instance.declaration, cap))) {
      return instance;
    }
  }
  return undefined;
}

function hasUnresolvedRequest(events: readonly HandEvent[]): boolean {
  const openIds = new Set<string>();
  for (const event of events) {
    const rec = event as Record<string, unknown>;
    const reqId = typeof rec.requestId === 'string' ? rec.requestId : undefined;
    if (event.type === 'request.opened' && reqId) openIds.add(reqId);
    if (event.type === 'request.resolved' && reqId) openIds.delete(reqId);
  }
  return openIds.size > 0;
}

/**
 * Validate a hand mission's event stream against `checkHandTurn` (HAND-CONTRACT §1d) and
 * produce a deterministic, verifiable receipt + routing verdict.
 */
export function judgeHandTurnReceipt(
  response: HandMissionTurnResponse,
  attempt: number,
  fallbackInstanceId: string,
): HandTurnReceiptJudgment {
  const instanceId = response.instanceId?.trim() || fallbackInstanceId;
  const events = Array.isArray(response.events) ? response.events : [];
  const artifactRefs = (response.artifactRefs ?? []).filter((ref): ref is string => typeof ref === 'string' && ref.trim().length > 0);
  const lastEventType = events.length > 0 && typeof events[events.length - 1]?.type === 'string'
    ? events[events.length - 1]!.type
    : 'none';
  const check = checkHandTurn(events);
  const receiptSha256 = sha256Json({
    missionId: response.missionId,
    turnId: response.turnId,
    instanceId,
    attempt,
    events,
    deliveryReceipt: response.deliveryReceipt ?? null,
    artifactRefs,
  });

  if (!check.ok) {
    const reason = sanitizeText(`hand turn receipt invalid: ${check.error}`);
    const receipt: HandMissionAttemptReceipt = {
      attempt,
      missionId: response.missionId,
      turnId: response.turnId,
      instanceId,
      status: 'invalid',
      disposition: 'unknown',
      failureClass: 'protocol',
      eventCount: events.length,
      lastEventType,
      verified: false,
      receiptSha256,
      ...(response.deliveryReceipt ? { deliveryReceipt: response.deliveryReceipt } : {}),
      artifactRefs,
      errors: [check.error],
      ...(response.summary ? { summary: sanitizeText(response.summary) } : {}),
    };
    return { verdict: 'invalid', retryable: true, reason, receipt };
  }

  const terminal = events.find((event): event is HandTerminalEvent => event.type === 'turn.terminal')!;
  const pendingRequest = hasUnresolvedRequest(events);
  const failureClass: HandMissionFailureClass | undefined = pendingRequest
    ? 'approval_required'
    : terminal.failure?.class
      ?? (terminal.status === 'interrupted' ? 'interrupted'
        : terminal.status === 'cancelled' ? 'cancelled'
          : undefined);

  const receipt: HandMissionAttemptReceipt = {
    attempt,
    missionId: response.missionId,
    turnId: response.turnId,
    instanceId,
    status: terminal.status,
    disposition: terminal.disposition,
    ...(failureClass ? { failureClass } : {}),
    ...(terminal.failure?.resetAt ? { resetAt: terminal.failure.resetAt } : {}),
    eventCount: events.length,
    lastEventType,
    verified: true,
    receiptSha256,
    ...(response.deliveryReceipt ? { deliveryReceipt: response.deliveryReceipt } : {}),
    artifactRefs,
    errors: [],
    ...(response.summary ? { summary: sanitizeText(response.summary) } : {}),
  };

  if (terminal.failure?.class === 'usage_limit') {
    return {
      verdict: 'usage_limit',
      retryable: false,
      reason: sanitizeText(`hand usage_limit until ${terminal.failure.resetAt ?? 'unknown'}`),
      receipt,
    };
  }
  if (pendingRequest) {
    return {
      verdict: 'needs-human',
      retryable: false,
      reason: 'hand mission opened an unresolved approval request',
      receipt,
    };
  }
  if (terminal.status === 'completed' && terminal.disposition === 'reusable') {
    return { verdict: 'done', retryable: false, reason: 'hand mission completed with verified receipt', receipt };
  }
  if (terminal.failure?.class === 'auth' || terminal.failure?.class === 'policy') {
    return {
      verdict: 'needs-human',
      retryable: false,
      reason: sanitizeText(`hand mission requires human intervention (${terminal.failure.class})`),
      receipt,
    };
  }
  const reason = sanitizeText(
    terminal.failure?.message
      ? `${terminal.failure.class}: ${terminal.failure.message}`
      : `hand mission ${terminal.status} (${terminal.disposition}${failureClass ? `, ${failureClass}` : ''})`,
  );
  return { verdict: 'retryable-failure', retryable: true, reason, receipt };
}

/** Build a secret-redacted, deterministic HITL handoff card carrying full failure evidence. */
export function buildHandMissionHandoffCard(input: {
  readonly cardId: string;
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly triggerEvent?: HandMissionTriggerEventRef;
  readonly attempts: number;
  readonly maxRetries: number;
  readonly failureClass: HandMissionFailureClass;
  readonly reason: string;
  readonly attemptReceipts: readonly HandMissionAttemptReceipt[];
  readonly createdAt: string;
}): HandMissionHandoffCard {
  const latest = input.attemptReceipts[input.attemptReceipts.length - 1];
  const evidenceRefs = Array.from(new Set([
    ...input.attemptReceipts.flatMap((item) => item.artifactRefs),
    ...input.attemptReceipts.map((item) => `receipt:${item.missionId}:${item.turnId}:${item.receiptSha256}`),
  ]));
  const reason = sanitizeText(input.reason);
  const body = {
    cardId: input.cardId,
    graphId: input.graphId,
    runId: input.runId,
    nodeId: input.nodeId,
    ...(input.triggerEvent ? { triggerEvent: input.triggerEvent } : {}),
    missionId: latest?.missionId ?? 'unassigned',
    turnId: latest?.turnId ?? 'unassigned',
    instanceId: latest?.instanceId ?? 'unassigned',
    attempts: input.attempts,
    maxRetries: input.maxRetries,
    failureClass: input.failureClass,
    lastStatus: latest?.status ?? 'invalid',
    lastDisposition: latest?.disposition ?? 'unknown',
    ...(latest?.resetAt ? { resetAt: latest.resetAt } : {}),
    reason,
    evidenceRefs,
    attemptReceipts: input.attemptReceipts,
    createdAt: input.createdAt,
  };
  return { ...body, receiptSha256: sha256Json(body) };
}

/**
 * Provider for `hand.turn@1`: executes a managed hand mission for the graph node,
 * judges its event receipt via `checkHandTurn`, allows up to `maxRetries` retries (default 1),
 * and emits a structured HITL handoff card on exhaustion or non-retryable failure.
 */
export function createHandTurnCapabilityProvider(options: HandMissionCapabilityOptions): GraphCapabilityProvider {
  const nowFn = options.now ?? (() => new Date());
  const idFn = options.id ?? (() => randomUUID());

  return async (context) => {
    const raw = asRecord(context.nodeInput !== undefined ? context.nodeInput : context.input) ?? {};
    const task = typeof raw.task === 'string' ? raw.task.trim() : '';
    if (!task) {
      return { ok: false, outcome: 'failed', error: 'hand.turn@1 requires non-empty task' };
    }
    const requiredCapabilities = Array.isArray(raw.requiredCapabilities)
      ? raw.requiredCapabilities.filter((cap): cap is string => typeof cap === 'string' && cap.trim().length > 0)
      : [];
    // 출처: HAND-MISSION-GRAPH-NODE — 실패 재시도 1회 뒤 근거와 함께 사람 인계(HITL).
    const defaultMaxRetries = 1;
    const maxRetries = typeof raw.maxRetries === 'number' && Number.isSafeInteger(raw.maxRetries) && raw.maxRetries >= 0
      ? raw.maxRetries
      : defaultMaxRetries;
    const budget = asRecord(raw.budget);
    const permissions = Array.isArray(raw.permissions)
      ? raw.permissions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : undefined;
    const triggerEvent = extractTriggerEvent(context.graphInput ?? context.input);
    const priorReceipts = extractPriorAttempts(context.outputs[context.nodeId]);
    const attempt = priorReceipts.length + 1;
    const lastPrior = priorReceipts[priorReceipts.length - 1];

    const runtime = typeof raw.runtime === 'string' ? raw.runtime : undefined;
    const verb = typeof raw.verb === 'string' ? raw.verb : undefined;
    const instances = typeof options.instances === 'function' ? options.instances() : options.instances;
    const pool = runtime === undefined ? instances : (instances ?? []).filter(instance => instance.declaration.kind === runtime);
    const requirements = runtime === undefined ? requiredCapabilities.join(', ') :
      [`runtime: ${runtime}`, ...requiredCapabilities].join(', ');
    let instanceId = 'default-hand';
    if (pool) {
      const heldInstances = new Set(priorReceipts.filter(receipt => receipt.failureClass === 'gatekeeper').map(receipt => receipt.instanceId));
      const selected = selectCapableHandInstance(pool.filter(instance => !heldInstances.has(instance.instanceId)), requiredCapabilities, nowFn().getTime());
      if (!selected) {
        const createdAt = nowFn().toISOString();
        const noHandReceipt: HandMissionAttemptReceipt = {
          attempt,
          missionId: 'unassigned',
          turnId: 'unassigned',
          instanceId: 'unassigned',
          status: 'failed',
          disposition: 'unknown',
          failureClass: 'no_capable_hand',
          eventCount: 0,
          lastEventType: 'none',
          verified: false,
          receiptSha256: sha256Json({ attempt, requiredCapabilities, reason: 'no_capable_hand', createdAt }),
          artifactRefs: [],
          errors: [`no hand instance satisfies requiredCapabilities: ${requirements}`],
        };
        const attemptReceipts = [...priorReceipts, noHandReceipt];
        const handoffCard = buildHandMissionHandoffCard({
          cardId: `handoff-${idFn()}`,
          graphId: context.graphId,
          runId: context.runId,
          nodeId: context.nodeId,
          ...(triggerEvent ? { triggerEvent } : {}),
          attempts: attemptReceipts.length,
          maxRetries,
          failureClass: 'no_capable_hand',
          reason: `no capable hand instance available for [${requirements}]`,
          attemptReceipts,
          createdAt,
        });
        return {
          ok: true,
          outcome: 'needs-human',
          result: {
            status: 'needs-human',
            attempt,
            maxRetries,
            receipt: noHandReceipt,
            attemptReceipts,
            handoffCard,
            ...(triggerEvent ? { triggerEvent } : {}),
          },
          evidence: {
            attempt,
            failureClass: 'no_capable_hand',
            handoffCardId: handoffCard.cardId,
            receiptSha256: handoffCard.receiptSha256,
          },
        };
      }
      instanceId = selected.instanceId;
    }

    const request: HandMissionTurnRequest = {
      graphId: context.graphId,
      runId: context.runId,
      nodeId: context.nodeId,
      attempt,
      maxRetries,
      task,
      ...(runtime !== undefined ? { runtime } : {}),
      ...(verb !== undefined ? { verb } : {}),
      requiredCapabilities,
      instanceId,
      ...(triggerEvent ? { triggerEvent } : {}),
      ...(budget ? { budget } : {}),
      ...(permissions ? { permissions } : {}),
      ...(lastPrior ? {
        priorFailure: {
          attempt: lastPrior.attempt,
          failureClass: lastPrior.failureClass ?? 'protocol',
          reason: lastPrior.errors[0] ?? lastPrior.summary ?? lastPrior.status,
          missionId: lastPrior.missionId,
          turnId: lastPrior.turnId,
        },
      } : {}),
    };

    let judgment: HandTurnReceiptJudgment;
    try {
      const response = await options.driver.executeTurn(request, context.signal);
      judgment = judgeHandTurnReceipt(response, attempt, instanceId);
    } catch (cause) {
      const rawMessage = cause instanceof Error ? cause.message : String(cause);
      const safeError = sanitizeText(rawMessage);
      const missionId = `failed-${idFn()}`;
      const turnId = `turn-${attempt}`;
      const crashReceipt: HandMissionAttemptReceipt = {
        attempt,
        missionId,
        turnId,
        instanceId,
        status: 'failed',
        disposition: 'broken',
        failureClass: 'crash',
        eventCount: 0,
        lastEventType: 'none',
        verified: false,
        receiptSha256: sha256Json({ attempt, missionId, turnId, instanceId, error: safeError }),
        artifactRefs: [],
        errors: [safeError],
      };
      judgment = {
        verdict: 'retryable-failure',
        retryable: true,
        reason: `hand mission driver threw: ${safeError}`,
        receipt: crashReceipt,
      };
    }

    const attemptReceipts = [...priorReceipts, judgment.receipt];

    if (judgment.verdict === 'done') {
      return {
        ok: true,
        outcome: 'done',
        result: {
          status: 'done',
          attempt,
          maxRetries,
          receipt: judgment.receipt,
          attemptReceipts,
          ...(triggerEvent ? { triggerEvent } : {}),
        },
        evidence: {
          missionId: judgment.receipt.missionId,
          turnId: judgment.receipt.turnId,
          instanceId: judgment.receipt.instanceId,
          attempt,
          verified: judgment.receipt.verified,
          receiptSha256: judgment.receipt.receiptSha256,
        },
      };
    }

    if (judgment.verdict === 'usage_limit') {
      const handoffCard = buildHandMissionHandoffCard({
        cardId: `handoff-${idFn()}`,
        graphId: context.graphId,
        runId: context.runId,
        nodeId: context.nodeId,
        ...(triggerEvent ? { triggerEvent } : {}),
        attempts: attemptReceipts.length,
        maxRetries,
        failureClass: 'usage_limit',
        reason: judgment.reason,
        attemptReceipts,
        createdAt: nowFn().toISOString(),
      });
      return {
        ok: true,
        outcome: 'usage_limit',
        result: {
          status: 'usage_limit',
          attempt,
          maxRetries,
          receipt: judgment.receipt,
          attemptReceipts,
          ...(judgment.receipt.resetAt ? { resetAt: judgment.receipt.resetAt } : {}),
          handoffCard,
          ...(triggerEvent ? { triggerEvent } : {}),
        },
        evidence: {
          missionId: judgment.receipt.missionId,
          turnId: judgment.receipt.turnId,
          instanceId: judgment.receipt.instanceId,
          attempt,
          failureClass: 'usage_limit',
          ...(judgment.receipt.resetAt ? { resetAt: judgment.receipt.resetAt } : {}),
          receiptSha256: judgment.receipt.receiptSha256,
        },
      };
    }

    if (judgment.retryable && attempt <= maxRetries) {
      return {
        ok: true,
        outcome: 'retry',
        result: {
          status: 'retry',
          attempt,
          maxRetries,
          receipt: judgment.receipt,
          attemptReceipts,
          ...(triggerEvent ? { triggerEvent } : {}),
        },
        evidence: {
          missionId: judgment.receipt.missionId,
          turnId: judgment.receipt.turnId,
          instanceId: judgment.receipt.instanceId,
          attempt,
          maxRetries,
          failureClass: judgment.receipt.failureClass ?? 'protocol',
          receiptSha256: judgment.receipt.receiptSha256,
        },
      };
    }

    const handoffCard = buildHandMissionHandoffCard({
      cardId: `handoff-${idFn()}`,
      graphId: context.graphId,
      runId: context.runId,
      nodeId: context.nodeId,
      ...(triggerEvent ? { triggerEvent } : {}),
      attempts: attemptReceipts.length,
      maxRetries,
      failureClass: judgment.receipt.failureClass ?? 'protocol',
      reason: judgment.reason,
      attemptReceipts,
      createdAt: nowFn().toISOString(),
    });
    return {
      ok: true,
      outcome: 'needs-human',
      result: {
        status: 'needs-human',
        attempt,
        maxRetries,
        receipt: judgment.receipt,
        attemptReceipts,
        handoffCard,
        ...(triggerEvent ? { triggerEvent } : {}),
      },
      evidence: {
        missionId: judgment.receipt.missionId,
        turnId: judgment.receipt.turnId,
        instanceId: judgment.receipt.instanceId,
        attempt,
        maxRetries,
        failureClass: handoffCard.failureClass,
        handoffCardId: handoffCard.cardId,
        receiptSha256: handoffCard.receiptSha256,
      },
    };
  };
}

function resolveUpstreamHandoffCard(
  context: InProcessHandlerContext,
  sourceNode?: string,
): HandMissionHandoffCard | undefined {
  const rawInput = asRecord(context.nodeInput !== undefined ? context.nodeInput : context.input);
  const explicit = asRecord(rawInput?.handoffCard);
  if (explicit && typeof explicit.cardId === 'string' && typeof explicit.receiptSha256 === 'string') {
    return explicit as unknown as HandMissionHandoffCard;
  }
  const candidates = sourceNode
    ? [context.outputs[sourceNode]]
    : Object.values(context.outputs).reverse();
  for (const output of candidates) {
    const parsed = typeof output === 'string'
      ? (() => { try { return JSON.parse(output) as unknown; } catch { return undefined; } })()
      : output;
    const result = asRecord(asRecord(parsed)?.result);
    const card = asRecord(result?.handoffCard);
    if (card && typeof card.cardId === 'string' && typeof card.receiptSha256 === 'string') {
      return card as unknown as HandMissionHandoffCard;
    }
  }
  return undefined;
}

/**
 * Provider for `hand.handoff@1`: persists and/or raises a HITL handoff card with
 * secret-redacted failure evidence and returns a verifiable handoff card receipt.
 */
export function createHandHandoffCapabilityProvider(
  options: Pick<HandMissionCapabilityOptions, 'handoffDir' | 'ledger' | 'onHandoffCard'> = {},
): GraphCapabilityProvider {
  return async (context) => {
    const raw = asRecord(context.nodeInput !== undefined ? context.nodeInput : context.input) ?? {};
    const sourceNode = typeof raw.sourceNode === 'string' && raw.sourceNode.trim() ? raw.sourceNode.trim() : undefined;
    const upstream = resolveUpstreamHandoffCard(context, sourceNode);
    if (!upstream) {
      return { ok: false, outcome: 'failed', error: 'hand.handoff@1 requires an upstream handoffCard' };
    }
    const card: HandMissionHandoffCard = {
      ...upstream,
      reason: sanitizeText(typeof raw.summary === 'string' && raw.summary.trim()
        ? `${raw.summary.trim()} — ${upstream.reason}`
        : upstream.reason),
    };
    const { receiptSha256: _prev, ...cardBody } = card;
    const safeCard: HandMissionHandoffCard = {
      ...cardBody,
      receiptSha256: sha256Json(cardBody),
    };

    let receiptPath: string | undefined;
    if (options.handoffDir) {
      mkdirSync(options.handoffDir, { recursive: true, mode: 0o700 });
      receiptPath = join(options.handoffDir, `${safeCard.cardId}.json`);
      writeFileSync(receiptPath, `${JSON.stringify(safeCard, null, 2)}\n`, { mode: 0o600 });
    }

    let decision: DecisionEntry | undefined;
    if (options.ledger) {
      decision = options.ledger.raise({
        title: `${safeCard.graphId} — 손 미션 인계 (${safeCard.failureClass})`,
        category: 'scope',
        scqa: {
          s: `${safeCard.graphId} / ${safeCard.runId} 손 노드(${safeCard.nodeId})가 ${safeCard.attempts}회 시도 후 사람 판단을 요청한다.`,
          c: safeCard.reason,
        },
        options: [
          { key: 'a', label: '인계 확인 · 재실행', consequence: '원인을 해소하고 손 미션을 다시 시작한다' },
          { key: 'b', label: '중단 · 직접 처리', consequence: '자동 재시도를 멈추고 사람이 이어받는다' },
        ],
        recommendation: { skipped: true, reason: '사람 판단' },
        raisedBy: { agent: 'graph-runner' },
        refs: [
          `hand-handoff:${safeCard.cardId}`,
          `receipt:${safeCard.receiptSha256}`,
          ...safeCard.evidenceRefs,
        ],
      });
    }

    if (options.onHandoffCard) {
      await options.onHandoffCard(safeCard, context);
    }

    return {
      ok: true,
      outcome: 'done',
      result: {
        delivered: true,
        card: safeCard,
        receiptSha256: safeCard.receiptSha256,
        ...(receiptPath ? { receiptPath } : {}),
        ...(decision ? { decisionId: decision.id } : {}),
      },
      evidence: {
        cardId: safeCard.cardId,
        receiptSha256: safeCard.receiptSha256,
        attempts: safeCard.attempts,
        failureClass: safeCard.failureClass,
        ...(receiptPath ? { receiptPath } : {}),
        ...(decision ? { decisionId: decision.id } : {}),
      },
    };
  };
}

/** Register `hand.turn@1` and `hand.handoff@1` onto an existing capability registry. */
export function registerHandMissionCapabilities(
  base: GraphCapabilityRegistry,
  options: HandMissionCapabilityOptions,
): GraphCapabilityRegistry {
  let registry = registerGraphCapabilityContract(base, HAND_TURN_CONTRACT);
  registry = registerGraphCapabilityContract(registry, HAND_HANDOFF_CONTRACT);
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'hand-mission-turn',
    provides: [HAND_TURN_CONTRACT.id],
    tier: 'free',
    invoke: createHandTurnCapabilityProvider(options),
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'hand-mission-handoff',
    provides: [HAND_HANDOFF_CONTRACT.id],
    tier: 'free',
    invoke: createHandHandoffCapabilityProvider(options),
  });
  return registry;
}

/** Build a standalone `GraphCapabilityRegistry` with `hand.turn@1` and `hand.handoff@1`. */
export function createHandMissionCapabilityRegistry(
  options: HandMissionCapabilityOptions,
): GraphCapabilityRegistry {
  return registerHandMissionCapabilities(emptyGraphCapabilityRegistry(), options);
}
