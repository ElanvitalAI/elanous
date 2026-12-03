/**
 * External agent specification interoperability mapping table (`bus/v1` ↔ A2A · MCP · ACP).
 * Provides lossless field/kind correspondence and round-trip translation helpers for A2A
 * so third-party agents built on external specs can bridge cleanly onto `bus/v1`.
 */
import {
  BUS_V1_CORE_KINDS,
  BUS_V1_SCHEMA_VERSION,
  validateBusV1Envelope,
  type BusV1CoreKind,
  type BusV1Envelope,
} from './contract.js';

export type ExternalProtocol = 'A2A' | 'MCP' | 'ACP';

export interface InteropFieldMapping {
  readonly busV1Field: keyof BusV1Envelope | 'scopeRef.*';
  readonly a2a: string;
  readonly mcp: string;
  readonly acp: string;
  readonly notes: string;
}

export interface InteropKindMapping {
  readonly busV1Kind: BusV1CoreKind;
  readonly sourceVocabulary: 'rfc-section-8' | 'eln-bus' | 'shared';
  readonly a2aConcept: string;
  readonly mcpConcept: string;
  readonly acpConcept: string;
}

export const EXTERNAL_FIELD_MAPPINGS: readonly InteropFieldMapping[] = [
  { busV1Field: 'eventId', a2a: 'task.id / message.messageId', mcp: 'jsonrpc.id / notification.id', acp: 'sessionUpdate.id', notes: 'globally unique event pointer' },
  { busV1Field: 'kind', a2a: 'message.metadata.busKind / task.status.state', mcp: 'method / notification.type', acp: 'update.kind', notes: 'unified bus/v1 vocabulary or x-<ns>.<kind>' },
  { busV1Field: 'fromRole', a2a: 'agentCard.name (loop:<role>)', mcp: 'clientInfo.name', acp: 'participant.role', notes: 'role address only (never PID or raw session)' },
  { busV1Field: 'toRole', a2a: 'targetAgentUrl / recipientRole', mcp: 'serverInfo.name', acp: 'target.role', notes: 'loop:<role>, space:<SPACE>, or broadcast' },
  { busV1Field: 'space', a2a: 'task.contextId namespace', mcp: 'workspace.root / channel', acp: 'session.space', notes: 'context bus partition' },
  { busV1Field: 'scopeRef.*', a2a: 'task.metadata.scopeRef', mcp: 'params._meta.scopeRef', acp: 'session.scopeRef', notes: 'lifeId / runId / cellId / graphRunId pointers' },
  { busV1Field: 'correlationId', a2a: 'task.contextId', mcp: 'params._meta.progressToken', acp: 'sessionId', notes: 'cross-event thread correlation' },
  { busV1Field: 'reply_to', a2a: 'message.referenceTaskIds[0]', mcp: 'params._meta.inReplyTo', acp: 'replyToEventId', notes: 'causal parent event pointer' },
  { busV1Field: 'origin_key', a2a: 'message.metadata.idempotencyKey', mcp: 'params._meta.idempotencyKey', acp: 'idempotencyKey', notes: 'exactly-once delivery key' },
  { busV1Field: 'generation', a2a: 'task.metadata.generation', mcp: 'params._meta.revision', acp: 'epoch', notes: 'monotonic fence rejecting stale replies' },
  { busV1Field: 'deadline', a2a: 'task.metadata.deadline', mcp: 'params._meta.deadline', acp: 'deadline', notes: 'ISO-8601 expiry timestamp' },
  { busV1Field: 'evidenceRefs', a2a: 'task.artifacts[].uri', mcp: 'resource.uri[]', acp: 'artifactRefs[]', notes: 'pointer URIs only — no inline blobs' },
  { busV1Field: 'boardRef', a2a: 'task.metadata.boardRef', mcp: 'resource.uri (board:*)', acp: 'boardRef', notes: 'canonical board item pointer' },
  { busV1Field: 'decisionRef', a2a: 'task.metadata.decisionRef', mcp: 'resource.uri (decision:*)', acp: 'decisionRef', notes: 'canonical decision ledger pointer' },
];

