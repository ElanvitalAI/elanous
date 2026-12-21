import { normalizeMailDoor } from '../kit/mail-door/index.js';
import { debug } from '../debug/log.js';
import { isMsgVerb, MSG_VERBS, type MsgVerb } from './msg-verbs.js';
import { validateProvenance } from '../provenance/provenance.js';
import type { Provenance } from '../provenance/provenance.js';
import type { MessageEnvelope, MessageOrigin, TaskResultArtifact, TaskResultEnvelope } from './msg-envelope.js';
import { canonicalMessageAddress } from './msg-address.js';

/** Check untrusted input before opening the DB or executing a write. */
/** ELS-ORCH-TASK-ENVELOPE §1 — validate the result envelope (absent reads as absent; any other off-spec shape throws). */
export function validateTaskResult(input: unknown): TaskResultEnvelope | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('result must be an object');
  const record = input as Record<string, unknown>;
  if (record.state !== 'done' && record.state !== 'failed') throw new Error('result.state must be done or failed');
  if (record.artifacts !== undefined && record.artifacts !== null) {
    if (!Array.isArray(record.artifacts)) throw new Error('result.artifacts must be an array');
    for (const item of record.artifacts) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('result.artifacts entries must be objects');
      const artifact = item as Record<string, unknown>;
      if (typeof artifact.path !== 'string' || !artifact.path.trim()) throw new Error('result.artifacts entries need a nonempty path');
      if (typeof artifact.sha !== 'string' || !artifact.sha.trim()) throw new Error('result.artifacts entries need a nonempty sha');
    }
  }
  if (record.summary !== undefined && record.summary !== null && typeof record.summary !== 'string') throw new Error('result.summary must be a string');
  return {
    state: record.state,
    ...(Array.isArray(record.artifacts) ? { artifacts: record.artifacts as TaskResultArtifact[] } : {}),
    ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
  };
}

export function judgeOrderCell(refs: readonly string[], body: string): string | undefined {
  const cell = refs.find(ref => ref.startsWith('cell:'))?.slice(5);
  if (cell) return cell;
  return /\bcell:([\w.-]+)/iu.exec(body)?.[1] ?? /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b/u.exec(body)?.[0];
}

