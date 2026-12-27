// ELAN-IMMUNE-HITL-BUNDLE (ELAN-HEMATO-IMMUNE §4.4 · ③' 안 되면 HITL ⊕ 정보).
// Observation: unresolved immunity ③' cases (human boundary, 2x failed 1st-aid, 3-stage antibody exhaustion, ownerless).
// Judgment: recall hitl-answer memory first; if present and fresh, close autonomously without human intervention.
//           Otherwise apply first-line exclusion (for login-expired) and route exactly one hitl-bundle@1 to COS (0 to OP).
// Recovery: human answer records a hitl-answer row in immune memory so the next recurrence closes without HITL.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agentHome } from '../../loop-agent/memory.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { moveCase, openCase, readCases } from '../case-ledger/index.js';
import { ledgerPath, recordMemory } from './memory-ledger.js';
import { signatureKey, type AntigenSignature, type Evidence, type MemoryRow, type TreatmentGrade } from './types.js';

export const HITL_BUNDLE_SCHEMA = 'hitl-bundle@1';
export const HITL_CASE_DOMAIN = 'immune-hitl';
export const HITL_ROUTE = 'COS';

const ALLOWED_ACTORS = new Set(['OP', 'CEO', 'COS', 'HUMAN', 'OWNER']);

export type HitlReason =
  | 'human-boundary'
  | 'treatment-failed-twice'
  | 'antibody-maturity-exhausted'
  | 'ownerless';

export interface HitlAttempt {
  action: string;
  target: string;
  outcome: 'success' | 'failure' | 'undo' | 'excluded';
  undo: string;
  at: string;
}

export interface HitlQuestion {
  prompt: string;
  choices: string[];
  defaultChoice: string;
  dueAt: string;
}

export interface HitlNextAction {
  action: string;
  nextGrade: TreatmentGrade;
}

export interface HitlBundleV1 {
  schema: typeof HITL_BUNDLE_SCHEMA;
  id: string;
  signature: AntigenSignature;
  key: string;
  reason: HitlReason;
  evidence: Evidence[];
  why: string;
  attempts: HitlAttempt[];
  memoryHistory: MemoryRow[];
  question: HitlQuestion;
  onChoice: Record<string, HitlNextAction>;
  route: typeof HITL_ROUTE;
  createdAt: string;
}

export interface AssignmentExclusion {
  target: string;
  key: string;
  antigen: string;
  cause: string;
  excludedAt: string;
  undo: string;
}

export interface ResolveImmuneHitlInput {
  stateRoot: string;
  signature: AntigenSignature;
  reason: HitlReason;
  why: string;
  evidence: readonly Evidence[];
  attempts?: readonly HitlAttempt[];
  question?: Partial<HitlQuestion>;
  onChoice?: Record<string, HitlNextAction>;
  now?: string;
  incidentId?: string;
  maxAnswerAgeMs?: number;
}

export type ResolveImmuneHitlResult =
  | {
      ok: true;
      status: 'hitl-routed';
      key: string;
      bundle: HitlBundleV1;
      fresh: boolean;
      mailId: string;
      excludedTargets: string[];
      cosDelivered: number;
      opContacted: 0;
    }
  | {
      ok: true;
      status: 'closed-without-hitl';
      key: string;
      excludedTargets: string[];
      cosDelivered: 0;
      opContacted: 0;
      answerRow: MemoryRow;
      appliedAction: string;
    }
  | {
      ok: false;
      status: 'refused';
      reason: string;
      excludedTargets: string[];
      cosDelivered: 0;
      opContacted: 0;
    };

export interface AnswerHitlBundleInput {
  stateRoot: string;
  bundleId: string;
  choice: string;
  actor: string;
  at?: string;
  promoteToAuto?: boolean;
}

export type AnswerHitlBundleResult =
  | {
      ok: true;
      bundleId: string;
      key: string;
      choice: string;
      actor: string;
      answerRow: MemoryRow;
    }
  | {
      ok: false;
      reason: string;
    };