export const EXTERNAL_KIND_MAPPINGS: readonly InteropKindMapping[] = [
  { busV1Kind: 'ceo-request', sourceVocabulary: 'eln-bus', a2aConcept: 'message/send (role=user · crown-verified)', mcpConcept: 'prompts/get (human-origin)', acpConcept: 'prompt (human-origin)' },
  { busV1Kind: 'decision', sourceVocabulary: 'eln-bus', a2aConcept: 'task.status(completed) + decision artifact URI', mcpConcept: 'notifications/resources/updated (decision:*)', acpConcept: 'decision.commit' },
  { busV1Kind: 'commitment', sourceVocabulary: 'eln-bus', a2aConcept: 'task.status(working) + SLA deadline metadata', mcpConcept: 'notifications/progress (commitment)', acpConcept: 'plan.commit' },
  { busV1Kind: 'status', sourceVocabulary: 'eln-bus', a2aConcept: 'TaskStatusUpdateEvent', mcpConcept: 'notifications/progress', acpConcept: 'session/update (status)' },
  { busV1Kind: 'handoff', sourceVocabulary: 'shared', a2aConcept: 'task.delegate / agent-to-agent transfer', mcpConcept: 'sampling/createMessage (delegated)', acpConcept: 'session/handoff' },
  { busV1Kind: 'opinion', sourceVocabulary: 'eln-bus', a2aConcept: 'message (advisory · non-binding)', mcpConcept: 'notifications/message (info)', acpConcept: 'session/update (thought)' },
  { busV1Kind: 'consult', sourceVocabulary: 'eln-bus', a2aConcept: 'message/send (input-required)', mcpConcept: 'elicitation/create', acpConcept: 'requestPermission / consult' },
  { busV1Kind: 'request', sourceVocabulary: 'rfc-section-8', a2aConcept: 'tasks/send (new work request)', mcpConcept: 'tools/call', acpConcept: 'session/prompt' },
  { busV1Kind: 'response', sourceVocabulary: 'rfc-section-8', a2aConcept: 'TaskArtifactUpdateEvent / message reply', mcpConcept: 'tools/call result', acpConcept: 'session/prompt result' },
  { busV1Kind: 'objection', sourceVocabulary: 'rfc-section-8', a2aConcept: 'message (metadata.stance=objection)', mcpConcept: 'notifications/message (warning)', acpConcept: 'review/objection' },
  { busV1Kind: 'escalation', sourceVocabulary: 'rfc-section-8', a2aConcept: 'task.status(input-required · escalated)', mcpConcept: 'notifications/message (error · escalate)', acpConcept: 'session/escalate' },
];

export interface A2ATaskMessageWire {
  readonly protocol: 'A2A/1.0';
  readonly messageId: string;
  readonly contextId: string;
  readonly referenceTaskIds: readonly string[];
  readonly artifactUris: readonly string[];
  readonly metadata: {
    readonly busSchema: typeof BUS_V1_SCHEMA_VERSION;
    readonly busKind: string;
    readonly fromRole: string;
    readonly toRole: string;
    readonly space: string;
    readonly scopeRef: BusV1Envelope['scopeRef'];
    readonly idempotencyKey: string;
    readonly generation: number;
    readonly deadline?: string;
    readonly boardRef?: string;
    readonly decisionRef?: string;
    readonly at: string;
  };
}

/** Translate a validated `bus/v1` envelope into an A2A wire message preserving all pointers. */
export function mapBusV1ToA2A(env: BusV1Envelope): A2ATaskMessageWire {
  return {
    protocol: 'A2A/1.0',
    messageId: env.eventId,
    contextId: env.correlationId,
    referenceTaskIds: env.reply_to ? [env.reply_to] : [],
    artifactUris: [...env.evidenceRefs],
    metadata: {
      busSchema: env.schemaVersion,
      busKind: env.kind,
      fromRole: env.fromRole,
      toRole: env.toRole,
      space: env.space,
      scopeRef: { ...env.scopeRef },
      idempotencyKey: env.origin_key,
      generation: env.generation,
      ...(env.deadline ? { deadline: env.deadline } : {}),
      ...(env.boardRef ? { boardRef: env.boardRef } : {}),
      ...(env.decisionRef ? { decisionRef: env.decisionRef } : {}),
      at: env.at,
    },
  };
}

/** Translate an A2A wire message back into a validated `bus/v1` envelope (fail-closed). */
export function mapA2AToBusV1(wire: A2ATaskMessageWire): ReturnType<typeof validateBusV1Envelope> {
  const candidate = {
    schemaVersion: wire.metadata.busSchema,
    eventId: wire.messageId,
    kind: wire.metadata.busKind,
    fromRole: wire.metadata.fromRole,
    toRole: wire.metadata.toRole,
    space: wire.metadata.space,
    scopeRef: wire.metadata.scopeRef,
    correlationId: wire.contextId,
    ...(wire.referenceTaskIds[0] ? { reply_to: wire.referenceTaskIds[0] } : {}),
    origin_key: wire.metadata.idempotencyKey,
    generation: wire.metadata.generation,
    ...(wire.metadata.deadline ? { deadline: wire.metadata.deadline } : {}),
    evidenceRefs: [...wire.artifactUris],
    ...(wire.metadata.boardRef ? { boardRef: wire.metadata.boardRef } : {}),
    ...(wire.metadata.decisionRef ? { decisionRef: wire.metadata.decisionRef } : {}),
    at: wire.metadata.at,
  };
  return validateBusV1Envelope(candidate);
}

/** Verify the external protocol mapping table covers every single unified `bus/v1` core kind. */
export function validateInteropCoverage(): { ok: boolean; missingKinds: readonly string[] } {
  const mapped = new Set(EXTERNAL_KIND_MAPPINGS.map((m) => m.busV1Kind));
  const missingKinds = BUS_V1_CORE_KINDS.filter((k) => !mapped.has(k));
  return { ok: missingKinds.length === 0, missingKinds };
}
