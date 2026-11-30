// kit/incident read-failure — LOOP-READ-INCIDENT (대표 11-30 13:5x «처방 추천대로»): a loop agent that cannot read its subject
// raises an INCIDENT (owner GUARDIAN · related TC · AUD · one context-bus line), never a question to OP.
//
// S: 11-30 COS mailed OP a `request` «대상 잃음 — 다시 붙을 곳을 알려 달라» (#232684) and waited 21 min; the mail said «?» because
//    the mail-queue kind's queue/depth readers turned the exception into null.
// C: subject-lost was the generic shell's only escalation that went to the L0 as a question. A read failure is an infra fault:
//    the L0 cannot answer it, the resource guardian can fix it.
// Q: how does every loop agent hand a read failure to the one seat that fixes it, with the exception text, without new mail
//    for every tick it keeps failing?
// A: the shared shell (runtime.ts noteSubject) calls `raiseReadFailure`: key = agent ⊕ cause signature, so the same cause on a
//    later tick merges into the same incident (kit/incident raise · merge count) · the first readable tick `closeReadFailure`s it.
//    Owner · relates · severity · bus space = graphs/policies/loop-read-incident.yaml.
//
// 세 얼굴: 관측 = `<stateRoot>/cases/incident.jsonl` (subject-lost:<agent>:<sig>) ⊕ the bus line (refs incident:<key>) ⊕ the
//          agent's own `subject-lost` case / 판단 근거 = loop-read-incident.yaml / 수복과 인계 = the kit/incident ladder (owner →
//          coordinator → eln OP → 대표 on the severity clock) · closed by the agent itself when it reads again.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const READ_INCIDENT_POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/loop-read-incident.yaml');

export interface ReadIncidentPolicy {
  readonly owner: string;
  readonly ownerWhenSelf: string;
  readonly relates: readonly string[];
  readonly severity: string;
  readonly busSpace: string;
}
/** Used field by field when the YAML is missing or a field is malformed — never OP (the point of this module). */
export const READ_INCIDENT_DEFAULTS: ReadIncidentPolicy = { owner: 'GUARDIAN', ownerWhenSelf: 'TC', relates: ['TC', 'AUD'], severity: 'P1', busSpace: 'OP' };

const SEAT = /^[A-Z][A-Z0-9._-]{0,63}$/u;
const seat = (v: unknown): string | null => (typeof v === 'string' && SEAT.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null);

export function readIncidentPolicyFrom(raw: unknown): ReadIncidentPolicy {
  const y = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = READ_INCIDENT_DEFAULTS;
  const relates = Array.isArray(y.relates) ? y.relates.map(seat).filter((x): x is string => x !== null) : null;
  return {
    owner: seat(y.owner) ?? d.owner,
    ownerWhenSelf: seat(y.owner_when_self) ?? d.ownerWhenSelf,
    relates: relates && relates.length ? relates : d.relates,
    severity: typeof y.severity === 'string' && /^P\d$/u.test(y.severity) ? y.severity : d.severity,
    busSpace: seat(y.bus_space) ?? d.busSpace,
  };
}

let cached: ReadIncidentPolicy | null = null;
export function loadReadIncidentPolicy(path = READ_INCIDENT_POLICY_PATH): ReadIncidentPolicy {
  if (path === READ_INCIDENT_POLICY_PATH && cached) return cached;
  let p: ReadIncidentPolicy;
  try { p = readIncidentPolicyFrom(parse(readFileSync(path, 'utf8'))); } catch { p = READ_INCIDENT_DEFAULTS; }
  if (path === READ_INCIDENT_POLICY_PATH) cached = p;
  return p;
}

/** The owner of `address`'s read failure (the owner's own failure goes to owner_when_self). */
export const readFailureOwner = (p: ReadIncidentPolicy, address: string): string =>
  (address.trim().toUpperCase() === p.owner ? p.ownerWhenSelf : p.owner);

/**
 * The exception as one line: the message's first line ⊕ the first stack frame inside the repo (`src/…:line`) — the text
 * that goes into the incident body instead of «?». Not an Error → its string.
 */
export function errorLine(e: unknown): string {
  if (!(e instanceof Error)) return String(e).split('\n')[0]!.trim().slice(0, 200) || 'unknown error';
  const first = `${e.name && e.name !== 'Error' ? `${e.name}: ` : ''}${(e.message || '').split('\n')[0]!.trim()}`.slice(0, 200) || e.name || 'Error';
  const at = (e.stack ?? '').split('\n').slice(1).map(l => /((?:src|bin|scripts)\/[^\s():]+):(\d+)/u.exec(l)).find(m => m !== null);
  return at ? `${first} @ ${at[1]}:${at[2]}` : first;
}

/** The cause signature: the same cause (ids · counts · times stripped) → the same 8 hex — the incident merge key. */
export function causeSignature(why: string): string {
  const norm = why.toLowerCase().replace(/\d+/gu, '#').replace(/\s+/gu, ' ').trim().slice(0, 240);
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) { h ^= norm.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

export const readFailureKey = (agentId: string, why: string): string => `subject-lost:${agentId}:${causeSignature(why)}`;

/** The one context-bus line (opened or closed) — refs name the owner and the related seats, the incident key threads it;
 *  the bus dedupe key carries the outage start (`since`) so a later outage with the same cause gets its own pair of lines. */
export function readFailureBusLine(p: ReadIncidentPolicy, input: { agent: string; owner: string; key: string; since: string; state: 'opened' | 'resolved'; why: string; ticks?: number }): { body: string; refs: string[]; key: string } {
  const head = input.state === 'opened'
    ? `[사건 ${input.key} · ${p.severity} · 주인 ${input.owner}] ${input.agent} 읽기 실패 ${input.ticks ?? '?'}틱 — ${input.why.slice(0, 300)}`
    : `[사건 ${input.key} 닫힘] ${input.agent} 다시 읽는다 — ${input.why.slice(0, 200)}`;
  return { body: `${head} · 관계 ${p.relates.join('·')} · OP 질문 아님`, refs: [`incident:${input.key}`, `seat:${input.owner}`, ...p.relates.map(r => `seat:${r}`), `loop:${input.agent}`], key: `${input.key}:${input.since}:${input.state}` };
}