function readMemorySafe(stateRoot: string): { ok: true; rows: MemoryRow[] } | { ok: false; error: string } {
  const path = ledgerPath(stateRoot);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, rows: [] };
    return { ok: false, error: `Could not read immune memory ledger: ${err instanceof Error ? err.message : String(err)}` };
  }
  const rows: MemoryRow[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line) as MemoryRow);
    } catch (err) {
      return { ok: false, error: `Could not parse immune memory ledger row: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  return { ok: true, rows };
}

function exclusionsPath(stateRoot: string): string {
  return join(agentHome(stateRoot, 'guardian'), 'immune', 'assignment-exclusions.json');
}

export function readAssignmentExclusions(stateRoot: string): AssignmentExclusion[] {
  const path = exclusionsPath(stateRoot);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as AssignmentExclusion[]) : [];
  } catch {
    return [];
  }
}

export function isAssignmentExcluded(stateRoot: string, target: string): boolean {
  return readAssignmentExclusions(stateRoot).some(e => e.target === target);
}

function recordAssignmentExclusion(stateRoot: string, signature: AntigenSignature, now: string): AssignmentExclusion {
  const path = exclusionsPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const existing = readAssignmentExclusions(stateRoot);
  const key = signatureKey(signature);
  const entry: AssignmentExclusion = {
    target: signature.target,
    key,
    antigen: signature.antigen,
    cause: signature.cause,
    excludedAt: now,
    undo: 'restore-assignment',
  };
  const next = [...existing.filter(e => !(e.target === signature.target && e.key === key)), entry];
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return entry;
}

/** Find the latest valid, non-stale hitl-answer row for the given signature. */
export function recallHitlAnswer(
  signature: AntigenSignature,
  rows: readonly MemoryRow[],
  nowMs: number,
  maxAnswerAgeMs?: number,
): MemoryRow | null {
  const key = signatureKey(signature);
  const candidates = rows.filter(r => r.kind === 'hitl-answer' && r.key === key);
  for (let i = candidates.length - 1; i >= 0; i--) {
    const row = candidates[i]!;
    const atMs = Date.parse(row.at);
    const choice = typeof row.body.choice === 'string' ? row.body.choice.trim() : '';
    if (!Number.isFinite(atMs) || atMs > nowMs || !choice) continue;
    if (maxAnswerAgeMs !== undefined && nowMs - atMs > maxAnswerAgeMs) continue;
    return row;
  }
  return null;
}

function validateSignature(sig: AntigenSignature | undefined): string | null {
  if (!sig || typeof sig !== 'object') return 'Missing antigen signature';
  if (!sig.zone?.trim() || !sig.antigen?.trim() || !sig.cause?.trim() || !sig.target?.trim()) {
    return 'Incomplete antigen signature (zone, antigen, cause, target required)';
  }
  return null;
}

function defaultQuestion(signature: AntigenSignature, nowMs: number, override?: Partial<HitlQuestion>): HitlQuestion {
  const dueAt = override?.dueAt?.trim() || new Date(nowMs + 24 * 60 * 60_000).toISOString();
  const isLogin = signature.antigen === 'login-expired';
  const choices = override?.choices?.length
    ? [...override.choices]
    : isLogin
      ? ['relogin-and-restore', 'keep-excluded', 'retire-target']
      : ['approve-auto', 'keep-manual', 'dismiss'];
  const defaultChoice = override?.defaultChoice?.trim() || choices[0]!;
  const prompt =
    override?.prompt?.trim() ||
    (isLogin
      ? `Login expired for ${signature.target} (${signature.cause}); re-authenticate and restore assignment or keep excluded?`
      : `Unresolved ${signatureKey(signature)} on ${signature.target}; choose next action?`);
  return { prompt, choices, defaultChoice, dueAt };
}

function defaultOnChoice(signature: AntigenSignature, choices: readonly string[], override?: Record<string, HitlNextAction>): Record<string, HitlNextAction> {
  if (override && Object.keys(override).length > 0) return { ...override };
  const out: Record<string, HitlNextAction> = {};
  for (const c of choices) {
    if (c === 'relogin-and-restore') out[c] = { action: 'relogin-and-restore', nextGrade: 'auto' };
    else if (c === 'keep-excluded') out[c] = { action: 'exclude-assignment', nextGrade: 'auto' };
    else if (c === 'retire-target') out[c] = { action: 'retire-target', nextGrade: 'auto' };
    else if (c === 'approve-auto') out[c] = { action: 'apply-learned-treatment', nextGrade: 'auto' };
    else out[c] = { action: c, nextGrade: 'owner-confirm' };
  }
  if (signature.antigen === 'login-expired' && !out['keep-excluded']) {
    out['keep-excluded'] = { action: 'exclude-assignment', nextGrade: 'auto' };
  }
  return out;
}

function oneLineReason(reason: string): string {
  return reason.replace(/[\r\n]+/g, ' ').trim();
}

export function resolveImmuneHitl(input: ResolveImmuneHitlInput): ResolveImmuneHitlResult {
  const refuse = (reason: string): ResolveImmuneHitlResult => ({
    ok: false,
    status: 'refused',
    reason: oneLineReason(reason),
    excludedTargets: [],
    cosDelivered: 0,
    opContacted: 0,
  });

  if (!input.stateRoot?.trim()) return refuse('Missing stateRoot');
  const sigErr = validateSignature(input.signature);
  if (sigErr) return refuse(sigErr);
  if (!input.why?.trim()) return refuse('Missing cognitive why');
  if (!Array.isArray(input.evidence) || input.evidence.length === 0) return refuse('Missing observation evidence');

  const now = input.now?.trim() || new Date().toISOString();
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return refuse(`Invalid timestamp: ${now}`);

  const mem = readMemorySafe(input.stateRoot);
  if (!mem.ok) return refuse(mem.error);

  const key = signatureKey(input.signature);
  const priorAnswer = recallHitlAnswer(input.signature, mem.rows, nowMs, input.maxAnswerAgeMs);
  if (priorAnswer) {
    const appliedAction = typeof priorAnswer.body.action === 'string' && priorAnswer.body.action.trim()
      ? priorAnswer.body.action
      : 'apply-hitl-choice';
    if (input.signature.antigen === 'login-expired' || appliedAction === 'exclude-assignment') {
      recordAssignmentExclusion(input.stateRoot, input.signature, now);
    }
    const existingOpen = readCases(input.stateRoot, HITL_CASE_DOMAIN).filter(
      c => c.state !== 'resolved' && c.meta.key === key,
    );
    for (const c of existingOpen) {
      moveCase(
        input.stateRoot,
        HITL_CASE_DOMAIN,
        c.id,
        'resolved',
        { by: 'IMMUNE-HELPER-T', why: `Closed autonomously from hitl-answer (${String(priorAnswer.body.choice)})`, meta: { appliedAction } },
        new Date(nowMs),
      );
    }
    return {
      ok: true,
      status: 'closed-without-hitl',
      key,
      excludedTargets: isAssignmentExcluded(input.stateRoot, input.signature.target) ? [input.signature.target] : [],
      cosDelivered: 0,
      opContacted: 0,
      answerRow: priorAnswer,
      appliedAction,
    };
  }

  const attempts: HitlAttempt[] = [...(input.attempts ?? [])];
  const excludedTargets: string[] = [];
  if (input.signature.antigen === 'login-expired' || input.reason === 'human-boundary') {
    recordAssignmentExclusion(input.stateRoot, input.signature, now);
    excludedTargets.push(input.signature.target);
    if (!attempts.some(a => a.action === 'exclude-assignment' && a.target === input.signature.target)) {
      attempts.unshift({
        action: 'exclude-assignment',
        target: input.signature.target,
        outcome: 'excluded',
        undo: 'restore-assignment',
        at: now,
      });
    }
  }

  const memoryHistory = mem.rows.filter(r => r.key === key);
  const incidentSeed = input.incidentId?.trim() || `${key}:${input.signature.target}`;
  const hash = createHash('sha256').update(`${key}\n${incidentSeed}`).digest('hex').slice(0, 12);
  const bundleId = `hitl-${hash}`;
  const question = defaultQuestion(input.signature, nowMs, input.question);
  const onChoice = defaultOnChoice(input.signature, question.choices, input.onChoice);

  const bundle: HitlBundleV1 = {
    schema: HITL_BUNDLE_SCHEMA,
    id: bundleId,
    signature: { ...input.signature },
    key,
    reason: input.reason,
    evidence: input.evidence.map(e => ({ ...e })),
    why: input.why.trim(),
    attempts,
    memoryHistory,
    question,
    onChoice,
    route: HITL_ROUTE,
    createdAt: now,
  };

  const provenanceKey = `hitl-bundle:${key}:${incidentSeed}`;
  let mailId = '';
  let fresh = false;
  let store: ReturnType<typeof openMsgStore> | null = null;
  try {
    store = openMsgStore(join(input.stateRoot, 'msg/messages.db'));
    const delivered = appendOnce(store, provenanceKey, () => ({
      from: 'IMMUNE-HELPER-T',
      to: HITL_ROUTE,
      intent: 'request',
      needsAck: true,
      refs: [`immune:${key}`, `bundle:${bundleId}`],
      body: JSON.stringify(bundle),
    }));
    mailId = String(delivered.mail.id);
    fresh = delivered.fresh;
  } catch (err) {
    return refuse(`Could not deliver HITL bundle to COS: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    store?.close();
  }

  openCase(
    input.stateRoot,
    {
      domain: HITL_CASE_DOMAIN,
      id: bundleId,
      subject: `HITL ${key} (${input.signature.target})`,
      owner: HITL_ROUTE,
      slaMin: 60,
      by: 'IMMUNE-HELPER-T',
      why: input.why.trim(),
      refs: [`mail:${mailId}`],
      meta: { key, bundle },
    },
    new Date(nowMs),
  );

  return {
    ok: true,
    status: 'hitl-routed',
    key,
    bundle,
    fresh,
    mailId,
    excludedTargets,
    cosDelivered: fresh ? 1 : 0,
    opContacted: 0,
  };
}