export function validateMessageEnvelope(input: unknown): MessageEnvelope {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('message must be an object');
  const record = input as Record<string, unknown>;
  const fromAddress = canonicalMessageAddress(record.from as string);
  // MSG-FILTERS-RELAX: a sub-seat (`MK/graphics`), pane or session address may send — the reply goes back to that same
  // address. Only ALL and group:* stay refused: they name many readers, not one sender.
  if (fromAddress.startsWith('group:') || fromAddress === '@coordinator') throw new Error('sender must be a seat');
  const from = fromAddress;
  const to = canonicalMessageAddress(record.to as string);
  if (from === 'ALL') throw new Error('ALL cannot send messages');
  if (from.startsWith('group:')) throw new Error('sender must be a seat');
  if (typeof record.body !== 'string' || !record.body.trim()) throw new Error('message body must be nonempty');
  // MSG-FILTERS-RELAX: any kind tag is accepted and stored (trimmed, lowercased); an empty tag is the same as none.
  const kind = record.kind === undefined || record.kind === null ? undefined : String(record.kind).trim().toLowerCase() || undefined;
  const replyTo = record.replyTo;
  if (replyTo !== undefined && (typeof replyTo !== 'number' || !Number.isSafeInteger(replyTo) || replyTo < 1)) {
    throw new Error('replyTo must be a positive integer message ID');
  }
  if (record.expiresAt !== undefined && (typeof record.expiresAt !== 'string' || !Number.isFinite(Date.parse(record.expiresAt)))) throw new Error('expiresAt must be an ISO timestamp');
  if (record.priority !== undefined && (typeof record.priority !== 'number' || !Number.isFinite(record.priority))) throw new Error('priority must be a finite number');
  if (record.supersedes !== undefined && (typeof record.supersedes !== 'number' || !Number.isSafeInteger(record.supersedes) || record.supersedes < 1)) throw new Error('supersedes must be a positive message ID');
  if (record.provenance !== undefined && !validateProvenance(record.provenance)) throw new Error('invalid message provenance');
  // MSG-FILTERS-RELAX: an unknown intent is not a refusal — the ledger column only holds the four canonical intents
  // (schema CHECK), so it is stored as `info` and the caller's word is kept as an `intent:<word>` ref.
  const rawIntent = record.intent === undefined || record.intent === null ? undefined : String(record.intent).trim().toLowerCase() || undefined;
  const intent = rawIntent === undefined || ['request', 'decision', 'info', 'alert'].includes(rawIntent) ? rawIntent : 'info';
  const rawVerb = record.verb === undefined || record.verb === null ? undefined : String(record.verb).trim().toLowerCase() || undefined;
  if (rawVerb !== undefined && !isMsgVerb(rawVerb)) {
    throw new Error(`verb must be one of ${MSG_VERBS.join(', ')}`);
  }
  const verb = rawVerb as MsgVerb | undefined;
  // MSG-FILTERS-RELAX: a single ref or non-string refs are kept as strings; an empty list is the same as none.
  const refs = [
    ...(record.refs === undefined || record.refs === null ? []
      : (Array.isArray(record.refs) ? record.refs : [record.refs]).map(item => String(item)).filter(item => item.trim() !== '')),
    ...(rawIntent !== undefined && rawIntent !== intent ? [`intent:${rawIntent}`] : []),
  ];
  // Index body-only sign requests by cell too, so a later coded retry finds their receipt.
  if (kind === 'request' && refs.includes('act:judge-sign') && !refs.some(ref => ref.startsWith('cell:'))) {
    const cell = judgeOrderCell(refs, record.body);
    if (cell) refs.push(`cell:${cell}`);
  }
  // The merged lead shares a mailbox. Preserve the intended voice before losing the alias.
  if (/^(?:(?:loop|seat):)?judge-butler$/i.test(String(record.to).trim()) && to !== 'JUDGE-BUTLER'
      && !refs.includes('act:judge-sign') && !refs.includes('voice:judge-butler')) refs.push('voice:judge-butler');
  if (record.deadlineAt !== undefined && (typeof record.deadlineAt !== 'string' || !Number.isFinite(Date.parse(record.deadlineAt)))) throw new Error('deadlineAt must be an ISO timestamp');
  if (record.needsAck !== undefined && typeof record.needsAck !== 'boolean') throw new Error('needsAck must be a boolean');
  // MSG-FILTERS-RELAX: no length cap on the completion condition; an empty one is the same as none.
  const doneWhen = typeof record.doneWhen === 'string' && record.doneWhen.trim() ? record.doneWhen.trim() : undefined;
  const crownDirective = record.crownDirective === undefined || record.crownDirective === null ? undefined : String(record.crownDirective).trim() || undefined;
  if (record.origin !== undefined && (typeof record.origin !== 'object' || record.origin === null || Array.isArray(record.origin)
      || !['human', 'agent', 'system', 'tool'].includes((record.origin as { kind?: unknown }).kind as string))) throw new Error('origin.kind must be human, agent, system, or tool');
  // ELS-ORCH-TASK-ENVELOPE §1 — correlation id: one nonempty whitespace-free token; blank is the same as absent.
  const correlationId = record.correlationId === undefined || record.correlationId === null ? undefined : String(record.correlationId).trim() || undefined;
  if (correlationId !== undefined && /\s/.test(correlationId)) throw new Error('correlationId must not contain whitespace');
  const result = validateTaskResult(record.result);
  // CROWN-GOAL-APPLY — one goal line; blank is the same as absent.
  const goal = typeof record.goal === 'string' && record.goal.trim() ? record.goal.replace(/\s+/g, ' ').trim() : undefined;
  const door = normalizeMailDoor(record.door);
  if (record.goal !== undefined && record.goal !== null && typeof record.goal !== 'string') throw new Error('goal must be a string');
  // MSG-FILTERS-RELAX: an unknown field is ignored (and logged), never a refused message.
  const unknownFields = Object.keys(record).filter(key => !['from', 'to', 'body', 'kind', 'replyTo', 'expiresAt', 'priority', 'supersedes', 'provenance', 'intent', 'verb', 'refs', 'deadlineAt', 'doneWhen', 'needsAck', 'crownDirective', 'correlationId', 'result', 'origin', 'goal', 'door'].includes(key));
  if (unknownFields.length > 0) {
    try { debug.log('msg', 'msg.envelope.unknown-fields-ignored', { fields: unknownFields }, { level: 'warn' }); } catch { /* observability is fail-open */ }
  }
  return {
    from, to, body: record.body,
    ...(kind === undefined ? {} : { kind }),
    ...(replyTo === undefined ? {} : { replyTo }),
    ...(record.expiresAt === undefined ? {} : { expiresAt: normalizeExpiry(record.expiresAt as string) }),
    ...(record.priority === undefined ? {} : { priority: record.priority as number }),
    ...(record.supersedes === undefined ? {} : { supersedes: record.supersedes as number }),
    ...(record.provenance === undefined ? {} : { provenance: Object.freeze({ ...(record.provenance as Provenance) }) }),
    ...(intent === undefined ? {} : { intent: intent as MessageEnvelope['intent'] }),
    ...(verb === undefined ? {} : { verb }),
    ...(refs.length === 0 ? {} : { refs }),
    ...(record.deadlineAt === undefined ? {} : { deadlineAt: record.deadlineAt as string }),
    ...(doneWhen === undefined ? {} : { doneWhen }),
    ...(record.needsAck === undefined ? {} : { needsAck: record.needsAck as boolean }),
    ...(crownDirective === undefined ? {} : { crownDirective }),
    ...(correlationId === undefined ? {} : { correlationId }),
    ...(result === undefined ? {} : { result: Object.freeze({ ...result }) }),
    ...(goal === undefined ? {} : { goal }),
    ...(door === undefined ? {} : { door }),
    ...(record.origin === undefined ? {} : { origin: normalizeMessageOrigin(record.origin as Record<string, unknown>, from) }),
  };
}

function normalizeMessageOrigin(value: Record<string, unknown>, sender: string): MessageOrigin {
  const kind = value.kind as MessageOrigin['kind'];
  // MSG-FILTERS-RELAX: seat mail between one operator's seats is not a security boundary — a sender that differs from
  // the real caller is stored, and origin.seat records that caller instead of refusing the message.
  const seat = typeof value.seat === 'string' && value.seat.trim() ? value.seat.trim() : sender;
  // An omitted seat carries the sender, so a reread does not differ.
  // false is a real value (the public type allows it) and must survive a reread, not be dropped.
  return { kind, seat,
    ...(typeof value.delegatedByCrown === 'boolean' ? { delegatedByCrown: value.delegatedByCrown } : {}) };
}

function normalizeExpiry(value: string): string {
  const normalized = new Date(value).toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T/.test(normalized)) throw new Error('expiresAt must be within years 0000 through 9999');
  return normalized;
}
