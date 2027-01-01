import { closeSync, copyFileSync, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { readPendingQuestionAnswer, readPendingQuestions, writePendingQuestionAnswer } from '../ask-user-question/pending-questions.js';
import { debug, redactSecretText } from '../debug/log.js';
import { createVersionResolver, type VersionOptions, type Versions } from '../directives/version-at.js';
import { getUserConfig } from '../user-config/reader.js';
import { registeredSeats, resolveSeat } from '../seat-address/seat-address.js';
import { isSeatId } from '../seat-dispatch/seat-questions.js';
import { openMsgStore } from '../msg/msg-store.js';
import { OWNER_QUESTION_CARD_AGENT } from '../browser-shared/owner-question.js';

// CHAIN-CUT-HAND-RAISE-LADDER — the decision shapes live in the leaf decision-types.ts (re-exported here unchanged).
export { HUMAN_DECISION_VIA } from './decision-types.js';
export type { DecisionCategory, DecisionTrack, DecisionOption, Recommendation, HumanDecisionVia, DecisionActor, HumanProof, DecisionEntry, RaiseInput } from './decision-types.js';
import { HUMAN_DECISION_VIA } from './decision-types.js';
import type { DecisionCategory, DecisionOption, Recommendation, HumanDecisionVia, DecisionActor, HumanProof, DecisionEntry, RaiseInput } from './decision-types.js';
export type Seat = 'OP' | 'MK' | 'TC' | 'UX';
export interface SeatDecisionRecord {
  id: string; title: string; decision: string; seat: Seat; delegation: string;
  reporting: 'posthoc'; recordedAt: string;
  /** Present only when the actual decision time is known. */
  decidedAt?: string; versionAtDecision?: Versions; refs?: string[];
}
export type SeatDecisionInput = Pick<SeatDecisionRecord, 'title' | 'decision' | 'seat' | 'delegation' | 'refs'> & { decidedAt?: string };
type Event = { type: 'raised'; entry: DecisionEntry } | { type: 'seat-recorded'; entry: SeatDecisionRecord } | { type: 'options-added'; id: string; at: string; options: DecisionOption[]; by: string } | { type: 'decided'; id: string; at?: string; by: DecisionActor; choice?: string; version?: Versions; note?: string; proof?: HumanProof } | { type: 'withdrawn'; id: string; at: string; reason: string; version: Versions };
export interface DecisionLedgerOptions extends VersionOptions { stateDir?: string; now?: () => Date; resolveVersion?: (at: string) => Versions; writeAnswer?: typeof writePendingQuestionAnswer; postDecisionNotice?: (entry: DecisionEntry, stateDir: string, seat: string) => number;
  /** DECISION-TO-BUS-AUTO — the decided card's pointer onto the HQ context bus (default kit/decision-bus · fail-open · the sweep retries). */
  pointToBus?: (entry: DecisionEntry, stateDir: string, nowMs: number) => void;
  /** Test seam: called after each origin/main version snapshot is built (outside the ledger lock). Absent in production. */
  onVersionSnapshot?: (head: string | null) => void }

/** DECISION-TO-BUS-AUTO: the effect stays here; the bus gets a pointer (AGENT-PLUGIN-GRAPH-WORKFLOW §1a #7). Never throws. */
function pointDecidedToBus(entry: DecisionEntry, stateDir: string, nowMs: number): void {
  try {
    const { pointDecisionToBus } = require('../kit/decision-bus/index.js') as typeof import('../kit/decision-bus/index.js');
    const { BUS_HQ_SPACE } = require('../op-context-bus/spaces.js') as typeof import('../op-context-bus/spaces.js');
    const { BUS_COORDINATOR_SEAT } = require('../op-context-bus/seat-turn.js') as typeof import('../op-context-bus/seat-turn.js');
    pointDecisionToBus(stateDir, entry, BUS_HQ_SPACE, BUS_COORDINATOR_SEAT, nowMs);
  } catch { /* fail-open: the decision-bus sweep posts it on its next tick */ }
}

/** null = the decision resumes no run; otherwise whether the answer file was written (or already matched). */
export type AnswerDelivery = null | { ok: true; questionId: string } | { ok: false; questionId: string; reason: string };
// Synchronous callbacks can re-enter delivery on this process; never wait on our own file lock.
export type DecisionNotice = { status: 'skipped' } | { status: 'sent'; seat: string; messageId: number } | { status: 'failed'; seat: string; reason: string };

function postDecisionNotice(entry: DecisionEntry, stateDir: string, seat: string): number {
  const selected = entry.options.find(option => option.key === entry.choice);
  if (!selected || !entry.choice) throw new Error('recorded choice not found');
  const recommendedWhy = 'option' in entry.recommendation && entry.recommendation.option === entry.choice ? entry.recommendation.why : undefined;
  const rationale = (entry.note ?? recommendedWhy ?? entry.scqa.c).replace(/\s+/g, ' ').trim();
  const body = `**[OP]** 결정 ${entry.id} · ${entry.title} · 선택 ${entry.choice}: ${selected.label} · 근거 ${rationale}`;
  const store = openMsgStore(join(stateDir, 'msg', 'messages.db'));
  try { return store.appendWithProvenance({ from: 'OP', to: seat, kind: 'info', body }, `decision:${entry.id}:${seat}`).id; }
  finally { store.close(); }
}

/** The decision is durable even when delivery fails; retryAnswer(id) only retries delivery. */
export class DecisionAnswerDeliveryError extends Error {
  constructor(readonly decisionId: string, readonly questionId: string) {
    super(`decision ${decisionId} recorded but answer delivery failed for ${questionId}; retry with decisions retry-answer ${decisionId}`);
    this.name = 'DecisionAnswerDeliveryError';
  }
}
const CATEGORIES: readonly string[] = ['secret', 'publish', 'money', 'security', 'scope', 'irreversible', 'other'];
const isDecisionTrack = (value: string): boolean => registeredSeats().some(({ id, alias }) => value === id || value === alias);
const isRegisteredSeat = (value: string): boolean => isSeatId(value) && resolveSeat(value)?.id === value;

function required(value: string, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}
function single(value: string, name: string): string {
  const text = required(value, name);
  if (/[\r\n]/.test(text)) throw new Error(`${name} must be one line`);
  return text;
}
function safe(value: string): string {
  return redactSecretText(value)
    .replace(/\bsk-[a-z0-9-]{16,}\b/gi, '[REDACTED]')
    .replace(/\b(?:gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
    .replace(/\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '[REDACTED]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED]')
    .replace(/\b[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
}
function utc(value: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) throw new Error(`UTC timestamp required: ${value}`);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== value.slice(0, 19)) throw new Error(`UTC timestamp required: ${value}`);
  return parsed.toISOString();
}
/** Does this text fit one SCQA line of a card? */
export function fitsScqa(text: string): boolean {
  return Array.from(text).length <= 240 && text.split(/[.!?。！？]+(?:\s+|$)/).filter(part => part.trim()).length <= 2;
}
function scqaField(value: string, name: string): string {
  const original = required(value, `SCQA ${name}`);
  if (!fitsScqa(original)) throw new Error(`SCQA ${name} exceeds 2 sentences or 240 characters`);
  return safe(original);
}
// REQ-BLOCK-ROUTE-TO-ASKEE (CEO 11-25 19:2x «is this something that should come to me?») — the requirement loop
// (`requirements:<seat>`) may put a card in front of the CEO only when the requirement came from a CEO line (`origin:ceo`)
// and the gap is CEO-only (money · security · secret · irreversible · a declared `gap:policy`), with filled Q/A and a
// recommendation. The sweep of the other automated raisers is a follow-up (listed in the PR).
const CEO_ONLY_CATEGORIES: readonly DecisionCategory[] = ['money', 'security', 'secret', 'irreversible'];

/** Null = may raise · else the refusal reason. */
export function automatedCeoCardRefusal(input: Pick<RaiseInput, 'category' | 'scqa' | 'recommendation' | 'raisedBy' | 'refs'>): string | null {
  const agent = input.raisedBy?.agent ?? '';
  if (!agent.startsWith('requirements:')) return null;
  const refs = input.refs ?? [];
  if (!refs.includes('origin:ceo')) return `${agent}: a requirement raises a CEO card only when it came from a CEO line`;
  const policyGap = input.category === 'scope' && refs.includes('gap:policy');
  if (!CEO_ONLY_CATEGORIES.includes(input.category) && !policyGap) return `${agent}: a CEO card needs a CEO-only category (money · security · secret · irreversible · gap:policy), got ${input.category}`;
  if ('skipped' in input.recommendation) return `${agent}: a CEO card needs a recommendation`;
  if (!input.scqa.q?.trim() || !input.scqa.a?.trim()) return `${agent}: a CEO card needs filled S/C/Q/A`;
  return null;
}

function validate(input: RaiseInput, historical = false): RaiseInput {
  const title = safe(single(input.title, 'title'));
  if (!CATEGORIES.includes(input.category)) throw new Error('invalid category');
  if (!input.raisedBy?.agent) throw new Error('raisedBy.agent is required');
  if (input.raisedBy.track && !isDecisionTrack(input.raisedBy.track)) throw new Error('invalid track');
  if (!historical) {
    const refusal = automatedCeoCardRefusal(input);
    if (refusal) { debug.log('decisions', 'ceo-card-refused', { agent: input.raisedBy.agent, category: input.category, reason: refusal }); throw new Error(`CEO card refused — ${refusal}`); }
  }
  const s = scqaField(input.scqa.s, 's');
  const c = scqaField(input.scqa.c, 'c');
  const q = input.scqa.q?.trim() ? scqaField(input.scqa.q, 'q') : undefined;
  const a = input.scqa.a?.trim() ? scqaField(input.scqa.a, 'a') : undefined;
  if (q && q === c && input.raisedBy.agent !== 'seat-loop') throw new Error('SCQA Q repeats C — leave Q empty');
  if (input.raisedBy.agent === 'seat-loop') {
    if (!q || !a || !input.pendingQuestion?.trim()) throw new Error('seat-loop cards require --q, --a and --pending-question');
    if ('skipped' in input.recommendation && !(['money', 'security', 'secret'].includes(input.category)
      || (['publish', 'irreversible'].includes(input.category)
        && /공개|게시|발행|출시|publish|release/i.test(`${title} ${input.pendingQuestion} ${input.recommendation.reason}`)
        && /되돌릴 수 없|철회 불가|복구 불가|irreversib|cannot (?:undo|retract)/i.test(`${input.pendingQuestion} ${input.recommendation.reason}`)))) {
      throw new Error('seat-loop recommendation may only be skipped for money, security or irreversible publication');
    }
  }
  if (!Array.isArray(input.options) || (input.options.length < 2 && !(historical && input.options.length === 0))) throw new Error('at least two options required');
  const options = input.options.map(o => {
    if (o.reasons !== undefined && (!Array.isArray(o.reasons) || !o.reasons.length || o.reasons.length > 6)) throw new Error('option reasons must be a list of 1..6 chips');
    const reasons = o.reasons?.map(r => { const t = safe(single(r, 'option reason')); if (Array.from(t).length > 40) throw new Error('option reason chip exceeds 40 characters'); return t; });
    const defaultReason = o.defaultReason === undefined ? undefined : (() => { const t = safe(single(o.defaultReason, 'option default reason')); if (Array.from(t).length > 300) throw new Error('option default reason exceeds 300 characters'); return t; })();
    return { key: single(o.key, 'option key'), label: safe(single(o.label, 'option label')), consequence: safe(single(o.consequence, 'option consequence')), ...(reasons ? { reasons } : {}), ...(defaultReason ? { defaultReason } : {}), ...(o.refuses === true ? { refuses: true as const } : {}) };
  });
  if (options.length && options.every(o => o.refuses)) throw new Error('not every option can be the refusal');
  if (options.some(o => !/^[a-z]$/.test(o.key)) || new Set(options.map(o => o.key)).size !== options.length) throw new Error('option keys must be unique lowercase letters');
  const recommendation = 'skipped' in input.recommendation
    ? { skipped: true as const, reason: safe(single(input.recommendation.reason, 'skip reason')) }
    : { option: input.recommendation.option, why: safe(single(input.recommendation.why, 'recommendation why')) };
  if ('option' in recommendation && !options.some(o => o.key === recommendation.option)) throw new Error('recommended option not found');
  const alternative = input.alternative === undefined ? undefined : single(input.alternative, 'alternative');
  if (alternative && !options.some(o => o.key === alternative)) throw new Error('alternative option not found');
  if (alternative && 'option' in recommendation && alternative === recommendation.option) throw new Error('alternative must differ from recommendation');
  if (input.crossCheck?.length && input.crossCheckSkipped !== undefined) throw new Error('cross-check and skipped reason cannot coexist');
  if (input.crossCheck !== undefined && !Array.isArray(input.crossCheck)) throw new Error('cross-check must be a list');
  const crossCheck = input.crossCheck?.map(check => {
    const seat = single(check.seat, 'cross-check seat');
    if (!isRegisteredSeat(seat)) throw new Error('invalid cross-check seat');
    return { seat, at: utc(check.at), note: safe(single(check.note, 'cross-check note')) };
  });
  const crossCheckSkipped = input.crossCheckSkipped === undefined ? undefined : safe(single(input.crossCheckSkipped, 'cross-check skipped reason'));
  const dissent = input.dissent === undefined ? undefined : safe(single(input.dissent, 'dissent'));
  if (input.resume && !/^(?:auq:[0-9a-z]+:[0-9a-z]{5}|execution:[A-Za-z0-9_-]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![\s\S])/.test(input.resume.questionId)) throw new Error('invalid resume questionId');
  const resume = input.resume ? { questionId: input.resume.questionId,
    ...(input.resume.runId === undefined ? {} : { runId: single(input.resume.runId, 'resume runId') }) } : undefined;
  if (input.pendingQuestion !== undefined) required(input.pendingQuestion, 'pending question');
  if (input.answerCheck) {
    const check = input.answerCheck;
    if (check.kind !== 'council-approval' || !options.some(o => o.key === check.option) || !Array.isArray(check.files)) throw new Error('invalid answer check');
    for (const file of check.files) {
      const path = single(file, 'answer check path');
      if (path !== file || safe(path) !== path) throw new Error('unsafe answer check path');
    }
  }
  return { ...input, title, scqa: { s, c, ...(q ? { q } : {}), ...(a ? { a } : {}) }, options, recommendation,
    ...(input.pendingQuestion === undefined ? {} : { pendingQuestion: safe(input.pendingQuestion) }),
    ...(resume ? { resume } : {}), ...(crossCheck ? { crossCheck } : {}),
    ...(crossCheckSkipped !== undefined ? { crossCheckSkipped } : {}),
    ...(alternative !== undefined ? { alternative } : {}), ...(dissent !== undefined ? { dissent } : {}),
    raisedBy: { agent: safe(single(input.raisedBy.agent, 'agent')), ...(input.raisedBy.track ? { track: input.raisedBy.track } : {}), ...(input.raisedBy.session ? { session: safe(single(input.raisedBy.session, 'session')) } : {}) },
    ...(input.refs ? { refs: input.refs.map(r => safe(single(r, 'ref'))) } : {}),
    ...(input.dueAt ? { dueAt: utc(input.dueAt) } : {}) };
}

/** Validate a prospective raise without writing the decision ledger (seat-to-OP proposal routing). */
export function validateDecisionRaise(input: RaiseInput): RaiseInput {
  return validate(input);
}

/** Trust roots live outside the ledger (<stateDir>/release/trust-root.json): public keys only, never secrets. */
export interface DecisionTrustRoot { keyId: string; publicKey: string }
export function readDecisionTrustRoots(stateDir: string): DecisionTrustRoot[] {
  try {
    const path = join(stateDir, 'release', 'trust-root.json');
    if (!existsSync(path)) return [];
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { keys?: unknown };
    if (!Array.isArray(parsed.keys)) return [];
    return parsed.keys.filter((k): k is DecisionTrustRoot => {
      if (!k || typeof k !== 'object') return false;
      const key = k as Partial<DecisionTrustRoot>;
      return typeof key.keyId === 'string' && key.keyId.trim() !== '' && typeof key.publicKey === 'string' && /BEGIN PUBLIC KEY/.test(key.publicKey);
    }).map(k => ({ keyId: k.keyId, publicKey: k.publicKey }));
  } catch { return []; }
}
/**
 * RELEASE-HUMAN-PROOF-TRUST-ROOT (대표 11-28 YES) — what the signer signs: the approval ref ⊕ the card (id ⊕ raisedAt = nonce)
 * ⊕ the choice ⊕ where it came in (via ⊕ platform user id). A proof copied onto another card, a declined card or another
 * actor no longer matches. approver·at stay on the ledger row (decidedBy · decidedAt).
 */
export const APPROVAL_PROOF_VERSION = 'elanous-approval/v2';
export interface ApprovalProofBinding { ref: string; cardId: string; raisedAt: string; choice: string; via: string; platformUserId: string }
export function approvalProofPayload(b: ApprovalProofBinding): string {
  const fields = [b.ref, b.cardId, b.raisedAt, b.choice, b.via, b.platformUserId];
  if (fields.some(f => typeof f !== 'string' || !f || /[|\r\n]/.test(f))) throw new Error('approval proof binding: every field must be one nonempty line without «|»');
  return [APPROVAL_PROOF_VERSION, ...fields].join('|');
}
/** Why a human marker is not proven — printed as-is by critpath and `decisions verify`. */
export type HumanProofFailure = 'no-proof' | 'no-roots' | 'unknown-key' | 'bad-sig' | 'not-human' | 'incomplete-binding';
export type HumanProofCheck = { ok: true; keyId: string } | { ok: false; reason: HumanProofFailure; keyId?: string };
/** The slice of a decision the proof binds (a DecisionEntry fits). */
export interface HumanProofSubject {
  id: string; raisedAt?: string; choice?: string; proof?: HumanProof;
  decidedBy?: { kind: string; via?: string; platformUserId?: string };
}
/** Rebuild the v2 binding from the ledger row and check the signature against the trust roots. No roots, no proof, no approval. */
export function checkHumanApprovalProof(entry: HumanProofSubject, ref: string, trustRoots: readonly DecisionTrustRoot[] | undefined): HumanProofCheck {
  if (entry.decidedBy?.kind !== 'human') return { ok: false, reason: 'not-human' };
  const proof = entry.proof;
  if (!proof) return { ok: false, reason: 'no-proof' };
  if (!trustRoots?.length) return { ok: false, reason: 'no-roots', keyId: proof.keyId };
  const root = trustRoots.find(k => k.keyId === proof.keyId);
  if (!root) return { ok: false, reason: 'unknown-key', keyId: proof.keyId };
  let payload: string;
  try {
    payload = approvalProofPayload({ ref, cardId: entry.id, raisedAt: entry.raisedAt ?? '', choice: entry.choice ?? '',
      via: entry.decidedBy.via ?? '', platformUserId: entry.decidedBy.platformUserId ?? '' });
  } catch { return { ok: false, reason: 'incomplete-binding', keyId: proof.keyId }; }
  try {
    return cryptoVerify(null, Buffer.from(payload, 'utf8'), createPublicKey(root.publicKey), Buffer.from(proof.sig, 'hex'))
      ? { ok: true, keyId: proof.keyId } : { ok: false, reason: 'bad-sig', keyId: proof.keyId };
  } catch { return { ok: false, reason: 'bad-sig', keyId: proof.keyId }; }
}
export function verifyHumanApprovalProof(entry: HumanProofSubject, ref: string, trustRoots: readonly DecisionTrustRoot[] | undefined): boolean {
  return checkHumanApprovalProof(entry, ref, trustRoots).ok;
}
export class DecisionLedger {
  readonly path: string;
  private readonly lockPath: string;
  private readonly now: () => Date;
  private readonly writeAnswer: typeof writePendingQuestionAnswer;
  private readonly postDecisionNotice: NonNullable<DecisionLedgerOptions['postDecisionNotice']>;
  private readonly pointToBus: NonNullable<DecisionLedgerOptions['pointToBus']>;
  private readonly stateDir: string;
  private versionResolver?: (at: string) => Versions;
  private resolverSnapshotHead?: string | null;
  private readonly versionOptions: DecisionLedgerOptions;
  constructor(options: DecisionLedgerOptions = {}) {
    this.stateDir = options.stateDir ?? elanousStateRoot();
    this.path = join(this.stateDir, 'decisions', 'decisions.jsonl');
    this.lockPath = `${this.path}.lock`;
    this.now = options.now ?? (() => new Date());
    this.writeAnswer = options.writeAnswer ?? writePendingQuestionAnswer;
    this.postDecisionNotice = options.postDecisionNotice ?? postDecisionNotice;
    this.pointToBus = options.pointToBus ?? pointDecidedToBus;
    this.versionOptions = options;
    this.versionResolver = options.resolveVersion;
  }
  private version(at: string): Versions {
    if (!this.versionResolver) {
      this.prepareVersionResolver();
    }
    return this.versionResolver!(at);
  }
  /** Build the default resolver's reflog snapshot outside the decision write lock. */
  private prepareVersionResolver(): void {
    if (this.versionResolver) return;
    const snapshotHead = this.originMainHead();
    if (snapshotHead === undefined) throw new Error('unable to read origin/main ref for decision version metadata');
    const release = getUserConfig().raw.release as { codenames?: Record<string, string> } | undefined;
    this.versionResolver = createVersionResolver({ releaseRoot: this.versionOptions.releaseRoot, repoRoot: this.versionOptions.repoRoot,
      codenames: this.versionOptions.codenames ?? release?.codenames });
    this.resolverSnapshotHead = snapshotHead;
    this.versionOptions.onVersionSnapshot?.(snapshotHead);
  }
  private originMainHead(): string | null | undefined {
    const cwd = this.versionOptions.repoRoot ?? process.cwd();
    const repo = spawnSync('git', ['rev-parse', '--git-dir'], { cwd, encoding: 'utf8', timeout: 1000 });
    if (repo.error) return undefined;
    if (repo.status !== 0) {
      // Isolated callers may intentionally have no repository context. An explicitly
      // configured but invalid repoRoot, or any other Git failure, remains an error.
      return this.versionOptions.repoRoot === undefined && /not a git repository/i.test(repo.stderr) ? null : undefined;
    }
    const result = spawnSync('git', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin/main'], {
      cwd, encoding: 'utf8', timeout: 1000,
    });
    if (result.error || result.status !== 0 || result.stderr.trim()) return undefined;
    const exact = result.stdout.split('\n').map(line => line.trim().split(/\s+/))
      .find(([ref]) => ref === 'refs/remotes/origin/main');
    if (!exact) return null;
    const commit = spawnSync('git', ['rev-parse', '--verify', `${exact[1]}^{commit}`], {
      cwd, encoding: 'utf8', timeout: 1000,
    });
    if (commit.error || commit.status !== 0) return undefined;
    return commit.stdout.trim() || undefined;
  }
  private resolverSnapshotIsCurrent(): boolean {
    if (this.resolverSnapshotHead === undefined) return true;
    const current = this.originMainHead();
    return current !== undefined && current === this.resolverSnapshotHead;
  }
  private invalidateVersionResolver(): void {
    if (this.resolverSnapshotHead === undefined) return;
    this.versionResolver = undefined;
    this.resolverSnapshotHead = undefined;
  }
  private locked<T>(fn: () => T, lockPath = this.lockPath): T {
    mkdirSync(join(this.path, '..'), { recursive: true });
    const deadline = Date.now() + 10000;
    let fd: number;
    for (;;) {
      try { fd = openSync(lockPath, 'wx', 0o600); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        // Only a dead, old owner can be reclaimed; never steal a live process's lock.
        try {
          const pid = Number(readFileSync(lockPath, 'utf8'));
          if (Number.isSafeInteger(pid) && pid > 0 && Date.now() - statSync(lockPath).mtimeMs > 30000) {
            try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') { unlinkSync(lockPath); continue; } }
          }
        } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; }
        if (Date.now() >= deadline) throw new Error('decision ledger lock timeout');
        Bun.sleepSync(20);
      }
    }
    try { writeSync(fd, `${process.pid}`); return fn(); }
    finally { closeSync(fd); unlinkSync(lockPath); }
  }
  private events(): Event[] {
    let text: string;
    try { text = readFileSync(this.path, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    if (text && !text.endsWith('\n')) throw new Error('incomplete decision ledger line');
    return text.split('\n').filter(Boolean).map((line, i) => {
      try { return JSON.parse(line) as Event; }
      catch { throw new Error(`invalid decision ledger event on line ${i + 1}`); }
    });
  }
  private append(event: Event): void { this.appendBatch([event]); }
  /** Chain state: the last chained row's sha, or GENESIS when chaining (re)starts after pre-chain rows. */
  private lastChainSha(): string {
    if (!existsSync(this.path)) return 'GENESIS';
    const lines = readFileSync(this.path, 'utf8').split('\n').filter(Boolean);
    if (!lines.length) return 'GENESIS';
    try {
      const last = JSON.parse(lines.at(-1)!) as { chainSha?: unknown };
      return typeof last.chainSha === 'string' && /^[0-9a-f]{64}$/.test(last.chainSha) ? last.chainSha : 'GENESIS';
    } catch { return 'GENESIS'; }
  }
  private appendBatch(events: Event[]): void {
    const fd = openSync(this.path, 'a', 0o600);
    try {
      // DECISION-LEDGER-HUMAN-AUTH 0.3.34 — every row hashes the previous row:
      // rewriting, removing or reordering any row breaks the chain verifyChain() walks.
      let prev = this.lastChainSha();
      const rows = events.map(event => {
        const sha = createHash('sha256').update(`${prev}\n${JSON.stringify(event)}`).digest('hex');
        const row = JSON.stringify({ ...event, chainPrev: prev, chainSha: sha });
        prev = sha;
        return row;
      });
      const bytes = Buffer.from(rows.join('\n') + '\n', 'utf8');
      const size = fstatSync(fd).size;
      try {
        if (writeSync(fd, bytes) !== bytes.length) throw new Error('short decision ledger write');
      } catch (error) {
        try { ftruncateSync(fd, size); } catch { /* Keep the original write failure. */ }
        throw error;
      }
    } finally { closeSync(fd); }
  }
  /** Verification path: recompute every row sha and the prev linkage; pre-chain legacy rows are counted, not failures. */
  verifyChain(): { ok: boolean; problems: string[]; legacy: number } {
    const problems: string[] = [];
    let legacy = 0;
    let chained = false;
    let prev: string | null = null;
    const lines = existsSync(this.path) ? readFileSync(this.path, 'utf8').split('\n').filter(Boolean) : [];
    lines.forEach((line, i) => {
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(line) as Record<string, unknown>; }
      catch { problems.push(`row ${i + 1}: invalid JSON`); return; }
      const { chainSha, chainPrev, ...event } = parsed;
      // 'GENESIS' marks the first chained row (appendBatch chains from it) — every later row must chain from the sha before it.
      const chainedRow = typeof chainSha === 'string' && /^[0-9a-f]{64}$/.test(chainSha)
        && (chainPrev === 'GENESIS' || (typeof chainPrev === 'string' && /^[0-9a-f]{64}$/.test(chainPrev)));
      if (!chainedRow) {
        if (chained) problems.push(`row ${i + 1}: chain fields missing after chained rows`);
        else legacy += 1;
        return;
      }
      if (chainPrev !== (chained ? prev : 'GENESIS')) problems.push(`row ${i + 1}: chainPrev breaks continuity (expected ${(chained ? prev : 'GENESIS') ?? ''})`);
      if (createHash('sha256').update(`${chainPrev}\n${JSON.stringify(event)}`).digest('hex') !== chainSha) problems.push(`row ${i + 1}: chainSha mismatch — payload rewritten after append`);
      chained = true;
      prev = chainSha;
    });
    return { ok: problems.length === 0, problems, legacy };
  }
  /**
   * TRUST-ROOT-REVOKE-ORDER (0.4.16): repairs operational decision ledgers where an older TG runner
   * appended unhashed rows (missing `chainSha`/`chainPrev` or `via`) after hash-chaining had already started.
   * Refuses fail-closed if ANY already-chained row has a tampered payload (`chainSha` mismatch) or invalid JSON.
   * Always creates an immutable `.bak` backup before atomically rewriting the re-linked chain.
   */
  repairLegacyChain(opts: { dryRun?: boolean } = {}): {
    ok: boolean;
    repaired: number;
    relinked: number;
    backupPath: string | null;
    reason?: string;
  } {
    return this.locked(() => {
      if (!existsSync(this.path)) return { ok: true, repaired: 0, relinked: 0, backupPath: null };
      const lines = readFileSync(this.path, 'utf8').split('\n').filter(Boolean);
      const parsedRows: Array<{
        raw: string;
        event: Record<string, unknown>;
        hasValidSelfHash: boolean;
        chainPrev?: string;
        chainSha?: string;
      }> = [];

      let firstChainedIndex = -1;
      for (let i = 0; i < lines.length; i += 1) {
        let parsed: Record<string, unknown>;
        try { parsed = JSON.parse(lines[i]!) as Record<string, unknown>; }
        catch { return { ok: false, repaired: 0, relinked: 0, backupPath: null, reason: `row ${i + 1}: invalid JSON` }; }
        const { chainSha, chainPrev, ...event } = parsed;
        const hasChainFields = typeof chainSha === 'string' && /^[0-9a-f]{64}$/.test(chainSha)
          && (chainPrev === 'GENESIS' || (typeof chainPrev === 'string' && /^[0-9a-f]{64}$/.test(chainPrev)));
        if (hasChainFields) {
          const expectedSelfSha = createHash('sha256').update(`${chainPrev}\n${JSON.stringify(event)}`).digest('hex');
          if (expectedSelfSha !== chainSha) {
            return {
              ok: false,
              repaired: 0,
              relinked: 0,
              backupPath: null,
              reason: `row ${i + 1}: payload tampered (chainSha mismatch) — refusing legacy repair`,
            };
          }
          if (firstChainedIndex === -1) firstChainedIndex = i;
          parsedRows.push({ raw: lines[i]!, event, hasValidSelfHash: true, chainPrev: chainPrev as string, chainSha: chainSha as string });
        } else {
          parsedRows.push({ raw: lines[i]!, event, hasValidSelfHash: false });
        }
      }

      if (firstChainedIndex === -1) return { ok: true, repaired: 0, relinked: 0, backupPath: null };

      let repaired = 0;
      let relinked = 0;
      const outLines: string[] = [];
      let prev = 'GENESIS';

      for (let i = 0; i < parsedRows.length; i += 1) {
        const row = parsedRows[i]!;
        if (i < firstChainedIndex) {
          outLines.push(row.raw);
          continue;
        }
        const sha = createHash('sha256').update(`${prev}\n${JSON.stringify(row.event)}`).digest('hex');
        if (!row.hasValidSelfHash) {
          repaired += 1;
          outLines.push(JSON.stringify({ ...row.event, chainPrev: prev, chainSha: sha }));
        } else if (row.chainPrev !== prev || row.chainSha !== sha) {
          relinked += 1;
          outLines.push(JSON.stringify({ ...row.event, chainPrev: prev, chainSha: sha }));
        } else {
          outLines.push(row.raw);
        }
        prev = sha;
      }

      if (repaired === 0 && relinked === 0) {
        return { ok: true, repaired: 0, relinked: 0, backupPath: null };
      }
      if (opts.dryRun) {
        return { ok: true, repaired, relinked, backupPath: null };
      }

      const backupPath = `${this.path}.pre-repair-${Date.now()}.bak`;
      copyFileSync(this.path, backupPath);
      const tmpPath = `${this.path}.repair-${process.pid}.tmp`;
      writeFileSync(tmpPath, `${outLines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPath, this.path);
      const post = this.verifyChain();
      return {
        ok: post.ok,
        repaired,
        relinked,
        backupPath,
        ...(post.ok ? {} : { reason: post.problems.join('; ') }),
      };
    });
  }
  list(filters: { status?: 'open' | 'decided' | 'all'; since?: string; version?: string; decidedBy?: 'human' | 'auto'; category?: DecisionCategory } = {}): DecisionEntry[] {
    if (filters.since && !Number.isFinite(Date.parse(filters.since))) throw new Error('invalid since date');
    if (filters.status && !['open', 'decided', 'all'].includes(filters.status)) throw new Error('invalid status');
    if (filters.decidedBy && !['human', 'auto'].includes(filters.decidedBy)) throw new Error('invalid decided-by');
    if (filters.category && !CATEGORIES.includes(filters.category)) throw new Error('invalid category');
    const map = new Map<string, DecisionEntry>();
    for (const event of this.events()) {
      if (event.type === 'seat-recorded') continue;
      if (event.type === 'raised') {
        if (map.has(event.entry.id)) throw new Error(`duplicate decision: ${event.entry.id}`);
        map.set(event.entry.id, event.entry);
      } else {
        const old = map.get(event.id);
        if (!old || old.status !== 'open') throw new Error(`invalid decision transition: ${event.id}`);
        if (event.type === 'options-added') {
          if (old.options.length || event.options.length < 2) throw new Error(`invalid options transition: ${event.id}`);
          map.set(event.id, { ...old, options: event.options, history: [...old.history, { type: 'options-added', at: event.at, by: event.by }] });
          continue;
        }
        if (event.type === 'decided' && (event.choice ? !old.options.some(option => option.key === event.choice) : old.options.length !== 0 || !old.refs?.length)) throw new Error(`invalid decision option: ${event.id}`);
        if (event.type === 'decided') map.set(event.id, { ...old, status: 'decided', ...(event.at ? { decidedAt: event.at } : {}), decidedBy: event.by, choice: event.choice,
          ...(event.version ? { versionAtDecision: event.version } : {}), ...(event.note ? { note: event.note } : {}), ...(event.proof ? { proof: event.proof } : {}),
          history: [...old.history, { type: 'decided', ...(event.at ? { at: event.at } : {}), by: event.by.kind, choice: event.choice, ...(event.version ? { version: event.version } : {}) }] });
        else map.set(event.id, { ...old, status: 'withdrawn', withdrawnAt: event.at, withdrawReason: event.reason,
          history: [...old.history, { type: 'withdrawn', at: event.at, by: 'agent', reason: event.reason, version: event.version }] });
      }
    }
    return [...map.values()].filter(e => (filters.status === 'all' || e.status === (filters.status ?? 'open'))
      && (!filters.since || (e.raisedAt !== undefined && e.raisedAt >= new Date(filters.since).toISOString()))
      && (!filters.version || [e.version?.released, e.version?.dev, e.version?.codename, e.versionAtDecision?.released, e.versionAtDecision?.dev, e.versionAtDecision?.codename].some(v => v === filters.version || v?.startsWith(`${filters.version}-`)))
      && (!filters.decidedBy || e.decidedBy?.kind === filters.decidedBy)
      && (!filters.category || e.category === filters.category)).sort((a, b) => (b.raisedAt ?? b.importedAt ?? '').localeCompare(a.raisedAt ?? a.importedAt ?? '') || a.id.localeCompare(b.id));
  }
  /** Delegated decisions are already made: they share the append-only ledger, never the owner's open-card state machine. */
  recordSeatDecision(input: SeatDecisionInput): SeatDecisionRecord {
    const seat = input.seat;
    if (!isRegisteredSeat(seat)) throw new Error('invalid seat');
    const title = safe(single(input.title, 'title'));
    const decision = safe(single(input.decision, 'decision'));
    const delegation = safe(single(input.delegation, 'delegation'));
    const refs = input.refs?.map(ref => safe(single(ref, 'ref')));
    const decidedAt = input.decidedAt === undefined ? undefined : utc(input.decidedAt);
    return this.locked(() => {
      const existing = this.seatReport();
      if (refs?.some(ref => existing.some(entry => entry.seat === seat && entry.title === title && entry.decision === decision && entry.refs?.includes(ref)))) throw new Error('seat decision source already recorded');
      const recordedAt = utc(this.now().toISOString());
      const prefix = `SD-${recordedAt.slice(0, 10).replaceAll('-', '')}-`;
      const next = existing.reduce((n, entry) => entry.id.startsWith(prefix) ? Math.max(n, Number(entry.id.slice(prefix.length)) + 1) : n, 1);
      const entry: SeatDecisionRecord = { id: `${prefix}${String(next).padStart(2, '0')}`, title, decision, seat, delegation,
        reporting: 'posthoc', recordedAt, ...(decidedAt ? { decidedAt, versionAtDecision: this.version(decidedAt) } : {}), ...(refs?.length ? { refs } : {}) };
      this.append({ type: 'seat-recorded', entry });
      debug.log('decisions', 'seat-recorded', { id: entry.id, seat });
      return entry;
    });
  }
  seatReport(filters: { since?: string; seat?: Seat } = {}): SeatDecisionRecord[] {
    const since = filters.since === undefined ? undefined : utc(filters.since);
    if (filters.seat && !isRegisteredSeat(filters.seat)) throw new Error('invalid seat');
    return this.events().filter((event): event is Extract<Event, { type: 'seat-recorded' }> => event.type === 'seat-recorded')
      .map(event => event.entry)
      .filter(entry => (!since || (entry.recordedAt ?? entry.decidedAt ?? '') >= since) && (!filters.seat || entry.seat === filters.seat))
      .sort((a, b) => (b.recordedAt ?? b.decidedAt ?? '').localeCompare(a.recordedAt ?? a.decidedAt ?? '') || a.id.localeCompare(b.id));
  }
  /** Read the latest OP record written through decisions record-seat --title paid_vm_standing. */
  paidVmStanding(now: Date, defaultHours: number): { decision: 'no'; prefer: 'spot'; until: string; ref: string } | null {
    const nowMs = now.getTime();
    let entry: SeatDecisionRecord | undefined;
    let at = -Infinity;
    // Use recordedAt for older rows without decidedAt. On ties the last appended row wins.
    for (const event of this.events()) {
      if (event.type !== 'seat-recorded' || event.entry.seat !== 'OP' || event.entry.title !== 'paid_vm_standing') continue;
      const recordedAt = Date.parse(event.entry.recordedAt);
      const decidedAt = Date.parse(event.entry.decidedAt ?? event.entry.recordedAt);
      if (recordedAt <= nowMs && decidedAt <= nowMs && decidedAt >= at) {
        entry = event.entry;
        at = decidedAt;
      }
    }
    if (!entry) return null;
    try {
      const value = JSON.parse(entry.decision);
      if (value?.decision !== 'no' || value.prefer !== 'spot') return null;
      const until = value.until === undefined
        ? new Date(at + defaultHours * 3_600_000).toISOString()
        : utc(value.until);
      return Date.parse(until) > now.getTime() ? { decision: 'no', prefer: 'spot', until, ref: entry.id } : null;
    } catch { return null; }
  }
  show(id: string): DecisionEntry { const entry = this.list({ status: 'all' }).find(e => e.id === id); if (!entry) throw new Error(`decision not found: ${id}`); return entry; }
  raise(input: RaiseInput): DecisionEntry {
    const clean = validate(input);
    for (let attempt = 0; attempt < 3; attempt++) {
      this.prepareVersionResolver();
      const entry = this.locked(() => {
        const at = utc(clean.raisedAt ?? this.now().toISOString());
        if (!this.resolverSnapshotIsCurrent()) return null;
        const version = this.version(at);
        return this.raiseLocked(clean, at, version);
      });
      if (entry) return entry;
      this.invalidateVersionResolver();
    }
    throw new Error('origin/main changed while preparing decision version metadata; retry the raise');
  }
  /** Reuse a card with the same source reference, including across competing raisers. */
  raiseOnce(input: RaiseInput, ref: string): DecisionEntry {
    const clean = validate(input);
    if (!clean.refs?.includes(ref)) throw new Error('decision source reference required');
    const existing = this.locked(() => this.list({ status: 'all' }).find(entry => entry.refs?.includes(ref)));
    if (existing) return existing;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        this.prepareVersionResolver();
        const result = this.locked(() => {
          const existing = this.list({ status: 'all' }).find(entry => entry.refs?.includes(ref));
          if (existing) return { kind: 'entry' as const, entry: existing };
          const at = utc(clean.raisedAt ?? this.now().toISOString());
          if (!this.resolverSnapshotIsCurrent()) return { kind: 'stale' as const };
          const version = this.version(at);
          return { kind: 'entry' as const, entry: this.raiseLocked(clean, at, version) };
        });
        if (result.kind === 'entry') return result.entry;
        this.invalidateVersionResolver();
      } catch (error) {
        const concurrent = this.locked(() => this.list({ status: 'all' }).find(entry => entry.refs?.includes(ref)));
        if (concurrent) return concurrent;
        throw error;
      }
    }
    const concurrent = this.locked(() => this.list({ status: 'all' }).find(entry => entry.refs?.includes(ref)));
    if (concurrent) return concurrent;
    throw new Error('origin/main changed while preparing decision version metadata; retry the raise');
  }
  private raiseLocked(clean: RaiseInput, at: string, version: Versions): DecisionEntry {
    const day = at.slice(0, 10).replaceAll('-', '');
    const prefix = `D-${day}-`;
    let next = 1;
    for (const entry of this.list({ status: 'all' })) {
      if (entry.id.startsWith(prefix)) next = Math.max(next, Number(entry.id.slice(prefix.length)) + 1);
    }
    const id = `${prefix}${String(next).padStart(2, '0')}`;
    const entry: DecisionEntry = { ...clean, id, raisedAt: at, version, status: 'open', history: [{ type: 'raised', at, by: clean.raisedBy.agent, version }] };
    this.append({ type: 'raised', entry });
    debug.log('decisions', 'raised', { id, category: entry.category, by: entry.raisedBy.agent });
    debug.log('decisions', 'raised-crosscheck', { id, seats: entry.crossCheck?.length ?? 0, skipped: entry.crossCheckSkipped ?? null });
    return entry;
  }
  /** Record the decision and say whether its answer reached the waiting run (null = the decision resumes nothing). */
  decideWithDelivery(id: string, choice: string, by: DecisionActor, note?: string, decidedAt?: string, proof?: HumanProof): { entry: DecisionEntry; delivery: AnswerDelivery; notice: DecisionNotice } {
    return this.decideLocked(id, choice, by, note, decidedAt, proof);
  }
  decide(id: string, choice: string, by: DecisionActor, note?: string, decidedAt?: string, proof?: HumanProof): DecisionEntry {
    return this.decideLocked(id, choice, by, note, decidedAt, proof).entry;
  }
  private decideLocked(id: string, choice: string, by: DecisionActor, note?: string, decidedAt?: string, proof?: HumanProof): { entry: DecisionEntry; delivery: AnswerDelivery; notice: DecisionNotice } {
    if (!by || (by.kind !== 'human' && by.kind !== 'auto')) throw new Error('decidedBy is required');
    if (proof && (!/^[0-9A-Za-z_-]{1,64}$/.test(proof.keyId) || !/^[0-9a-f]{16,512}$/.test(proof.sig))) throw new Error('invalid human proof shape');
    if (by.kind === 'human') by = cleanHuman(by);
    if (by.kind === 'auto') {
      single(by.delegation, 'delegation'); single(by.agent, 'agent');
      if (by.track && !isDecisionTrack(by.track)) throw new Error('invalid track');
      by = { ...by, agent: safe(single(by.agent, 'agent')), delegation: safe(single(by.delegation, 'delegation')) };
    }
    // CROWN-CARD-SINGLE-CHANNEL-CALLBACK — build the reflog snapshot (one `git show` per origin/main update · minutes on the HQ
    // checkout) BEFORE taking the ledger lock: built inside it, one CLI decide held the lock for 12+ minutes and every owner tap
    // in that window failed with «decision ledger lock timeout» (12-12 08:0x · buttons «did nothing»).
    // A failure propagates here, outside the lock (never a second slow attempt inside it). Like raise: a snapshot that went stale
    // while waiting for the lock is rebuilt outside it (at most twice) — the last attempt records with the snapshot it has.
    for (let attempt = 0; ; attempt++) {
      this.prepareVersionResolver();
      const out = this.locked(() => {
        if (attempt < 2 && !this.resolverSnapshotIsCurrent()) return null;
        return this.decideUnderLock(id, choice, by, note, decidedAt, proof);
      });
      if (out) {
        const decided = out;
        try { this.pointToBus(decided, this.stateDir, this.now().getTime()); } catch { /* fail-open — the decision is durable */ }
        return { entry: decided, delivery: this.deliverAnswer(decided), notice: this.notifyDecided(decided) };
      }
      this.invalidateVersionResolver();
    }
  }
  private decideUnderLock(id: string, choice: string, by: DecisionActor, note?: string, decidedAt?: string, proof?: HumanProof): DecisionEntry {
    {
      const old = this.show(id);
      if (old.status !== 'open') throw new Error(`decision already closed: ${id}`);
      if (!old.options.some(o => o.key === choice)) throw new Error(`option not found: ${choice}`);
      const at = utc(decidedAt ?? this.now().toISOString());
      if (old.raisedAt && at < old.raisedAt) throw new Error('decision before raise');
      // The deadline is enforced while holding the same lock as the decision, not by the card sweep's snapshot.
      if (old.raisedBy.agent === OWNER_QUESTION_CARD_AGENT && (!old.dueAt || !Number.isFinite(Date.parse(old.dueAt)) || Date.parse(old.dueAt) <= this.now().getTime())) throw new Error('browser question expired');
      this.append({ type: 'decided', id, at, by, choice, version: this.version(at), ...(note ? { note: safe(single(note, 'note')) } : {}), ...(proof ? { proof } : {}) });
      debug.log('decisions', 'decided', { id, category: old.category, by: by.kind });
      const decided = this.show(id);
      // Preserve commit/epoch ordering for the decision fence.
      try {
        const { advanceDecisionEpoch } = require('../kit/decision-fence/index.js') as typeof import('../kit/decision-fence/index.js');
        advanceDecisionEpoch(this.stateDir, { decisionId: decided.id, title: decided.title, at: decided.decidedAt ?? this.now().toISOString() });
      } catch { /* fail-open — the decision is durable */ }
      return decided;
    }
  }
  /** Retry only the seat notice; the message provenance key prevents duplicate delivery. */
  retryNotice(id: string): DecisionNotice {
    const entry = this.locked(() => {
      const entry = this.show(id);
      if (entry.status !== 'decided') throw new Error(`decision is not decided: ${id}`);
      return entry;
    });
    return this.notifyDecided(entry);
  }
  private notifyDecided(entry: DecisionEntry): DecisionNotice {
    const track = entry.raisedBy.track;
    if (!track) return { status: 'skipped' };
    const seat = resolveSeat(track)?.id;
    if (!seat) {
      debug.log('decisions', 'decided-notify-unknown-seat', { id: entry.id, track });
      return { status: 'failed', seat: track, reason: '올린 자리 미상' };
    }
    try {
      const messageId = this.postDecisionNotice(entry, this.stateDir, seat);
      debug.log('decisions', 'decided-notify-sent', { id: entry.id, seat, messageId });
      return { status: 'sent', seat, messageId };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      debug.log('decisions', 'decided-notify-failed', { id: entry.id, seat, reason });
      return { status: 'failed', seat, reason };
    }
  }
  /** Retry delivery of the recorded choice without adding another decided event or changing its actor/note. */
  retryAnswer(id: string): DecisionEntry {
    const entry = this.locked(() => {
      const entry = this.show(id);
      if (entry.status !== 'decided' || !entry.resume || !entry.choice || !entry.decidedBy) throw new Error(`decision has no recorded resume answer: ${id}`);
      return entry;
    });
    this.deliverAnswer(entry, true);
    return entry;
  }
  private deliverAnswer(entry: DecisionEntry, throwOnFailure = false): AnswerDelivery {
    if (!entry.resume) return null;
    const { questionId, runId } = entry.resume;
    try {
      const label = entry.options.find(option => option.key === entry.choice)?.label;
      if (!label || !entry.choice) throw new Error('recorded choice not found');
      const deps = { root: () => this.stateDir };
      const pending = readPendingQuestions(deps);
      if (!pending.ok) throw new Error(pending.error);
      const target = pending.questions.find(item => item.id === questionId);
      if (!target || target.questions.length !== 1 || !target.questions[0]?.id) throw new Error('pending question target not found or ambiguous');
      if (questionId.startsWith('execution:') && (!runId || target.runId !== runId || !questionId.startsWith(`execution:${runId}:`))) throw new Error('pending question run differs from decision');
      if (!questionId.startsWith('execution:') && runId !== undefined && target.runId !== undefined && target.runId !== runId) throw new Error('pending question run differs from decision');
      if (target.expiresAt && Date.parse(target.expiresAt) <= this.now().getTime()) throw new Error('pending question expired');
      const question = target.questions[0];
      if (question.options.length !== entry.options.length || question.options.some((option, index) =>
        entry.options[index]?.key !== String.fromCharCode(97 + index) || entry.options[index]?.label !== option.label)) {
        throw new Error('pending question options differ from decision');
      }
      const answerKey = question.id;
      const answer = { id: questionId, result: { answers: { [answerKey]: questionId.startsWith('execution:') ? label : `${entry.choice}) ${label}` },
        ...(entry.note ? { otherText: { [answerKey]: entry.note } } : {}) } };
      const alreadyAnswered = () => {
        const existing = readPendingQuestionAnswer(questionId, deps);
        if (!existing.ok) throw new Error('existing answer unreadable');
        if (!existing.answer) return false;
        if (JSON.stringify(existing.answer) !== JSON.stringify(answer)) throw new Error('pending question already answered differently');
        return true;
      };
      // The writer may synchronously deliver another decision. Serialize only publication,
      // rechecking after staging so a nested or concurrent winner cannot be overwritten.
      if (!alreadyAnswered()) {
        const lock = `${this.path}.answer-${createHash('sha256').update(questionId).digest('hex')}.lock`;
        this.writeAnswer(answer, { ...deps, renameFile: (temp, target) => this.locked(() => {
          if (alreadyAnswered()) unlinkSync(temp);
          else renameSync(temp, target);
        }, lock) });
      }
      debug.log('hitl.card-bridge', 'answered', { decisionId: entry.id, questionId, runId, via: entry.decidedBy?.kind });
      return { ok: true, questionId };
    } catch (error) {
      const reason = error instanceof Error ? (error as NodeJS.ErrnoException).code ?? error.name : typeof error;
      debug.log('hitl.card-bridge', 'answer-write-failed', { decisionId: entry.id, questionId, reason });
      if (throwOnFailure) throw new DecisionAnswerDeliveryError(entry.id, questionId);
      return { ok: false, questionId, reason: error instanceof Error ? error.message.slice(0, 120) : String(reason) };
    }
  }
  /** Import an open historical request with known alternatives and an unknown original time. */
  importOpen(input: RaiseInput): DecisionEntry {
    const clean = validate(input);
    if (!clean.refs?.length) throw new Error('historical source reference required');
    return this.locked(() => {
      const existing = this.list({ status: 'all' });
      if (clean.refs?.some(ref => existing.some(e => e.refs?.includes(ref)))) throw new Error('source already imported');
      const importedAt = this.now().toISOString();
      const at = clean.raisedAt ? utc(clean.raisedAt) : undefined;
      const prefix = `D-${(at ?? importedAt).slice(0, 10).replaceAll('-', '')}-`;
      const next = existing.reduce((n, e) => e.id.startsWith(prefix) ? Math.max(n, Number(e.id.slice(prefix.length)) + 1) : n, 1);
      const id = `${prefix}${String(next).padStart(2, '0')}`;
      const version = at ? this.version(at) : undefined;
      const entry: DecisionEntry = { ...clean, id, ...(at ? { raisedAt: at, version } : {}), importedAt, status: 'open',
        history: [{ type: 'raised', ...(at ? { at, version } : {}), by: clean.raisedBy.agent }] };
      this.append({ type: 'raised', entry });
      debug.log('decisions', 'raised', { id, category: entry.category, by: entry.raisedBy.agent });
      return entry;
    });
  }
  /** Import an open historical request whose source contains no alternatives yet. */
  importPending(input: RaiseInput): DecisionEntry {
    if (!input.refs?.length || input.options.length !== 0) throw new Error('historical source without alternatives required');
    const clean = validate(input, true);
    return this.locked(() => {
      const existing = this.list({ status: 'all' });
      if (clean.refs?.some(ref => existing.some(e => e.refs?.includes(ref)))) throw new Error('source already imported');
      const importedAt = this.now().toISOString();
      const at = clean.raisedAt ? utc(clean.raisedAt) : undefined;
      const prefix = `D-${(at ?? importedAt).slice(0, 10).replaceAll('-', '')}-`;
      const next = existing.reduce((n, e) => e.id.startsWith(prefix) ? Math.max(n, Number(e.id.slice(prefix.length)) + 1) : n, 1);
      const id = `${prefix}${String(next).padStart(2, '0')}`;
      const version = at ? this.version(at) : undefined;
      const entry: DecisionEntry = { ...clean, id, ...(at ? { raisedAt: at, version } : {}), importedAt, status: 'open', history: [{ type: 'raised', ...(at ? { at, version } : {}), by: clean.raisedBy.agent }] };
      this.append({ type: 'raised', entry });
      debug.log('decisions', 'raised', { id, category: entry.category, by: entry.raisedBy.agent });
      return entry;
    });
  }
  addOptions(id: string, options: DecisionOption[], agent: string): DecisionEntry {
    if (!Array.isArray(options) || options.length < 2) throw new Error('at least two options required');
    const clean = options.map(o => ({ key: single(o.key, 'option key'), label: safe(single(o.label, 'option label')), consequence: safe(single(o.consequence, 'option consequence')), ...(o.refuses === true ? { refuses: true as const } : {}) }));
    if (clean.length && clean.every(o => o.refuses)) throw new Error('not every option can be the refusal');
    if (clean.some(o => !/^[a-z]$/.test(o.key)) || new Set(clean.map(o => o.key)).size !== clean.length) throw new Error('option keys must be unique lowercase letters');
    return this.locked(() => {
      const old = this.show(id);
      if (old.status !== 'open' || old.options.length) throw new Error('options already present or decision closed');
      this.append({ type: 'options-added', id, at: this.now().toISOString(), options: clean, by: safe(single(agent, 'agent')) });
      return this.show(id);
    });
  }
  /** Record a documented decision with unknown time; a failed import leaves no half-raised entry. */
  importRecorded(input: RaiseInput, choice: string | undefined, by: DecisionActor, note: string): DecisionEntry {
    if (!input.refs?.length) throw new Error('historical source reference required');
    const clean = validate(input, true);
    if (choice ? !clean.options.some(o => o.key === choice) : clean.options.length !== 0) throw new Error(`option not found: ${choice}`);
    if (by.kind === 'auto') {
      single(by.agent, 'agent'); single(by.delegation, 'delegation');
      if (by.track && !isDecisionTrack(by.track)) throw new Error('invalid track');
      by = { ...by, agent: safe(single(by.agent, 'agent')), delegation: safe(single(by.delegation, 'delegation')) };
    } else if (by.kind === 'imported') by = { kind: 'imported', source: safe(single(by.source, 'source')) };
    else by = cleanHuman(by);
    const cleanNote = safe(single(note, 'note'));
    return this.locked(() => {
      const existing = this.list({ status: 'all' });
      if (clean.refs?.some(ref => existing.some(e => e.refs?.includes(ref)))) throw new Error('source already imported');
      const importedAt = this.now().toISOString();
      const at = clean.raisedAt ? utc(clean.raisedAt) : undefined;
      const prefix = `D-${(at ?? importedAt).slice(0, 10).replaceAll('-', '')}-`;
      const next = existing.reduce((n, e) => e.id.startsWith(prefix) ? Math.max(n, Number(e.id.slice(prefix.length)) + 1) : n, 1);
      const id = `${prefix}${String(next).padStart(2, '0')}`;
      const version = at ? this.version(at) : undefined;
      const entry: DecisionEntry = { ...clean, id, ...(at ? { raisedAt: at, version } : {}), importedAt, status: 'open',
        history: [{ type: 'raised', ...(at ? { at, version } : {}), by: clean.raisedBy.agent }] };
      this.appendBatch([{ type: 'raised', entry }, { type: 'decided', id, by, ...(choice ? { choice } : {}), note: cleanNote }]);
      debug.log('decisions', 'raised', { id, category: entry.category, by: entry.raisedBy.agent });
      debug.log('decisions', 'decided', { id, category: entry.category, by: by.kind });
      return this.show(id);
    });
  }
  /** Resume a partially imported historical item only if its recorded alternatives still match the source. */
  completeRecorded(id: string, choice: string | undefined, by: DecisionActor, note: string, sourceOptions: DecisionOption[]): DecisionEntry {
    if (by.kind === 'auto') {
      single(by.agent, 'agent'); single(by.delegation, 'delegation');
      if (by.track && !isDecisionTrack(by.track)) throw new Error('invalid track');
      by = { ...by, agent: safe(single(by.agent, 'agent')), delegation: safe(single(by.delegation, 'delegation')) };
    } else if (by.kind === 'imported') by = { kind: 'imported', source: safe(single(by.source, 'source')) };
    else by = cleanHuman(by);
    const cleanNote = safe(single(note, 'note'));
    return this.locked(() => {
      const entry = this.show(id);
      if (entry.status !== 'open') throw new Error(`decision already closed: ${id}`);
      if (JSON.stringify(entry.options) !== JSON.stringify(sourceOptions)) throw new Error('previously imported options differ from source');
      if (choice ? !entry.options.some(o => o.key === choice) : entry.options.length !== 0) throw new Error(`option not found: ${choice}`);
      this.append({ type: 'decided', id, by, ...(choice ? { choice } : {}), note: cleanNote });
      debug.log('decisions', 'decided', { id, category: entry.category, by: by.kind });
      return this.show(id);
    });
  }
  withdraw(id: string, reason: string): DecisionEntry {
    const clean = safe(single(reason, 'reason'));
    return this.locked(() => {
      const old = this.show(id);
      if (old.status !== 'open') throw new Error(`decision already closed: ${id}`);
      const at = this.now().toISOString();
      this.append({ type: 'withdrawn', id, at, reason: clean, version: this.version(at) });
      debug.log('decisions', 'withdrawn', { id, category: old.category, by: 'agent' });
      return this.show(id);
    });
  }
}

export interface MarkdownImportResult { imported: string[]; existing: string[]; unread: string[]; incomplete: string[] }
// The document is a fixed historical seed, not a general Markdown grammar. Preserve each source reference and report every unparseable numbered row.
export function importDecisionMarkdown(ledger: DecisionLedger, path: string): MarkdownImportResult {
  const source = readFileSync(path, 'utf8');
  // Identify the source by its real file path so relative and absolute spellings of the same document share refs.
  const sourceId = realpathSync(resolve(path));
  const lines = source.split('\n');
  const imported: string[] = [], existing: string[] = [], unread: string[] = [], incomplete: string[] = [];
  const headings = lines.map((line, i) => ({ line, i })).filter(x => /^### (?:\(옛\) )?[ABC]\d+\.|^\| [D][1-5] \||^- \*\*E[1-4] /.test(x.line));
  const seen = new Set<string>();
  for (const { line, i } of headings) {
    const match = /(?:^### (?:\(옛\) )?|^\| |^- \*\*)([A-E]\d+)/.exec(line);
    if (!match) continue;
    const code = match[1]!;
    if (seen.has(code)) continue;
    seen.add(code);
    const ref = `${sourceId}#${code}`;
    const previous = ledger.list({ status: 'all' }).find(e => e.refs?.includes(ref));
    if (previous && (previous.status !== 'open' || !['C4', 'D1', 'D2', 'D3', 'D4', 'D5', 'E1', 'E2', 'E3', 'E4'].includes(code))) {
      existing.push(code);
      if (!previous.options.length) incomplete.push(`${code}: 원문에 선택지 없음; add-options 로 보완 가능`);
      continue;
    }
    const end = lines.findIndex((l, n) => n > i && (/^### |^## |^---$/.test(l) || (code.startsWith('D') && /^\| D\d+ \|/.test(l)) || (code.startsWith('E') && /^- \*\*E\d+ /.test(l))));
    const block = lines.slice(i, end < 0 ? undefined : end).join('\n');
    const oldHeading = !['C4', 'C5'].includes(code) || line.startsWith('### (옛)') ? -1 : lines.findIndex(l => l.startsWith(`### (옛) ${code}.`));
    const oldEnd = oldHeading < 0 ? -1 : lines.findIndex((l, n) => n > oldHeading && (/^### |^## |^---$/.test(l)));
    const optionBlock = oldHeading < 0 ? block : `${block}\n${lines.slice(oldHeading, oldEnd < 0 ? undefined : oldEnd).join('\n')}`;
    try {
      const cells = code.startsWith('D') ? line.split('|').map(s => s.trim()) : [];
      const text = (code.startsWith('D') ? cells[2] : line.replace(/^### (?:\(옛\) )?[ABC]\d+\.\s*|^- \*\*E\d+\s*/, '')).replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
      const title = text.split(/[.!?。！？](?:\s|$)/)[0]!.slice(0, 120);
      const context = (code.startsWith('D') ? cells[3] : block.split('\n').slice(1).filter(l => l.startsWith('- ')).map(l => l.replace(/^- \*\*[^*]+\*\*:\s*/, '')).find(Boolean)) ?? text;
      const shortContext = context.replace(/`[^`]+`/g, '관련 경로').split(/[.!?。！？]/)[0]!.slice(0, 220);
      const category: DecisionCategory = /키|토큰|로그인/.test(title) ? 'secret' : /게시|공개|릴리스|티저|npm/.test(title) ? 'publish' : /구매|유료|결제|크레딧/.test(title) ? 'money' : /인가|인증|샌드박스/.test(title) ? 'security' : /범위|0\.2\.7|루프/.test(title) ? 'scope' : 'other';
      const explicitOptions = /\*\*선택지\*\*: ([^\n]+)/.exec(optionBlock)?.[1];
      const choices = explicitOptions ? [...explicitOptions.matchAll(/([ⓐⓑⓒ])\s*([^ⓐⓑⓒ]+)/g)].map((m) => {
        const source = m[2]!.trim();
        const [label, consequence] = source.split(/\s*[—–]\s*/, 2);
        return { key: ({ 'ⓐ': 'a', 'ⓑ': 'b', 'ⓒ': 'c' } as Record<string, string>)[m[1]!]!, label: label!.slice(0, 120), consequence: (consequence ?? '원문에 결과 미기재').slice(0, 240) };
      }) : [];
      if (choices.length === 1) throw new Error('source specifies only one option');
      const options = choices;
      const rec = /\*\*🅢 권고\*\*: ([^\n]+)/.exec(optionBlock)?.[1];
      const recommendedKey = rec && options.find(o => rec.includes(o.key === 'a' ? 'ⓐ' : o.key === 'b' ? 'ⓑ' : 'ⓒ'))?.key;
      const recommendation: Recommendation = rec && recommendedKey
        ? { option: recommendedKey, why: rec.slice(0, 240) }
        : { skipped: true, reason: rec ? `원문 권고(선택지 키 미상): ${rec.slice(0, 180)}` : '원문에 권고가 없음 (가져오면서 생성하지 않음)' };
      const historical = ['C4', ...Array.from({ length: 5 }, (_, n) => `D${n + 1}`), ...Array.from({ length: 4 }, (_, n) => `E${n + 1}`)].includes(code);
      // C and A come from the source text only; a field the source does not state stays «미상» rather than describing the import itself.
      const complicationLine = code.startsWith('D') ? cells[3] : block.split('\n').find(l => /^- \*\*(왜|무엇이 막혀 있나|지금)\*\*/.test(l))?.replace(/^- \*\*[^*]+\*\*:\s*/, '');
      const firstSentence = (value: string) => value.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim().split(/[.!?。！？](?:\s|$)/)[0]!.slice(0, 220);
      const complication = complicationLine ? firstSentence(complicationLine) : '미상(원문에 따로 적힌 문제 없음)';
      const answer = historical ? firstSentence(text) || '미상(원문에서 결정 문장을 읽지 못함)' : undefined;
      const input: RaiseInput = { title, category, scqa: { s: shortContext, c: complication, ...(answer ? { a: answer } : {}) }, options, recommendation, raisedBy: { agent: 'unknown', track: 'S' }, refs: [ref] };
      if (historical) {
        // Only C4 states both alternatives and a chosen key; D/E record decisions without fabricating options or timestamps.
        const choice = code === 'C4' && /L16\s*→\s*\*\*0\.2\.7 N1\*\*/.test(line) && options.some(o => o.key === 'b' && /0\.2\.7/.test(o.label)) ? 'b' : undefined;
        if (code === 'C4' && !choice) throw new Error('source does not identify a documented option and chosen key');
        // PR-1: a document says a person decided — recorded as imported, so no human gate trusts it.
        const by: DecisionActor = code.startsWith('D') ? { kind: 'auto', agent: 'unknown', track: 'S', delegation: '대표 09-30 01:4x 결정사항 S 에게' } : { kind: 'imported', source: `markdown ${code}` };
        if (previous) { ledger.completeRecorded(previous.id, choice, by, `문서 ${code}: ${text}`, options); existing.push(code); }
        else { ledger.importRecorded(input, choice, by, `문서 ${code}: ${text}`); imported.push(code); }
      } else if (!options.length) { ledger.importPending(input); imported.push(code); }
      else { ledger.importOpen(input); imported.push(code); }
      if (!options.length) incomplete.push(`${code}: 원문에 선택지 없음; ${historical ? '선택 키 미상' : 'add-options 로 보완 후 결정 가능'}`);
    } catch (error) {
      if (error instanceof Error && (error.message === 'source already imported' || (error.message.startsWith('decision already closed:') && previous?.status === 'open'))) {
        const concurrent = ledger.list({ status: 'all' }).find(e => e.refs?.includes(ref));
        if (concurrent && (error.message === 'source already imported' || concurrent.status === 'decided')) {
          existing.push(code);
          if (!concurrent.options.length) incomplete.push(`${code}: 원문에 선택지 없음; add-options 로 보완 가능`);
          continue;
        }
      }
      unread.push(`${code}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const code of ['A1','A2', ...Array.from({ length: 5 }, (_, n) => `B${n+1}`), ...Array.from({ length: 7 }, (_, n) => `C${n+1}`), ...Array.from({ length: 5 }, (_, n) => `D${n+1}`), ...Array.from({ length: 4 }, (_, n) => `E${n+1}`)]) {
    if (!seen.has(code)) unread.push(`${code}: source item not found`);
  }
  return { imported, existing, unread, incomplete };
}

/** PR-1 — only the known `via` values and a short id-shaped platform user id survive; anything else is dropped. */
function cleanHuman(by: { kind: 'human'; via?: unknown; platformUserId?: unknown; deviceId?: unknown }): DecisionActor {
  const via = (HUMAN_DECISION_VIA as readonly unknown[]).includes(by.via) ? by.via as HumanDecisionVia : undefined;
  const platformUserId = typeof by.platformUserId === 'string' && /^[0-9A-Za-z_-]{1,64}$/.test(by.platformUserId) ? by.platformUserId : undefined;
  const deviceId = typeof by.deviceId === 'string' && /^[0-9A-Za-z_-]{1,64}$/.test(by.deviceId) ? by.deviceId : undefined;
  return { kind: 'human', ...(via ? { via } : {}), ...(platformUserId ? { platformUserId } : {}), ...(deviceId ? { deviceId } : {}) };
}