export function answerHitlBundle(input: AnswerHitlBundleInput): AnswerHitlBundleResult {
  const refuse = (reason: string): AnswerHitlBundleResult => ({ ok: false, reason: oneLineReason(reason) });

  if (!input.stateRoot?.trim()) return refuse('Missing stateRoot');
  const bundleId = input.bundleId?.trim() ?? '';
  if (!bundleId) return refuse('Missing bundle id');
  const choice = input.choice?.trim() ?? '';
  if (!choice) return refuse('Missing human answer choice');
  const actor = input.actor?.trim() ?? '';
  if (!actor || !ALLOWED_ACTORS.has(actor.toUpperCase())) {
    return refuse(`Unauthorized actor: ${actor || 'empty'}`);
  }

  const at = input.at?.trim() || new Date().toISOString();
  if (!Number.isFinite(Date.parse(at))) return refuse(`Invalid timestamp: ${at}`);

  let cases: ReturnType<typeof readCases>;
  try {
    cases = readCases(input.stateRoot, HITL_CASE_DOMAIN);
  } catch (err) {
    return refuse(`Could not read HITL case ledger: ${err instanceof Error ? err.message : String(err)}`);
  }

  const targetCase = cases.find(c => c.id === bundleId);
  const bundle = targetCase?.meta.bundle as HitlBundleV1 | undefined;
  if (!targetCase || !bundle || bundle.schema !== HITL_BUNDLE_SCHEMA) {
    return refuse(`Bundle not found: ${bundleId}`);
  }

  if (bundle.question.choices.length > 0 && !bundle.question.choices.includes(choice)) {
    return refuse(`Invalid choice ${choice} for bundle ${bundleId}`);
  }

  const mem = readMemorySafe(input.stateRoot);
  if (!mem.ok) return refuse(mem.error);

  const nextAction = bundle.onChoice[choice] ?? {
    action: choice,
    nextGrade: input.promoteToAuto === false ? 'owner-confirm' : 'auto',
  };

  const answerRow: MemoryRow = {
    kind: 'hitl-answer',
    key: bundle.key,
    at,
    body: {
      bundleId,
      signature: bundle.signature,
      choice,
      actor: actor.toUpperCase(),
      action: nextAction.action,
      nextGrade: nextAction.nextGrade,
    },
  };

  recordMemory(answerRow, input.stateRoot);
  moveCase(
    input.stateRoot,
    HITL_CASE_DOMAIN,
    bundleId,
    'resolved',
    { by: actor.toUpperCase(), why: `HITL answered: ${choice}`, meta: { answer: answerRow.body } },
    new Date(Date.parse(at)),
  );

  return {
    ok: true,
    bundleId,
    key: bundle.key,
    choice,
    actor: actor.toUpperCase(),
    answerRow,
  };
}
