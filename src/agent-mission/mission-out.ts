import { registerMissionScratch } from './mission-scratch.js';
import { reportMission } from '../land-graph/train/known-tests.js';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { terminateTree } from '../shell-primitive/terminate-tree.js';
import { findElanousRepoRoot } from '../code-edit/system-file-guard.js';
import { inferHqRoot } from '../instance/work-root.js';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Command } from 'commander';
import { isPidAlive } from '../process/pid-liveness.js';
import { debug, redactSecretText } from '../debug/log.js';
import type { AsyncLockHandle } from '../storage/file-lock.js';
import { applyCodexCliHome, pinCodexWorkerHome, type LiveCodexHomePorts } from './codex-cli-home.js';
import { applyMissionWorkerPin, MISSION_PINNED_ELN_BIN, resolvePinnedMissionWorker } from './cli-worker-session.js';
import { loadElanWorkdirPolicy } from '../worker/workdir-contract.js';
import { StaticLeaseExpiredError } from '../secret/static-lease-consumer.js';
import { MissionLeaseMissingError, resolveMissionCliAuth, type MissionCliAgent } from './mission-cli-auth.js';
import { stateDirSourceForChild } from '../agent/identity-env.js';
import { createMissionLineStore, MissionLineHttpError, postMissionLineEvent, type MissionLineEvent, type MissionLineType } from './mission-line.js';
import type { LinearMissionLink } from '../intake-plane/linear-mission-sync.js';
import { missionOutPublicStatus, missionOutWorkerView } from './mission-name.js';
import type { WorkerState } from '../worker/contract.js';
import {
  appendMissionWorkerEvent, parseMissionStreamWorkerEvents, readMissionWorkerEvents, resolveMissionLiveWorkerView,
  toWorkerArtifact,
} from './mission-worker-events.js';
import {
  headlessCorrectionRerunBudget,
  markHeadlessCorrectionsConsumed,
  readPendingHeadlessCorrections,
  renderHeadlessCorrectionPrompt,
} from './headless-correction.js';

const MISSION_CONTEXT_ENV = 'ELANOUS_MISSION_CONTEXT';
const MISSION_RUNTIME_ENV_KEYS = [
  'PATH', 'TMPDIR', 'ELANOUS_ELN_BIN_DIR', 'ELANOUS_NEXUS_URL', 'ELANOUS_RUN_ID',
] as const;
const MISSION_GENERATED_ENV_KEYS = [
  MISSION_CONTEXT_ENV, 'ELANOUS_TRACK', 'ELANOUS_NEXUS_URL', 'ELANOUS_RUN_ID', MISSION_PINNED_ELN_BIN,
] as const;
interface MissionContext { missionId: string; storeRoot: string }

function missionContextForEnv(env: NodeJS.ProcessEnv, missionId: string): MissionContext | undefined {
  const encoded = env[MISSION_CONTEXT_ENV]?.trim();
  if (!encoded) return undefined;
  try {
    const value = JSON.parse(encoded) as Partial<MissionContext>;
    if (value.missionId !== missionId || typeof value.storeRoot !== 'string' || !isAbsolute(value.storeRoot)) return undefined;
    return { missionId, storeRoot: resolve(value.storeRoot) };
  } catch { return undefined; }
}

/** Attempt identity is minted by the worker. Parent environment values cannot supply it. */
export interface MissionHandLine {
  token: string;
  attemptId: string;
  finalLineId: string;
  agent: 'codex' | 'claude';
  nexusUrl?: string;
  runId?: string;
  ptyId?: string;
}

export function missionChildEnv(root: string, missionId: string, base: Readonly<Record<string, string | undefined>> = process.env, line?: MissionHandLine, agent?: MissionAgent): NodeJS.ProcessEnv {
  const storeRoot = resolve(root);
  const childBase: Record<string, string> = {};
  for (const key of [...loadElanWorkdirPolicy().envKeep, ...MISSION_RUNTIME_ENV_KEYS]) {
    // CODEX_HOME · CLAUDE_CONFIG_DIR stay (policy env.keep): they pick the host's native subscription login (MISSION-LEASE-NATIVE).
    if (typeof base[key] === 'string') childBase[key] = base[key];
  }
  const childEnv: Record<string, string> = {
    ...childBase,
    // Each mission is its own seat; never let a child act as its parent seat.
    ELANOUS_TRACK: `MISSION-${missionId}`,
    ELANOUS_STATE_DIR: storeRoot,
    ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(storeRoot, base as NodeJS.ProcessEnv),
    ...(line ? { ELANOUS_MISSION_ID: missionId, ELANOUS_ATTEMPT_ID: line.attemptId,
      ELANOUS_HAND_TOKEN: line.token, ELANOUS_HAND_ATTEMPT_ID: line.attemptId,
      ELANOUS_HAND_FINAL_LINE_ID: line.finalLineId, ELANOUS_HAND_AGENT: line.agent,
      ...(line.runId ? { ELANOUS_HAND_RUN_ID: line.runId, ELANOUS_RUN_ID: line.runId } : {}),
      ...(line.ptyId ? { ELANOUS_HAND_PTY_ID: line.ptyId } : {}), ...(line.nexusUrl ? { ELANOUS_NEXUS_URL: line.nexusUrl } : {}) } : {}),
    [MISSION_CONTEXT_ENV]: JSON.stringify({ missionId, storeRoot }),
  };
  applyMissionWorkerPin(childEnv, base, agent);
  // Next's ambient NODE_ENV requirement does not apply to a filtered subprocess environment.
  return childEnv as NodeJS.ProcessEnv;
}

/** Mission hands. codex/claude/grok are CLI children (grok = `grok -p` headless on the subscription login · MISSION-AGENT-GROK); agy is an ACP hand (`agy acp` · acp-hand-runner). */
const missionAgents = ['codex', 'claude', 'agy', 'grok', 'acp-hq-relay'] as const;
export type MissionAgent = typeof missionAgents[number];

function missionLineAgent(agent: MissionAgent): 'codex' | 'claude' | undefined {
  return agent === 'codex' || agent === 'claude' ? agent : undefined;
}
export type MissionOutStatus = 'running' | 'completed' | 'cancelled' | 'failed' | 'timeout';
export class MissionReplyStateError extends Error {
  constructor(readonly status: 404 | 409, message: string) { super(message); this.name = 'MissionReplyStateError'; }
}
export interface MissionReplyEvent {
  type: 'mission.reply';
  missionId: string;
  sequence: number;
  text: string;
  done: boolean;
  createdAt: string;
  kind?: string;
  defaults?: string;
  deadline?: string;
  scope?: string;
  stop?: boolean;
  priority?: string;
  lineId?: string;
  attemptId?: string;
  runId?: string;
  ptyId?: string;
  replyTo?: number;
  agent?: 'codex' | 'claude';
  lineType?: 'progress' | 'final' | 'ask' | 'answer' | 'correct';
  source?: string;
  state?: string;
  who?: string;
  what?: string;
  graphEvents?: Array<{ seq: number; ts: string; type: 'node-added'; node: string; kind: 'hand'; decider: 'mission-line'; reason: string; who: string; what: string; missionId: string }>;
}
export interface MissionReplyMessageFields {
  kind?: string;
  defaults?: string;
  deadline?: string;
  scope?: string;
  stop?: boolean;
  priority?: string;
  lineId?: string;
  attemptId?: string;
  runId?: string;
  ptyId?: string;
  replyTo?: number;
  agent?: 'codex' | 'claude';
  lineType?: 'progress' | 'final' | 'ask' | 'answer' | 'correct';
  source?: string;
  state?: string;
  who?: string;
  what?: string;
}
/** `code` · `items` (provider work frames · null = not provable) · `output` (the result file was written) = the structural end of the try —
 *  what the HQ harvester judges a «never worked» provider by (MISSION-AUTO-HARVEST C2 · never words in a log). */
export interface MissionBodyTry { body: MissionAgent; class: string; why: string; code?: number | null; items?: number | null; output?: boolean }
export interface MissionOutRecord {
  missionId: string;
  agent: MissionAgent;
  prompt: string;
  cwd: string;
  outputPath: string;
  targetOutputPath: string;
  status: MissionOutStatus;
  tried?: MissionBodyTry[];
  createdAt: string;
  updatedAt: string;
  error?: string;
  result?: string;
  doneReceived?: boolean;
  pendingFinalReply?: string;
  shipping?: true;
  workerPid?: number;
  agentPid?: number;
  /** Server-validated DEMO child issue; never populated from a reply payload. */
  linearLink?: LinearMissionLink;
}
export interface MissionOutStoreDeps {
  now?: () => Date;
  id?: () => string;
  emit?: (event: MissionReplyEvent) => void;
}

export interface MissionCancelResult { record: MissionOutRecord; transitioned: boolean }

const MISSION_LOCK_STALE_MS = 30_000;
const MISSION_LOCK_RETRY_MS = 25;
const MISSION_LOCK_MAX_TRIES = 240;

class MissionLockStaleError extends Error {
  constructor(readonly missionId: string, readonly ageMs: number) {
    super(`미션 잠금이 낡았습니다(${Math.round(ageMs)}ms). 자동 회수하지 않았습니다; 잠금이 풀린 뒤 재시도하거나 담당자 판단이 필요합니다`);
    this.name = 'MissionLockStaleError';
  }
}

async function acquireMissionLock(lockPath: string, missionId: string, onStale: (ageMs: number) => void): Promise<AsyncLockHandle> {
  for (let attempt = 0; attempt < MISSION_LOCK_MAX_TRIES; attempt += 1) {
    const token = `${process.pid}:${randomUUID()}`;
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try { writeSync(fd, `${token}\n`); }
      catch (error) { try { unlinkSync(lockPath); } catch { /* best effort for the file we just created */ } throw error; }
      finally { closeSync(fd); }

      let lost = false;
      const ownsFile = (): boolean => {
        try { return readFileSync(lockPath, 'utf8').trim() === token; }
        catch { return false; }
      };
      const heartbeat = setInterval(() => {
        if (lost) return;
        if (!ownsFile()) { lost = true; clearInterval(heartbeat); return; }
        try { const now = new Date(); utimesSync(lockPath, now, now); }
        catch { lost = true; clearInterval(heartbeat); }
      }, Math.floor(MISSION_LOCK_STALE_MS / 3));
      (heartbeat as unknown as { unref?: () => void }).unref?.();
      return {
        stillHeld: () => !lost && ownsFile(),
        release: () => {
          clearInterval(heartbeat);
          if (ownsFile()) { try { unlinkSync(lockPath); } catch { /* owner has already gone */ } }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let ageMs: number;
      try {
        const first = statSync(lockPath);
        ageMs = Date.now() - first.mtimeMs;
        const token = readFileSync(lockPath, 'utf8').trim();
        const current = statSync(lockPath);
        if (first.ino !== current.ino || token !== readFileSync(lockPath, 'utf8').trim()) continue;
        ageMs = Date.now() - current.mtimeMs;
      } catch { continue; }
      if (ageMs > MISSION_LOCK_STALE_MS) {
        onStale(ageMs);
        throw new MissionLockStaleError(missionId, ageMs);
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, MISSION_LOCK_RETRY_MS));
    }
  }
  throw new Error(`mission lock timed out at ${lockPath}`);
}

const validId = (id: string): boolean => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id);
const safeRecordPath = (root: string, id: string): string => {
  if (!validId(id)) throw new Error('missionId 형식이 올바르지 않습니다');
  return join(root, 'agent-missions', `${id}.json`);
};
const replyPath = (root: string, id: string): string => safeRecordPath(root, id).replace(/\.json$/, '.replies.jsonl');

function validateReplyMessageFields(fields: MissionReplyMessageFields): MissionReplyMessageFields {
  for (const key of ['kind', 'defaults', 'deadline', 'scope', 'priority'] as const) {
    const value = fields[key];
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw new Error(`reply ${key} 는 비어 있지 않은 문자열이어야 합니다`);
  }
  for (const key of ['attemptId', 'runId', 'ptyId', 'source', 'state', 'who', 'what', 'lineId'] as const) {
    const value = fields[key];
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw new Error(`reply ${key} 는 비어 있지 않은 문자열이어야 합니다`);
  }
  if (fields.replyTo !== undefined && (!Number.isInteger(fields.replyTo) || fields.replyTo < 1)) throw new Error('reply replyTo 는 양의 정수여야 합니다');
  if (fields.lineId !== undefined && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(fields.lineId)) {
    throw new Error('reply lineId 는 UUID 형식이어야 합니다');
  }
  if (fields.agent !== undefined && fields.agent !== 'codex' && fields.agent !== 'claude') throw new Error('reply agent 값이 올바르지 않습니다');
  if (fields.lineType !== undefined && !['progress', 'final', 'ask', 'answer', 'correct'].includes(fields.lineType)) throw new Error('reply lineType 값이 올바르지 않습니다');
  if (fields.stop !== undefined && typeof fields.stop !== 'boolean') throw new Error('reply stop 은 boolean 이어야 합니다');
  if (fields.kind === 'correct' && (!fields.scope || fields.stop === undefined || !fields.priority)) {
    throw new Error('reply kind=correct 에는 scope, stop, priority 가 필요합니다');
  }
  // ask / answer / correct are reserved names. Unknown names remain accepted
  // as extension kinds.
  return fields;
}

function atomicJson(path: string, value: unknown): void {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, path);
}

function publishedShipmentReceipt(record: MissionOutRecord): string | undefined {
  if (!record.shipping || !record.pendingFinalReply) return undefined;
  try {
    return readFileSync(record.targetOutputPath, 'utf8') === record.pendingFinalReply ? record.pendingFinalReply : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

function timeoutNotices(events: MissionReplyEvent[]): string[] {
  return events.filter(e => e.kind === 'ask-timeout').map(e => `질문 미응답 · 기본값 ${e.text.replace(/[\r\n]+/g, ' ')} 로 진행`);
}

function resolvedAskEvent(event: MissionReplyEvent): { text: string; usedDefault: boolean; kind?: 'correct'; scope?: string; stop?: boolean; priority?: string; lineId?: string } {
  if (event.kind === 'ask-timeout') return { text: event.text, usedDefault: true };
  if (event.kind !== 'correct') return { text: event.text, usedDefault: false };
  return { text: event.text, usedDefault: false, kind: 'correct',
    ...(event.scope ? { scope: event.scope } : {}), ...(event.stop !== undefined ? { stop: event.stop } : {}),
    ...(event.priority ? { priority: event.priority } : {}), ...(event.lineId ? { lineId: event.lineId } : {}) };
}

export async function waitForMissionAnswer(store: ReturnType<typeof createMissionOutStore>, missionId: string, ask: Pick<MissionReplyEvent, 'sequence' | 'deadline'>, defaults: string, deps: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Promise<{ text: string; usedDefault: boolean; kind?: 'answer' | 'correct'; scope?: string; stop?: boolean; priority?: string; lineId?: string }> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms)));
  const parsedDeadline = ask.deadline ? Date.parse(ask.deadline) : Number.NaN;
  const deadline = Number.isFinite(parsedDeadline) ? parsedDeadline : now() + 10 * 60_000;
  while (now() < deadline) {
    const match = store.replies(missionId).find((event) => (event.kind === 'answer' || event.kind === 'correct' || event.kind === 'ask-timeout') && event.replyTo === ask.sequence);
    if (match) return resolvedAskEvent(match);
    await sleep(Math.min(250, Math.max(1, deadline - now())));
  }
  return store.resolveAskTimeout(missionId, ask.sequence, defaults);
}

export function createMissionOutStore(root: string, deps: MissionOutStoreDeps = {}) {
  const now = deps.now ?? (() => new Date());
  const withLock = async <T>(missionId: string, action: (lock: AsyncLockHandle) => T): Promise<T> => {
    const lockPath = `${replyPath(root, missionId)}.lock`;
    mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
    const lock = await acquireMissionLock(lockPath, missionId, (lockAgeMs) => {
      debug.log('agent-mission', 'lock-stale', { missionId, lockAgeMs, recovery: 'manual-or-retry' });
    });
    try { return action(lock); }
    finally { lock.release(); }
  };
  const read = (missionId: string): MissionOutRecord | null => {
    try {
      const value: unknown = JSON.parse(readFileSync(safeRecordPath(root, missionId), 'utf8'));
      if (!value || typeof value !== 'object' || (value as MissionOutRecord).missionId !== missionId) return null;
      return value as MissionOutRecord;
    } catch { return null; }
  };
  const replies = (missionId: string): MissionReplyEvent[] => {
    try {
      return readFileSync(replyPath(root, missionId), 'utf8').split('\n').filter(Boolean).flatMap((line) => {
        try {
          const event: unknown = JSON.parse(line);
          return event && typeof event === 'object' && (event as MissionReplyEvent).type === 'mission.reply'
            && (event as MissionReplyEvent).missionId === missionId ? [event as MissionReplyEvent] : [];
        } catch { return []; }
      });
    } catch { return []; }
  };
  return {
    create(input: { missionId?: string; agent: MissionAgent; prompt: string; cwd: string; outputPath: string; targetOutputPath: string; linearLink?: LinearMissionLink }): MissionOutRecord {
      const dir = join(root, 'agent-missions');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const createdAt = now().toISOString();
      const record: MissionOutRecord = {
        missionId: input.missionId ?? (deps.id ?? randomUUID)(), ...input, status: 'running', createdAt, updatedAt: createdAt,
      };
      const path = safeRecordPath(root, record.missionId);
      if (existsSync(path)) throw new Error('missionId 충돌');
      atomicJson(path, record);
      return record;
    },
    read,
    replies,
    async resolveAskTimeout(missionId: string, sequence: number, defaults: string): Promise<ReturnType<typeof resolvedAskEvent>> {
      return withLock(missionId, (lock) => {
        const events = replies(missionId);
        const prior = events.find(e => e.kind === 'ask-timeout' && e.replyTo === sequence);
        if (prior) return { text: prior.text, usedDefault: true };
        const answer = events.find(e => (e.kind === 'answer' || e.kind === 'correct') && e.replyTo === sequence);
        if (answer) return resolvedAskEvent(answer);
        const current = read(missionId);
        if (!current || current.status !== 'running' || current.doneReceived) throw new MissionReplyStateError(409, '미션이 종료되어 기본값을 기록할 수 없습니다');
        const event: MissionReplyEvent = { type: 'mission.reply', missionId, sequence: events.length + 1, text: defaults, done: false, createdAt: now().toISOString(), kind: 'ask-timeout', replyTo: sequence };
        if (!lock.stillHeld()) throw new Error('미션 잠금을 잃어 기본값을 기록하지 않았습니다');
        appendFileSync(replyPath(root, missionId), `${JSON.stringify(event)}\n`, { mode: 0o600 });
        try { deps.emit?.(event); } catch { /* durable record is authoritative */ }
        return { text: defaults, usedDefault: true };
      });
    },
    lockStale(missionId: string): boolean {
      try { return Date.now() - statSync(`${replyPath(root, missionId)}.lock`).mtimeMs > MISSION_LOCK_STALE_MS; }
      catch { return false; }
    },
    async reply(missionId: string, text: string, done = false, fields: MissionReplyMessageFields = {}): Promise<MissionReplyEvent> {
      if (!text.trim()) throw new Error('reply 본문이 비었습니다');
      const messageFields = validateReplyMessageFields(fields);
      return withLock(missionId, (lock) => {
        const priorLine = messageFields.lineId
          ? replies(missionId).find((event) => event.lineId === messageFields.lineId)
          : undefined;
        if (priorLine) return priorLine;
        const current = read(missionId);
        if (!current) throw new MissionReplyStateError(404, `미션을 찾을 수 없습니다: ${missionId}`);
        if (current.status !== 'running') throw new MissionReplyStateError(409, `미션이 실행 중이 아닙니다: ${current.status}`);
        if (current.doneReceived || replies(missionId).some((event) => event.done)) throw new MissionReplyStateError(409, '최종 답변이 이미 제출됐습니다');
        if (messageFields.kind === 'ask' && replies(missionId).filter((event) => event.kind === 'ask').length >= 3) {
          throw new MissionReplyStateError(409, '미션당 ask 는 최대 3회입니다; 남은 정보로 진행하거나 다시 작성하세요');
        }
        const askDeadline = messageFields.kind === 'ask'
          ? (messageFields.deadline ?? new Date(now().getTime() + 10 * 60_000).toISOString())
          : undefined;
        const event: MissionReplyEvent = {
          type: 'mission.reply', missionId, sequence: replies(missionId).length + 1,
          text: done ? [...timeoutNotices(replies(missionId)), text].join('\n') : text, done, createdAt: now().toISOString(), ...messageFields,
          ...(askDeadline ? { deadline: askDeadline } : {}),
          ...(replies(missionId).length === 0 && messageFields.who && messageFields.what ? {
            graphEvents: [{ seq: 1, ts: now().toISOString(), type: 'node-added', node: `hand-${missionId}`, kind: 'hand', decider: 'mission-line', reason: 'hand mission line opened', who: messageFields.who, what: messageFields.what, missionId }],
          } : {}),
        };
        if (!lock.stillHeld()) throw new Error('미션 상태 잠금을 잃어 reply 기록을 중단했습니다');
        appendFileSync(replyPath(root, missionId), `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
        if (!done) {
          try { deps.emit?.(event); } catch { /* observation failure cannot lose a persisted reply */ }
        }
        if (done) {
          current.doneReceived = true;
          // The agent's claimed final answer is not public until the worker
          // exits successfully and validates the required output file.
          current.pendingFinalReply = event.text;
          current.updatedAt = event.createdAt;
          if (!lock.stillHeld()) throw new Error('미션 상태 잠금을 잃어 reply 상태 저장을 중단했습니다');
          atomicJson(safeRecordPath(root, missionId), current);
        }
        return event;
      });
    },
    beginShipment(missionId: string): Promise<MissionOutRecord | null> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record || record.status !== 'running' || record.shipping) return null;
        if (!lock.stillHeld()) throw new Error('Mission lock lost before HQ shipment');
        // Cancellation and the start of the irreversible HQ shipment share this lock.
        record.shipping = true;
        record.updatedAt = now().toISOString();
        atomicJson(safeRecordPath(root, missionId), record);
        return record;
      });
    },
    complete(missionId: string): Promise<MissionOutRecord> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record) throw new Error(`미션을 찾을 수 없습니다: ${missionId}`);
        if (record.status !== 'running') return record;
        const hasOutput = existsSync(record.outputPath) && statSync(record.outputPath).size > 0;
        if (!hasOutput && !publishedShipmentReceipt(record)) throw new Error('결과 파일이 없어 미션을 실패 처리했습니다');
        const rawFinal = record.pendingFinalReply ?? readFileSync(record.outputPath, 'utf8');
        const notices = timeoutNotices(replies(missionId));
        const prefix = notices.join('\n');
        const finalText = notices.length && !rawFinal.startsWith(`${prefix}\n`) ? `${prefix}\n${rawFinal}` : rawFinal;
        if (hasOutput && notices.length) writeFileSync(record.outputPath, finalText);

        if (!lock.stillHeld()) throw new Error('미션 상태 잠금을 잃어 결과 공개를 중단했습니다');
        if (hasOutput) renameSync(record.outputPath, record.targetOutputPath);
        if (!lock.stillHeld()) {
          if (hasOutput) {
            try { renameSync(record.targetOutputPath, record.outputPath); } catch { /* keep the failed transition fail-closed */ }
          }
          throw new Error('미션 상태 잠금을 잃어 완료 기록을 중단했습니다');
        }
        // Persist the same final answer that status and subscribers see, under the reply lock.
        if (notices.length) {
          const path = replyPath(root, missionId);
          const lines = readFileSync(path, 'utf8').split('\n');
          const updated = lines.map(line => {
            try { const event = JSON.parse(line); return event.done ? JSON.stringify({ ...event, text: finalText }) : line; }
            catch { return line; }
          }).join('\n');
          const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
          writeFileSync(temp, updated, { encoding: 'utf8', mode: 0o600 });
          if (!lock.stillHeld()) { unlinkSync(temp); throw new Error('미션 잠금을 잃어 최종 답변을 기록하지 않았습니다'); }
          renameSync(temp, path);
        }
        record.status = 'completed';
        delete record.shipping;
        record.updatedAt = now().toISOString();
        record.result = finalText;
        record.doneReceived = true;
        delete record.pendingFinalReply;
        atomicJson(safeRecordPath(root, missionId), record);
        reportMission(root, missionId, new Date(record.updatedAt), finalText);
        const finalEvent = replies(missionId).find((event) => event.done);
        if (finalEvent) {
          try { deps.emit?.({ ...finalEvent, text: finalText }); } catch { /* persisted final reply remains authoritative */ }
        }
        return read(missionId)!;
      });
    },
    finish(missionId: string, outcome: { status: 'cancelled' | 'failed' | 'timeout'; error?: string }): Promise<MissionOutRecord> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record) throw new Error(`미션을 찾을 수 없습니다: ${missionId}`);
        if (record.status === 'running') {
          if (record.shipping && outcome.status !== 'failed') {
            throw new MissionReplyStateError(409, 'HQ shipment is in progress. Check the mission status for its result.');
          }
          record.status = outcome.status;
          delete record.shipping;
          record.updatedAt = now().toISOString();
          delete record.result;
          delete record.doneReceived;
          delete record.pendingFinalReply;
          if (outcome.error !== undefined) record.error = outcome.error;
          if (!lock.stillHeld()) throw new Error('미션 상태 잠금을 잃어 terminal 상태 저장을 중단했습니다');
          atomicJson(safeRecordPath(root, missionId), record);
        }
        return read(missionId)!;
      });
    },
    appendTry(missionId: string, attempt: MissionBodyTry): Promise<MissionOutRecord> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record) throw new Error(`미션을 찾을 수 없습니다: ${missionId}`);
        if (record.status === 'running') {
          record.tried = [...(record.tried ?? []), attempt];
          if (!lock.stillHeld()) throw new Error('미션 상태 잠금을 잃어 시도 저장을 중단했습니다');
          atomicJson(safeRecordPath(root, missionId), record);
        }
        return record;
      });
    },
    setPids(missionId: string, pids: { workerPid?: number; agentPid?: number }): Promise<MissionOutRecord> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record) throw new Error(`미션을 찾을 수 없습니다: ${missionId}`);
        if (record.status === 'running') {
          Object.assign(record, pids, { updatedAt: now().toISOString() });
          if (!lock.stillHeld()) throw new Error('미션 상태 잠금을 잃어 PID 저장을 중단했습니다');
          atomicJson(safeRecordPath(root, missionId), record);
        }
        return read(missionId)!;
      });
    },
    cancel(missionId: string): Promise<MissionCancelResult> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record) throw new Error(`미션을 찾을 수 없습니다: ${missionId}`);
        if (record.status === 'running' && record.shipping) {
          throw new MissionReplyStateError(409, 'HQ shipment is in progress. Check the mission status for its result.');
        }
        const transitioned = record.status === 'running';
        if (transitioned) {
          record.status = 'cancelled';
          record.updatedAt = now().toISOString();
          delete record.pendingFinalReply;
          delete record.doneReceived;
          delete record.result;
          if (!lock.stillHeld()) throw new Error('미션 상태 잠금을 잃어 취소를 저장하지 않았습니다');
          atomicJson(safeRecordPath(root, missionId), record);
        }
        return { record: read(missionId)!, transitioned };
      });
    },
  };
}

async function recoverInterruptedShipment(store: ReturnType<typeof createMissionOutStore>, record: MissionOutRecord): Promise<MissionOutRecord> {
  if (record.status !== 'running' || !record.shipping || !record.workerPid || isPidAlive(record.workerPid)) return record;
  let receipt: string | undefined;
  try { receipt = readFileSync(record.outputPath, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    receipt = publishedShipmentReceipt(record);
  }
  if (receipt && /^https?:\/\/[^\s]+\/pull\/\d+ · [a-f0-9]{40}\r?\n/.test(receipt)) {
    if (!record.doneReceived) {
      try { await store.reply(record.missionId, receipt, true, { source: 'mission-worker' }); }
      catch (error) {
        // A simultaneous status read may have committed the same final reply.
        if (!(error instanceof MissionReplyStateError && error.status === 409)) throw error;
      }
    }
    return store.complete(record.missionId);
  }
  return store.finish(record.missionId, {
    status: 'failed',
    error: `HQ shipment outcome is unknown for mission ${record.missionId}. Check HQ for its mission branch and PR before retrying.`,
  });
}

const missionSpawnFailures = new WeakMap<Error, number>();
export type MissionAgentResult = { code: number | null; stderr?: string; failureClass?: string; turns?: number; /** provider work frames · null = not provable */ items?: number | null };
type MissionAttemptLine = { token: string; attemptId: string; finalLineId: string; agent: 'codex' | 'claude'; nexusUrl: string };
export type MissionAgentRunner = (record: MissionOutRecord, prompt: string, line?: MissionAttemptLine) => Promise<MissionAgentResult>;

function startupClass(result: MissionAgentResult): string | undefined {
  if (result.code === 0 || result.turns !== 0) return undefined;
  const text = `${result.failureClass ?? ''} ${result.stderr ?? ''}`;
  if (/handshake.*(?:timeout|timed out)|timeout-at-handshake/i.test(text)) return 'timeout-at-handshake';
  if (/gatekeeper/i.test(text)) return 'gatekeeper';
  if (/auth|login|log.in|sign.in|signed.out|unauthorized|not.logged.in/i.test(text)) return 'auth';
  if (/unavailable|not.installed|ENOENT|command not found/i.test(text)) return 'unavailable';
  return undefined;
}

/** The agy hand receives one leading directive and submits via the output file. */
type AgyMissionPromptInput = Pick<MissionOutRecord, 'prompt' | 'outputPath'>;

function renderAgyMissionPrompt({ prompt, outputPath }: AgyMissionPromptInput): string {
  return `Directive: Complete the task below, write your final answer to ${JSON.stringify(outputPath)}, then end the turn immediately.\n\n${prompt}`;
}

async function createObservedMissionOutStore(root: string, category = 'agent-mission') {
  const { registerStandaloneLogSink } = await import('../domains/standalone-log-sink.js');
  await registerStandaloneLogSink('agent-mission');
  return createMissionOutStore(root, { emit: (event) => debug.log(category, 'reply', event) });
}

/** The mission body order: the same policy rows `handler:body` reads (copilot-goal bodies × mix body_fallback live weights) — first = the asked body. */
export type MissionBodyOrder = (first: MissionAgent) => MissionAgent[];
async function policyBodyOrder(first: MissionAgent): Promise<MissionAgent[]> {
  // MISSION-AGENT-GROK (no shadow): a grok mission ends on grok or fails — a failed login must never read as a grok completion by running codex.
  if (first === 'grok') return ['grok'];
  const { loadBodyHandlerPolicy, nextBodies, liveFallbackWeights } = await import('../graph-runner/body-handler.js');
  const { loadHeteroBodyContract } = await import('../kit/hetero-body/contract.js');
  return nextBodies(loadBodyHandlerPolicy(), loadHeteroBodyContract(), 'code', first, liveFallbackWeights())
    .filter((body): body is MissionAgent => body === 'agy' || body === 'claude' || body === 'codex');
}

/** MISSION-BODY-ROTATE-ON-NO-PROGRESS — what a body left in the mission's folder: its git HEAD and whether the tree has edits. */
export type MissionProgressProbe = (cwd: string) => { readonly head: string; readonly dirty: boolean } | null;
const gitProgress: MissionProgressProbe = (cwd) => {
  const git = (...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }); // not-policy: a local git read bound
  const head = git('rev-parse', 'HEAD');
  if (head.status !== 0) return null;
  const status = git('status', '--porcelain');
  return { head: head.stdout.trim(), dirty: status.status === 0 ? status.stdout.trim() !== '' : true };
};

/** Worker seams: the body order, plus the HQ relay mission's own deps (env · slots · relay client) when the agent is acp-hq-relay. */
export type MissionWorkerDeps = {
  bodyOrder?: MissionBodyOrder;
  /** MISSION-BODY-ROTATE-ON-NO-PROGRESS: the work tree's HEAD and whether it has edits (null = not a git work tree) — default: git. */
  progress?: MissionProgressProbe;
  relay?: Parameters<typeof import('./hq-relay-mission.js').prepareHqRelayMission>[1];
};
export async function runMissionOutWorker(root: string, missionId: string, runAgent?: MissionAgentRunner, deps: MissionWorkerDeps = {}): Promise<void> {
  const store = await createObservedMissionOutStore(root);
  const record = store.read(missionId);
  if (!record || record.status !== 'running') return;
  let releaseRelay: (() => void) | undefined;
  try {
    await store.setPids(missionId, { workerPid: process.pid });
    if (store.read(missionId)?.status !== 'running') return;
    const basePrompt = record.agent === 'acp-hq-relay'
      ? record.prompt
      : record.agent === 'agy'
        ? renderAgyMissionPrompt(record)
        : `${record.prompt}${renderMissionAgentInstructions(missionId, root)}\n\nWrite the final answer to the requested output file: ${record.outputPath}`;
    const relay = record.agent === 'acp-hq-relay' && !runAgent
      ? await (await import('./hq-relay-mission.js')).prepareHqRelayMission(record, deps.relay)
      : undefined;
    releaseRelay = relay?.release;
    const runner = relay?.run ?? runAgent ?? createProcessAgentRunner(root);
    let currentPrompt = basePrompt;
    let currentRecord = record;
    let currentLine: MissionAttemptLine | undefined;
    const nexusUrl = process.env.ELANOUS_NEXUS_URL?.trim();
    let firstAttempt = true;
    const runAttempt = async (attemptRecord: MissionOutRecord, prompt: string): Promise<MissionAgentResult> => {
      const lines = createMissionLineStore(root);
      const token = process.env.ELANOUS_HAND_TOKEN?.trim();
      const attemptId = process.env.ELANOUS_HAND_ATTEMPT_ID?.trim();
      const finalLineId = process.env.ELANOUS_HAND_FINAL_LINE_ID?.trim();
      const attemptLineAgent = missionLineAgent(attemptRecord.agent);
      if (firstAttempt && nexusUrl && token && attemptId && finalLineId && attemptLineAgent) {
        try {
          const authority = lines.authorize({ lineId: finalLineId, missionId, attemptId, agent: attemptLineAgent,
            type: 'final', source: 'mission-worker', text: 'credential validation' }, token);
          if (authority.finalLineId === finalLineId) {
            currentLine = { token, attemptId, finalLineId, agent: attemptLineAgent, nexusUrl };
          }
        } catch {
          // Ignore stale or foreign inherited credentials and mint a fresh attempt.
        }
        if (currentLine) {
          firstAttempt = false;
          return runner(attemptRecord, prompt, currentLine);
        }
      }
      firstAttempt = false;
      lines.revoke(missionId);
      currentLine = undefined;
      if (nexusUrl && attemptLineAgent) {
        const agent = attemptLineAgent;
        currentLine = { ...lines.issue({ missionId, attemptId: randomUUID(), agent,
          who: agent === 'claude' ? 'Claude' : 'Codex',
          what: record.prompt.replace(/\s+/g, ' ').trim().slice(0, 180) || 'hand mission' }), agent, nexusUrl };
      }
      return runner(attemptRecord, prompt, currentLine);
    };
    // The HQ relay is its own brain door (its fallback ladder lives in the relay client) — it is not a policy body.
    const bodies = record.agent === 'acp-hq-relay' ? [record.agent] : deps.bodyOrder ? deps.bodyOrder(record.agent) : await policyBodyOrder(record.agent);
    let result: MissionAgentResult = { code: 1, stderr: 'no body available' };
    let bodiesExhausted = false;
    // One run of a body → its result (a missing lease / a spawn failure is a start failure, anything else propagates).
    const attemptBody = async (attemptRecord: MissionOutRecord, prompt: string): Promise<MissionAgentResult> => {
      try { return await runAttempt(attemptRecord, prompt); }
      catch (error) {
        if (error instanceof MissionLeaseMissingError || error instanceof StaticLeaseExpiredError) {
          return { code: 1, stderr: error.message, failureClass: 'auth', turns: 0 };
        } else if (error instanceof Error && missionSpawnFailures.has(error)) {
          return { code: 1, stderr: String(error), failureClass: 'unavailable', turns: missionSpawnFailures.get(error) };
        }
        throw error;
      }
    };
    // MISSION-AUTO-HARVEST-FU2 (#46686 r2 edge 2): EVERY run — a body try and a headless-correction rerun alike — appends its structural
    // end, so the last `tried` row is the last run (the harvester judges the mission from that row only).
    const recordTry = async (body: MissionAgent, attempt: MissionAgentResult, noProgress = false): Promise<string | undefined> => {
      const failureClass = noProgress ? 'no-progress' : startupClass(attempt);
      const why = redactSecretText(attempt.stderr?.trim() || (attempt.code === 0 ? 'completed' : `exit ${String(attempt.code)}`));
      const output = existsSync(record.outputPath) && statSync(record.outputPath).size > 0;
      await store.appendTry(missionId, { body, class: noProgress ? 'no-progress' : attempt.code === 0 ? 'completed' : failureClass ?? attempt.failureClass ?? 'failed', why,
        code: attempt.code, items: attempt.items ?? null, output });
      return failureClass;
    };
    const probe = deps.progress ?? gitProgress;
    const rejectEmptyTurn = (attempt: MissionAgentResult, before: ReturnType<MissionProgressProbe>, after: ReturnType<MissionProgressProbe>): MissionAgentResult => {
      // M5-ONE-TURN-ZERO-COMMIT-FAIL: an answer file or dirty tree is not a commit.
      // Only measured one-turn git attempts qualify; unknown evidence is not zero.
      if (attempt.code !== 0 || attempt.turns !== 1 || !before || !after || before.head !== after.head) return attempt;
      return { ...attempt, code: 1, failureClass: 'no-progress', stderr: 'One turn ended without a commit. Retry with another body or hand off for investigation.' };
    };
    for (let i = 0; i < bodies.length; i++) {
      if (store.read(missionId)?.status !== 'running') return;
      currentRecord = { ...record, agent: bodies[i]! };
      const before = probe(record.cwd);
      result = await attemptBody(currentRecord, currentPrompt);
      // Probe the final body too: exhausted empty turns must persist as failed.
      const after = before && result.code === 0 ? probe(record.cwd) : null;
      result = rejectEmptyTurn(result, before, after);
      const answered = existsSync(record.outputPath) && statSync(record.outputPath).size > 0;
      const noProgress = result.failureClass === 'no-progress' || (!!before && !!after && after.head === before.head && !after.dirty && !answered && startupClass(result) === undefined);
      const failureClass = await recordTry(currentRecord.agent, result, noProgress);
      const why = redactSecretText(result.stderr?.trim() || (result.code === 0 ? 'completed' : `exit ${String(result.code)}`));
      // A submitted final reply closes this mission's reply ledger. Fail it rather than
      // allowing a replacement body to publish the rejected body's pending answer.
      if (failureClass && (i + 1 >= bodies.length || store.read(missionId)?.doneReceived)) bodiesExhausted = true;
      if (!failureClass || bodiesExhausted || store.read(missionId)?.status !== 'running') break;
      // A failed body may have written a partial answer; it cannot validate the next body.
      try { unlinkSync(record.outputPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      appendMissionWorkerEvent(root, missionId, { kind: 'tool', name: 'body.swapped', phase: 'end', summary: `${currentRecord.agent} → ${bodies[i + 1]}: ${why}` });
    }
    const rerunBudget = headlessCorrectionRerunBudget();
    let reruns = 0;
    // A start failure that used up every body ends here: each body runs once, the last reason goes to a human.
    while (!bodiesExhausted && reruns < rerunBudget) {
      const liveRecord = store.read(missionId);
      if (!liveRecord || liveRecord.status !== 'running') break;
      const pendingCorrections = readPendingHeadlessCorrections(root, missionId);
      if (pendingCorrections.length === 0) break;
      markHeadlessCorrectionsConsumed(root, missionId, pendingCorrections.map((entry) => entry.lineId));
      appendMissionWorkerEvent(root, missionId, {
        kind: 'state',
        state: 'working',
        message: `applying ${pendingCorrections.length} headless parent correction(s) (rerun ${reruns + 1}/${rerunBudget})`,
      });
      currentRecord = { ...liveRecord, agent: currentRecord.agent };
      currentPrompt = renderHeadlessCorrectionPrompt(basePrompt, pendingCorrections);
      reruns += 1;
      // Only the corrected attempt's answer can count as output or be delivered.
      try { unlinkSync(record.outputPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const before = probe(record.cwd);
      result = await attemptBody(currentRecord, currentPrompt);
      result = rejectEmptyTurn(result, before, before && result.code === 0 ? probe(record.cwd) : null);
      await recordTry(currentRecord.agent, result, result.failureClass === 'no-progress');
    }
    if (result.code !== 0) throw new Error(`agent exited with code ${String(result.code)}${result.stderr?.trim() ? `: ${result.stderr.trim()}` : ''}${bodiesExhausted ? '\nAll mission bodies failed to start or make progress; human intervention required.' : ''}`);
    if (!relay && (!existsSync(record.outputPath) || statSync(record.outputPath).size === 0)) throw new Error('결과 파일이 없어 미션을 실패 처리했습니다');
    const latest = relay && !relay.blocked ? await store.beginShipment(missionId) : store.read(missionId);
    if (!latest || latest.status !== 'running') return;
    if (relay && !relay.blocked) {
      appendMissionWorkerEvent(root, missionId, { kind: 'state', state: 'working', message: 'HQ shipment in progress' });
      await relay.publish();
    }
    if (relay && (!existsSync(record.outputPath) || statSync(record.outputPath).size === 0)) throw new Error('결과 파일이 없어 미션을 실패 처리했습니다');
    if (!latest.doneReceived) {
      const finalText = readFileSync(record.outputPath, 'utf8');
      const lineToken = currentLine?.token;
      const lineAttemptId = currentLine?.attemptId;
      const lineId = currentLine?.finalLineId || randomUUID();
      const persistedFinal = lineAttemptId
        ? store.replies(missionId).find((event) => event.done && event.attemptId === lineAttemptId)
        : undefined;
      const lineAgent = missionLineAgent(currentRecord.agent);
      if (persistedFinal) {
        // NEXUS may have durably appended the final row but lost its HTTP
        // response. Reuse that row; never append a second terminal event.
      } else if (lineToken && lineAttemptId && lineAgent) {
        try {
          await postMissionLineEvent({ lineId, missionId, attemptId: lineAttemptId, agent: lineAgent, type: 'final', source: 'mission-worker', text: finalText, state: 'completed' }, { env: { ...process.env, ELANOUS_HAND_TOKEN: lineToken, ELANOUS_NEXUS_URL: currentLine!.nexusUrl } });
        } catch (error) {
          if (error instanceof MissionLineHttpError && error.status < 500) throw error;
          // The local mission ledger is the durability boundary. NEXUS is an
          // observation/transport edge; an unavailable daemon must not turn a
          // valid output file into a lost final reply.
          debug.log('agent-mission', 'line-ingress-fallback', { missionId, error: redactSecretText(String(error)) });
          const racedFinal = store.replies(missionId).find((event) => event.lineId === lineId);
          if (!racedFinal) await store.reply(missionId, finalText, true, {
            lineId, attemptId: lineAttemptId, agent: lineAgent, lineType: 'final', source: 'mission-worker', state: 'completed',
            ...(store.replies(missionId).length === 0 ? { who: lineAgent === 'claude' ? 'Claude' : 'Codex', what: record.prompt.replace(/\s+/g, ' ').trim().slice(0, 180) || 'hand mission' } : {}),
          });
        }
      } else await store.reply(missionId, finalText, true, lineAgent ? { agent: lineAgent } : undefined);
    }
    await store.complete(missionId);
    appendMissionWorkerEvent(root, missionId, { kind: 'state', state: 'done' });
    appendMissionWorkerEvent(root, missionId, { kind: 'result', ok: true, artifacts: [toWorkerArtifact(record.targetOutputPath)] });
  } catch (e) {
    const latest = store.read(missionId);
    if (latest?.status === 'running') {
      const redactedError = redactSecretText(String(e)).replace(record.outputPath, '[internal output]').replace(record.targetOutputPath, '[output]');
      try {
        await store.finish(missionId, {
          status: 'failed',
          error: redactedError,
        });
        appendMissionWorkerEvent(root, missionId, { kind: 'state', state: 'failed', message: redactedError });
        appendMissionWorkerEvent(root, missionId, { kind: 'result', ok: false, summary: redactedError });
      } catch (stateError) {
        debug.log('agent-mission', 'terminal-write-failed', { missionId, error: redactSecretText(String(stateError)) }, { level: 'error' });
      }
    }
  } finally {
    // The attempt credential belongs to this worker job, including failure and
    // cancellation paths. Revocation is idempotent when a final line already
    // closed the token at the NEXUS ingress.
    releaseRelay?.();
    createMissionLineStore(root).revoke(missionId);
  }
}

// MISSION-AUTO-HARVEST-FU2 (#46686 r2 edge 1): a try's provider item count is provable only while every stdout frame is a kind we know
// (claude stream-json · codex exec --json). A valid JSON frame of any other kind may be provider work in a new shape → the count is
// unknown (items null · the harvester withholds judgment), never 0 (which reads as «the provider never worked» → relaunch/degrade).
const PROVIDER_WORK_FRAMES: ReadonlySet<string> = new Set(['assistant', 'stream_event', 'item.started', 'item.completed']);
const KNOWN_NON_WORK_FRAMES: ReadonlySet<string> = new Set(['system', 'user', 'result', 'thread.started', 'turn.started', 'turn.completed', 'turn.failed', 'item.updated', 'error']);

/** FLEET-CODEX-OUTPUT-SYMLINK (12-21 07:3x KST): codex-cli 0.173 refuses `--output-last-message` under a symlinked directory
 *  («Failed to open last message file …: Not a directory (os error 20)») — aws5's `~/fleet-work` → `/data/fleet-work` carded
 *  26 of 30 fleet missions in 3 h. The internal output file's directory is resolved to its real path once, at creation (the
 *  target the caller named is kept as given); a directory that does not exist yet keeps the given path. */
export function canonicalOutputPath(abs: string): string {
  try { return join(realpathSync(dirname(abs)), basename(abs)); } catch { return abs; }
}

/** MISSION-AGENT-GROK: headless single-turn on the subscription login · prompt arrives on stdin · every tool auto-approved like the PTY backend. */
export const GROK_MISSION_ARGS = ['-p', '--output-format', 'stream-json', '--always-approve'] as const;
/** The xAI API-key door stays shut: key vars removed and the CLI told to ignore any key auth (same as grokBackend). */
export function scrubGrokBillingEnv(env: Record<string, string | undefined>): void {
  for (const key of ['XAI_API_KEY', 'GROK_API_KEY', 'GROK_CODE_XAI_API_KEY']) delete env[key];
  env.GROK_DISABLE_API_KEY_AUTH = '1';
}

export function createProcessAgentRunner(root: string, spawnProcess: typeof spawn = spawn, baseEnv: Readonly<Record<string, string | undefined>> = process.env, codexHomePorts?: LiveCodexHomePorts): MissionAgentRunner {
  return async (record, prompt, line) => {
    if (record.agent === 'acp-hq-relay') throw new Error('HQ relay requires the mission worker');
    if (record.agent === 'agy') return (await import('./agy-acp-mission.js')).runAgyAcpMission(root, record, prompt, { baseEnv });
    const scratch = registerMissionScratch(record.missionId);
    try {
      return await runChild({ ...record, agent: record.agent }, prompt + '\nUse $TMPDIR for all temporary working copies. It is removed on exit.', line, scratch.path);
    } finally {
      try { scratch.release(); }
      catch (error) { debug.log('agent-mission', 'scratch-cleanup-failed', { missionId: record.missionId, error: String(error) }, { level: 'error' }); }
    }
  };

  async function runChild(record: MissionOutRecord & { agent: MissionCliAgent }, prompt: string, line: MissionAttemptLine | undefined, path: string): Promise<MissionAgentResult> {
    // --skip-git-repo-check: a mission folder may be a plain folder (대표 12-04 09:53) — codex refuses it otherwise
    const backend = record.agent === 'codex'
      ? { command: 'codex', args: ['exec', '--json', '--skip-git-repo-check', '--approve-for-me', '--output-last-message', record.outputPath, '-'] }
      : record.agent === 'grok'
        ? { command: 'grok', args: [...GROK_MISSION_ARGS] }
        : { command: 'claude', args: ['-p', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions'] };
    const env = missionChildEnv(root, record.missionId, baseEnv, line, record.agent);
    env.TMPDIR = env.TMP = env.TEMP = path;
    // CODEX-CLI-BODY-ACCOUNT-HOME: the account (pin · else lowest pace) → its CODEX_HOME (llm/accounts.yaml homes) before the login probe.
    if (record.agent === 'codex') applyCodexCliHome(env as Record<string, string | undefined>, baseEnv, codexHomePorts);
    // MISSION-LEASE-NATIVE: the host's subscription login first (no key) · a static lease only where no native login exists.
    const auth = resolveMissionCliAuth(root, record.agent, env);
    if (auth.kind === 'lease') env[auth.envName] = auth.value;
    debug.log('agent-mission', 'credential-resolved', {
      missionId: record.missionId, agent: record.agent, source: auth.kind,
      ...(auth.kind === 'lease' ? { leaseId: auth.lease.leaseId } : { probe: auth.probe }),
    });
    if (record.agent === 'grok') scrubGrokBillingEnv(env);
    const secret = auth.kind === 'lease' ? auth.value : undefined;
    const jsonCredential = secret ? JSON.stringify(secret).slice(1, -1) : '';
    const redactCredential = (text: string): string => {
      if (!secret) return text;
      // Normalize JSON escapes before masking so parsed worker events and raw diagnostics agree.
      const trimmed = text.trimStart();
      if (text.includes('\\') && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
        try {
          const normalized = JSON.stringify(JSON.parse(text));
          if (normalized.includes(jsonCredential)) return normalized.replaceAll(jsonCredential, '[redacted]');
        } catch { /* Incomplete or non-JSON diagnostics still get literal redaction. */ }
      }
      return text.replaceAll(secret, '[redacted]');
    };
    // MISSION-NAME-ONE: capture stdout into contract WorkerEvents (never drop stdout with 'ignore').
    let child: ReturnType<typeof spawn>;
    try { child = spawnProcess(backend.command, backend.args, { cwd: record.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) {
      if (error instanceof Error && ['ENOENT', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) missionSpawnFailures.set(error, 0);
      throw error;
    }
    // 0 = proven not started (only pre-provider frames: system init · thread.started · error) · 1 = provider work seen · unknown frames = undefined (never swapped)
    let turns: 0 | 1 = 0;
    // provider work frames (assistant text · item started/completed) — `turn.started` is not work: codex sends it before the provider
    // answers (a 401 run is thread.started · turn.started · error · turn.failed) · a non-JSON line or a JSON frame of an unknown kind
    // makes the count unprovable (null · judgment withheld)
    let items = 0; let itemsKnown = true;
    let unknownFrame = false;
    let liveState: WorkerState = 'working';
    appendMissionWorkerEvent(root, record.missionId, { kind: 'state', state: 'working' });
    // claude -p ends its turn with a {"type":"result"} line but stays alive while a background shell it started still runs
    // (live 12-04: a filesystem-wide browser search held a finished mission «running» for minutes) — the result line ends
    // the turn; a child still alive after the grace is stopped.
    let resultReaper: ReturnType<typeof setTimeout> | undefined;
    const reapAfterResult = (line: string): void => {
      if (record.agent !== 'claude' || resultReaper || !line.startsWith('{"type":"result"')) return;
      resultReaper = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* already exited */ } }, 10_000); // not-policy: turn-end grace
      resultReaper.unref?.();
    };
    const emitStreamLine = (stream: 'stdout' | 'stderr', rawLine: string): void => {
      const line = redactCredential(rawLine);
      if (stream === 'stdout') {
        reapAfterResult(line.trim());
        try {
          const event = JSON.parse(line) as { type?: string; subtype?: string };
          if (typeof event.type === 'string' && PROVIDER_WORK_FRAMES.has(event.type)) items += 1;
          else if (typeof event.type !== 'string' || !KNOWN_NON_WORK_FRAMES.has(event.type)) itemsKnown = false;
          if (event.type === 'assistant' || event.type === 'stream_event' || event.type === 'item.started' || event.type === 'item.completed' || event.type === 'turn.started') turns = 1;
          else if (!((event.type === 'system' && event.subtype === 'init') || event.type === 'thread.started' || event.type === 'error')) unknownFrame = true;
        } catch { if (line.trim()) { turns = 1; itemsKnown = false; } }
      }
      if (stream === 'stderr') stderrTail = `${stderrTail}${line}\n`.slice(-4000);
      for (const event of parseMissionStreamWorkerEvents(line, stream, liveState)) {
        appendMissionWorkerEvent(root, record.missionId, event);
        if (event.kind === 'state') liveState = event.state;
      }
    };
    let stdoutBuf = '';
    let stderrBuf = '';
    const feedStream = (stream: 'stdout' | 'stderr', chunk: string): void => {
      const combined = (stream === 'stdout' ? stdoutBuf : stderrBuf) + chunk;
      const lines = combined.split(/\r?\n/);
      const tail = lines.pop() ?? '';
      if (stream === 'stdout') stdoutBuf = tail;
      else stderrBuf = tail;
      for (const line of lines) emitStreamLine(stream, line);
    };
    const flushStreams = (): void => {
      if (stdoutBuf.trim()) emitStreamLine('stdout', stdoutBuf);
      stdoutBuf = '';
      if (stderrBuf.trim()) emitStreamLine('stderr', stderrBuf);
      stderrBuf = '';
    };
    let stderrTail = '';
    let spawnFailure: Error | undefined;
    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { feedStream('stdout', chunk); });
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        feedStream('stderr', chunk);
      });
    }
    const processOutcome = new Promise<{ code?: number | null; error?: Error }>((resolveExit) => {
      child.once('error', (error: Error) => {
        flushStreams();
        if (['ENOENT', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) missionSpawnFailures.set(error, turns);
        spawnFailure = error;
        resolveExit({ error });
      });
      child.once('close', (code) => { flushStreams(); if (resultReaper) clearTimeout(resultReaper); resolveExit({ code: resultReaper && code === null ? 0 : code }); });
    });
    if (child.pid) await createMissionOutStore(root).setPids(record.missionId, { agentPid: child.pid });
    if (spawnFailure) throw spawnFailure;
    child.stdin?.end(prompt);
    const outcome = await processOutcome;
    if (outcome.error) throw outcome.error;
    const code = outcome.code ?? null;
    return { code, stderr: redactSecretText(stderrTail), ...(code !== 0 ? { turns: turns === 0 && unknownFrame ? undefined : turns, items: itemsKnown ? items : null } : {}) };
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function renderMissionAgentInstructions(missionId: string, storeRoot: string): string {
  const rootArg = `--config-dir ${shellQuote(resolve(storeRoot))}`;
  const missionArg = `--mission ${missionId}`;
  return [
    '',
    'Elanous mission reply contract:',
    `- Send progress or a question with: eln ${rootArg} mission reply ${missionArg} "<message>"`,
    `- When the task is complete, send the final answer with: eln ${rootArg} mission reply ${missionArg} --done "<final answer>"`,
    `- Inspect this mission with: eln ${rootArg} mission status ${missionId} --json`,
    '- Keep the reply concise. Do not report a filesystem path as the result.',
  ].join('\n');
}

const missionUsage = {
  command: 'eln mission',
  commands: {
    run: {
      args: [], flags: [`--agent ${missionAgents.join('|')}`, '--prompt <text>|--prompt-file <path>', '--out <path>', '--linear-issue-id <id>', '--dry-run', '--output-format json'],
      responseSchema: { type: 'object', required: ['id', 'missionId', 'status'], properties: { id: { type: 'string', format: 'uuid' }, missionId: { type: 'string', format: 'uuid' }, status: { const: 'running' }, artifacts: { type: 'array', items: { type: 'string' } } } },
    },
    status: {
      args: ['<id>'],
      responseSchema: { type: 'object', required: ['id', 'missionId', 'status', 'artifacts', 'replies'], properties: { id: { type: 'string', format: 'uuid' }, missionId: { type: 'string', format: 'uuid' }, status: { enum: ['running', 'done', 'cancelled', 'failed', 'timeout'] }, workerState: { type: 'object', required: ['state'], properties: { state: { enum: ['working', 'idle', 'needs-approval', 'done', 'failed', 'stalled'] }, reason: { type: 'string' } } }, body: { type: 'string' }, artifacts: { type: 'array', items: { type: 'string' } }, replies: { type: 'array', items: { $ref: '#/events/mission.reply' } }, result: { type: 'string' }, lockStale: { type: 'boolean' }, error: { type: 'string' }, tried: { type: 'array', items: { type: 'object', required: ['body', 'class', 'why'], properties: { body: { type: 'string' }, class: { type: 'string' }, why: { type: 'string' }, code: { type: ['integer', 'null'] }, items: { type: ['integer', 'null'] }, output: { type: 'boolean' } } } } } },
    },
    handoff: {
      args: ['<destinationPane>', '<message>'],
      description: 'Send a message from the current desktop pane to another active pane.',
    },
    reply: {
      args: ['[missionId]', '[text|stdin]'], flags: ['--mission <missionId>', '--done', '--kind <kind>', '--defaults <text>', '--deadline <value>', '--reply-to <sequence>', '--scope <text>', '--[no-]stop', '--priority <value>'],
      responseSchema: { type: 'object', required: ['missionId', 'accepted', 'sequence', 'done'], properties: { missionId: { type: 'string', format: 'uuid' }, accepted: { const: true }, sequence: { type: 'integer', minimum: 1 }, done: { type: 'boolean' } } },
    },
    correct: {
      args: ['[missionId]', '[text|stdin]'], flags: ['--mission <missionId>', '--scope <text>', '--[no-]stop', '--priority <value>', '--reply-to <sequence>', '--actor <agent|human>', '--run-id <runId>', '--pty-id <ptyId>'],
      responseSchema: { type: 'object', required: ['missionId', 'ok', 'recorded', 'delivered'], properties: { missionId: { type: 'string', format: 'uuid' }, ok: { type: 'boolean' }, recorded: { type: 'boolean' }, delivered: { type: 'boolean' }, delivery: { enum: ['headless-apply', 'pty-arbiter', 'record-only', 'ask-ledger'] }, lineId: { type: 'string' }, stopped: { type: 'boolean' }, state: { type: 'string' }, reason: { type: 'string' } } },
    },
    relaunch: {
      args: ['<missionId>'], flags: [`--agent ${missionAgents.join('|')}`],
      description: 'Start an ended mission again on another agent — the same prompt, folder and output (MISSION-AUTO-HARVEST C2).',
      responseSchema: { type: 'object', required: ['id', 'missionId', 'status'], properties: { id: { type: 'string', format: 'uuid' }, missionId: { type: 'string', format: 'uuid' }, status: { const: 'running' }, artifacts: { type: 'array', items: { type: 'string' } } } },
    },
    cancel: {
      args: ['<missionId>'],
      responseSchema: { type: 'object', required: ['missionId', 'status', 'cancelled'], properties: { missionId: { type: 'string', format: 'uuid' }, status: { enum: ['running', 'done', 'cancelled', 'failed', 'timeout'] }, workerState: { type: 'object', required: ['state'], properties: { state: { enum: ['working', 'idle', 'needs-approval', 'done', 'failed', 'stalled'] }, reason: { type: 'string' } } }, cancelled: { type: 'boolean' } } },
    },
  },
  events: { 'mission.reply': { type: 'object', required: ['type', 'missionId', 'sequence', 'text', 'done', 'createdAt'], properties: { type: { const: 'mission.reply' }, missionId: { type: 'string', format: 'uuid' }, sequence: { type: 'integer' }, replyTo: { type: 'integer', minimum: 1 }, runId: { type: 'string' }, ptyId: { type: 'string' }, text: { type: 'string' }, done: { type: 'boolean' }, createdAt: { type: 'string', format: 'date-time' }, kind: { type: 'string', description: 'Reserved kinds: ask, answer, correct.' }, defaults: { type: 'string' }, deadline: { type: 'string' }, scope: { type: 'string' }, stop: { type: 'boolean' }, priority: { type: 'string' } } } },
  replyContract: 'Use `eln --config-dir <storeRoot> mission reply --mission <missionId> <text> [--kind ask|answer|correct]` for replies and `eln --config-dir <storeRoot> mission reply --mission <missionId> --done <text>` for the final answer.',
  agentInstructionBlock: [
    'You can send durable progress and final answers to Elanous with `eln mission reply`.',
    'Use `eln --config-dir <storeRoot> mission reply --mission <missionId> "<message>"` for progress/questions.',
    'Ask for a decision with `--kind ask --defaults <fallback>`; include question and options in the text. An unanswered ask defaults after ten minutes. Ask at most three times, then continue with available information or rewrite the task.',
    'Example: `eln --config-dir <storeRoot> mission reply --mission <missionId> --kind ask --defaults main "Which base should I use? Options: main or release/2.4."` blocks until HandReply or the deadline.',
    'For a correction, include --scope, --stop, and --priority; corrections require a bound child run and PTY.',
    'Finish with `eln --config-dir <storeRoot> mission reply --mission <missionId> --done "<final answer>"`.',
    'Use `eln --config-dir <storeRoot> mission status <missionId>` to inspect the interaction; do not return output file paths.',
  ].join('\n'),
};

export function registerMissionOutCommand(program: Command, deps: {
  stateRoot?: () => string;
  emit?: (event: MissionReplyEvent) => void;
  replyLogCategory?: string;
  readStdin?: () => Promise<string>;
  write?: (text: string) => void;
  error?: (text: string) => void;
  startWorker?: (root: string, missionId: string) => number;
  /** Test seam; production resolves the registered current NEXUS endpoint. */
  resolveNexusUrl?: () => string | null;
  handoffEnv?: Readonly<Record<string, string | undefined>>;
} = {}): Command {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const error = deps.error ?? ((text) => process.stderr.write(text));
  const root = async (): Promise<string> => deps.stateRoot ? deps.stateRoot() : (await import('../instance/resolve.js')).effectiveInstanceRoot();
  const storeAt = async (observeReplies = false) => {
    const stateRoot = await root();
    if (deps.emit) return createMissionOutStore(stateRoot, { emit: deps.emit });
    return observeReplies ? createObservedMissionOutStore(stateRoot, deps.replyLogCategory) : createMissionOutStore(stateRoot);
  };
  const observingStoreAt = async (stateRoot: string) => deps.emit
    ? createMissionOutStore(stateRoot, { emit: deps.emit })
    : createObservedMissionOutStore(stateRoot, deps.replyLogCategory);
  const replyStoreAt = async (missionId: string) => {
    const missionContext = missionContextForEnv(process.env, missionId);
    return missionContext ? observingStoreAt(missionContext.storeRoot) : storeAt(true);
  };
  const syncAcceptedLinearReply = async (store: ReturnType<typeof createMissionOutStore>, missionId: string, event: MissionReplyEvent): Promise<void> => {
    try {
      const linkedMission = store.read(missionId);
      if (!linkedMission?.linearLink) return;
      const latestLine = (): { lineType: string; sequence: number } | undefined => store.replies(missionId)
        .filter(reply => reply.lineType === 'progress' || reply.lineType === 'final')
        .sort((a, b) => b.sequence - a.sequence)
        .map(reply => ({ lineType: reply.lineType!, sequence: reply.sequence }))[0];
      const missionContext = missionContextForEnv(process.env, missionId);
      const lockRoot = missionContext?.storeRoot ?? await root();
      const { syncLinearMissionProgress } = await import('../intake-plane/linear-mission-sync.js');
      await syncLinearMissionProgress({
        link: linkedMission.linearLink, lineType: event.lineType, sequence: event.sequence, latestLine: latestLine(),
      }, { lockRoot, getLatestLine: async () => latestLine() });
    } catch (error) {
      debug.log('agent-mission', 'linear-progress-sync-setup-failed', {
        missionId, error: redactSecretText(String(error)),
      }, { level: 'warn' });
    }
  };
  const out = (opts: { json?: boolean; outputFormat?: string }, value: unknown): void => {
    write(opts.json || opts.outputFormat === 'json' ? `${JSON.stringify(value)}\n` : `${JSON.stringify(value, null, 2)}\n`);
  };
  const cmd = program.command('mission').description('Run a stateless agent mission and exchange replies by missionId');
  cmd.option('--usage', 'Print machine-readable mission command tree').action((opts: { usage?: boolean }) => {
    if (opts.usage) out({ json: true }, missionUsage);
    else error('사용법: eln mission --usage | run | status | reply | handoff | cancel');
  });

  cmd.command('handoff <destinationPane> <message>')
    .description(missionUsage.commands.handoff.description)
    .action(async (to: string, message: string) => {
      const { sendMissionPaneHandoff } = await import('./mission-pane-handoff.js');
      const result = await sendMissionPaneHandoff(to, message, deps.handoffEnv ?? process.env);
      out({ json: true }, result);
      if (!result.ok) process.exitCode = 1;
    });

  const refuse = (json: boolean, reason: string, code = 1): void => {
    process.exitCode = code;
    const message = redactSecretText(reason.trim());
    if (json) out({ json }, { refused: true, reason: message });
    else write(`REFUSED: ${message}\n`);
  };
  // Commander rejects malformed options before the action. Keep its output override local to run.
  const run = cmd.createCommand('run');
  cmd.addCommand(run);
  run.configureOutput({
    ...cmd.configureOutput(),
    outputError: message => {
      const args = cmd.args;
      refuse(args.includes('--json') || args.includes('--output-format=json')
        || args.some((arg, i) => arg === '--output-format' && args[i + 1] === 'json'), message);
    },
  })
    .option('--agent <name>', missionAgents.join(', '))
    .option('--prompt <text>', 'Mission prompt')
    .option('--prompt-file <path>', 'Read the prompt from a UTF-8 file')
    .option('--out <path>', 'Internal result file required for fail-closed completion')
    .option('--linear-issue-id <id>', 'Bind this mission to a verified DEMO subtask')
    .option('--dry-run', 'Resolve and print request without creating a job')
    .option('--json', 'Emit JSON')
    .option('--output-format <format>', 'text or json', 'text')
    .action(async (opts: { agent?: string; prompt?: string; promptFile?: string; out?: string; linearIssueId?: string; dryRun?: boolean; json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.run); return; }
      const json = !!opts.json || opts.outputFormat === 'json';
      if (!opts.agent) return refuse(json, '--agent is required', 2);
      if (!opts.out) return refuse(json, '--out is required', 2);
      if (!missionAgents.some(agent => agent === opts.agent)) return refuse(json, `--agent: ${missionAgents.join(' · ')}`, 2);
      if ((opts.prompt === undefined) === (opts.promptFile === undefined)) return refuse(json, 'Specify exactly one of --prompt and --prompt-file', 2);
      if (opts.outputFormat && !['text', 'json'].includes(opts.outputFormat)) return refuse(json, '--output-format must be text or json', 2);
      const advice: string[] = [];
      const printAdvice = () => { for (const line of advice) error(`advice: ${line}\n`); };
      let store: Awaited<ReturnType<typeof storeAt>> | undefined;
      let record: MissionOutRecord | undefined;
      try {
        const prompt = opts.promptFile ? readFileSync(resolve(opts.promptFile), 'utf8') : opts.prompt ?? '';
        if (!prompt.trim()) return refuse(json, 'The mission prompt is empty', 2);
        // User projects can share both the package name and AGENTS.md. Require actual mission source.
        const candidate = findElanousRepoRoot(process.cwd());
        const repoRoot = candidate && existsSync(join(candidate, 'AGENTS.md'))
          && existsSync(join(candidate, 'src/agent-mission/mission-out.ts')) ? candidate : undefined;
        const hqRoot = process.env.ELANOUS_HQ_ROOT?.trim() || inferHqRoot();
        // Outside a checkout, leave proof lookup to the lint kit's own repository root.
        if (repoRoot || statSync(join(hqRoot, 'seat-state'), { throwIfNoEntry: false })?.isDirectory()) {
          const { contractFromDocument } = await import('../kit/goal-contract/index.js');
          const { principlesDoor } = await import('../kit/principles-lint/live.js');
          principlesDoor('launch', { subject: 'goal', id: 'mission run', evidenceTags: [], contract: contractFromDocument(prompt), goalText: prompt, repoRoot }, { warn: line => advice.push(line) });
        }
        const targetOutputPath = resolve(opts.out);
        if (opts.dryRun) {
          printAdvice();
          out(opts, { agent: opts.agent, promptChars: prompt.length, outputConfigured: true, cwd: process.cwd(), resolved: true });
          return;
        }
        store = await storeAt();
        const linearLink = opts.linearIssueId
          ? await (await import('../intake-plane/linear-mission-sync.js')).resolveDemoLinearMissionLink(opts.linearIssueId)
          : undefined;
        const missionId = randomUUID();
        // FLEET-CODEX-OUTPUT-SYMLINK: the agent writes the internal file under the real directory · the reported target is unchanged
        const outputPath = canonicalOutputPath(`${targetOutputPath}.eln-mission-${missionId}.tmp`);
        record = store.create({ missionId, agent: opts.agent as MissionAgent, prompt, cwd: process.cwd(), outputPath, targetOutputPath, ...(linearLink ? { linearLink } : {}) });
        // Injected state roots are test fixtures: avoid discovering a global
        // daemon whose state belongs to another instance. Production callers
        // use effectiveInstanceRoot and resolve their registered NEXUS here.
        const candidateNexusUrl = process.env.ELANOUS_NEXUS_URL?.trim() || deps.resolveNexusUrl?.()
          || (deps.stateRoot ? null : (await import('../nexus/daemon-endpoint.js')).resolveDaemonEndpoint()?.baseUrl);
        let nexusUrl: string | null = null;
        if (candidateNexusUrl) {
          try {
            const parsed = new URL(candidateNexusUrl);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') nexusUrl = parsed.origin;
          } catch { /* invalid NEXUS configuration cannot receive a mission token */ }
        }
        // Credentials are issued by the worker for each actual body attempt.
        const { mkdirSync } = await import('node:fs');
        mkdirSync(dirname(targetOutputPath), { recursive: true });
        let workerPid: number;
        if (deps.startWorker) workerPid = deps.startWorker(await root(), record.missionId);
        else {
          const { spawn } = await import('node:child_process');
          const entry = process.argv[1];
          if (!entry) throw new Error('Cannot resolve the CLI entry point');
          const stateRoot = await root();
          const handEnv = missionChildEnv(stateRoot, record.missionId, { ...process.env, ELANOUS_NEXUS_URL: nexusUrl ?? undefined });
          // ELAN-WORKDIR-CONTRACT (mission scope): the hand's `eln mission reply` must reach THIS universe's eln, not the first
          // `eln` on PATH (12-03 gcp4: a test-universe child ran the installed eln). The contract's eln shim dir goes first on PATH;
          // a universe/stamp mismatch refuses the mission before any worker starts.
          const wd = await import('../worker/workdir-contract.js');
          const wpolicy = wd.loadElanWorkdirPolicy();
          const facts = wd.currentElanWorkdirFacts({ run: `mission-${record.missionId}`, repo: null });
          const body = wd.elanWorkdirBody(wd.resolveElanWorkdirContract(facts, wpolicy), record.missionId, { worktree: false });
          const pin = facts.installed && record.agent !== 'acp-hq-relay' ? resolvePinnedMissionWorker(facts, wpolicy) : null;
          const workerEnv = { ...handEnv, PATH: body.env.PATH, TMPDIR: body.env.TMPDIR, ELANOUS_ELN_BIN_DIR: body.eln.binDir,
            ...(pin ? { [MISSION_PINNED_ELN_BIN]: pin.eln.binDir } : {}),
          };
          // CODEX-CLI-BODY-ACCOUNT-HOME: the worker env drops ELANOUS_CODEX_ACCOUNT — a parent pin travels as the kept CODEX_HOME.
          if (record.agent === 'codex') pinCodexWorkerHome(workerEnv, process.env);
          const verdict = wd.validateElanWorkdirContract({ ...body, env: workerEnv }, {
            scope: 'mission', policy: wpolicy, extraEnv: MISSION_GENERATED_ENV_KEYS,
          });
          if (!verdict.ok) throw new Error(wd.elanWorkdirRefusalLine(verdict));
          wd.materializeElanWorkdir(body);
          if (pin) {
            wd.materializeElanWorkdir(pin);
            debug.log('agent-mission', 'worker-install-pinned', { missionId: record.missionId, runtimeRoot: pin.eln.runtimeRoot });
          }
          const args = [pin?.eln.argv[1] ?? entry, 'mission', '__worker', record.missionId];
          const options = { cwd: record.cwd, detached: true };
          const child = record.agent === 'acp-hq-relay'
            ? Bun.spawn([process.execPath, ...args], {
              ...options, stdio: ['ignore', 'ignore', 'ignore'],
              env: (await import('./hq-relay-mission.js')).relayMissionWorkerEnv(workerEnv),
            })
            : spawn(process.execPath, args, { ...options, stdio: 'ignore', env: workerEnv });
          if (!child.pid) throw new Error('Mission worker did not return a PID');
          child.unref();
          workerPid = child.pid;
        }
        await store.setPids(record.missionId, { workerPid });
        printAdvice();
        out(opts, { id: record.missionId, missionId: record.missionId, status: 'running', artifacts: [] });
      } catch (e) {
        if (record && store) {
          try { await store.finish(record.missionId, { status: 'failed', error: redactSecretText(String(e)) }); }
          catch (stateError) { debug.log('agent-mission', 'terminal-write-failed', { missionId: record.missionId, error: redactSecretText(String(stateError)) }, { level: 'error' }); }
        }
        refuse(json, String(e));
      }
    });

  cmd.command('status <missionId>').alias('get')
    .option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (missionId: string, opts: { json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.status); return; }
      const stateRoot = await root();
      const store = await storeAt();
      const current = store.read(missionId);
      if (!current) { error(`미션을 찾을 수 없습니다: ${missionId}\n`); process.exitCode = 1; return; }
      const record = await recoverInterruptedShipment(store, current);
      const lockStale = store.lockStale(missionId);
      if (lockStale && !deps.emit) {
        const { registerStandaloneLogSink } = await import('../domains/standalone-log-sink.js');
        await registerStandaloneLogSink('agent-mission');
        debug.log('agent-mission', 'lock-stale', { missionId, recovery: 'manual-or-retry', observedBy: 'status' });
      }
      const workerEvents = readMissionWorkerEvents(stateRoot, missionId);
      const publicRecord = {
        id: record.missionId, missionId: record.missionId, agent: record.agent,
        status: missionOutPublicStatus(record.status),
        workerState: resolveMissionLiveWorkerView(record.status, workerEvents, { lockStale }),
        lockStale,
        ...(record.tried !== undefined ? { tried: record.tried } : {}),
        ...(record.result !== undefined ? { body: record.result, artifacts: [record.targetOutputPath] }
          : record.error !== undefined ? { body: record.error, artifacts: [] as string[] }
            : { artifacts: [] as string[] }),
        createdAt: record.createdAt, updatedAt: record.updatedAt,
        ...(record.doneReceived ? { doneReceived: true } : {}),
        ...(record.result !== undefined ? { result: record.result } : {}),
        ...(record.error !== undefined ? { error: record.error } : {}),
      };
      const visibleReplies = store.replies(missionId).filter((event) => !event.done || record.status === 'completed').map(event => event.done && record.result !== undefined ? { ...event, text: record.result } : event);
      out(opts, { ...publicRecord, replies: visibleReplies });
    });

  cmd.command('reply [args...]')
    .option('--mission <missionId>', 'Explicit mission ID (works with a separately selected --config-dir)')
    .option('--done', 'Mark this as the final reply')
    .option('--kind <kind>', 'Reserved message kind: ask, answer, or correct')
    .option('--defaults <text>', 'Default values attached to an ask')
    .option('--deadline <value>', 'Requested deadline attached to an ask')
    .option('--scope <text>', 'Correction scope')
    .option('--[no-]stop', 'Correction stop request')
    .option('--priority <value>', 'Correction priority')
    .option('--reply-to <sequence>', 'Ask sequence being answered/corrected')
    .option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (rawArgs: string[], opts: { mission?: string; done?: boolean; kind?: string; defaults?: string; deadline?: string; scope?: string; stop?: boolean; priority?: string; replyTo?: string; json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.reply); return; }
      const args = [...rawArgs];
      const missionId = opts.mission?.trim() || args.shift();
      if (!missionId) { error('--mission <missionId> 또는 positional <missionId> 가 필요합니다\n'); process.exitCode = 2; return; }
      let text = args.join(' ');
      if (!text.trim()) text = await (deps.readStdin ?? (async () => (await import('../cli/piped-stdin.js')).readPipedStdin()))();
      try {
        if (opts.kind === 'ask' && !opts.defaults?.trim()) throw new Error('reply kind=ask 에는 --defaults 가 필요합니다');
        const replyTo = opts.replyTo === undefined ? undefined : Number(opts.replyTo);
        if (opts.replyTo !== undefined && (!Number.isInteger(replyTo) || (replyTo ?? 0) < 1)) throw new Error('--reply-to 는 양의 정수여야 합니다');
        const lineToken = process.env.ELANOUS_HAND_TOKEN?.trim();
        const lineAttemptId = process.env.ELANOUS_HAND_ATTEMPT_ID?.trim();
        const lineAgent = process.env.ELANOUS_HAND_AGENT === 'claude' ? 'claude' : process.env.ELANOUS_HAND_AGENT === 'codex' ? 'codex' : undefined;
        if (lineToken && lineAttemptId && lineAgent) {
          if (opts.kind === 'correct' && (!opts.scope || opts.stop === undefined || !opts.priority)) {
            throw new Error('reply kind=correct 에는 scope, stop, priority 가 필요합니다');
          }
          const lineId = randomUUID();
          const lineType: NonNullable<MissionReplyMessageFields['lineType']> = opts.done
            ? 'final'
            : opts.kind === 'ask' || opts.kind === 'answer' || opts.kind === 'correct' ? opts.kind : 'progress';
          const fields: MissionReplyMessageFields & { lineId: string; attemptId: string; agent: 'codex' | 'claude'; lineType: MissionLineType; source: string } = {
            lineId,
            attemptId: lineAttemptId, agent: lineAgent,
            ...(process.env.ELANOUS_HAND_RUN_ID ? { runId: process.env.ELANOUS_HAND_RUN_ID } : {}),
            ...(process.env.ELANOUS_HAND_PTY_ID ? { ptyId: process.env.ELANOUS_HAND_PTY_ID } : {}),
            ...(replyTo ? { replyTo } : {}),
            lineType,
            source: 'mission-reply', ...(opts.done ? { state: 'completed' } : {}),
            ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
            ...(opts.defaults !== undefined ? { defaults: opts.defaults } : {}),
            ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
            ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
            ...(opts.stop !== undefined ? { stop: opts.stop } : {}),
            ...(opts.priority !== undefined ? { priority: opts.priority } : {}),
          };
          let event: MissionReplyEvent | MissionLineEvent;
          try {
            const lineEvent = await postMissionLineEvent({
              lineId, missionId, attemptId: lineAttemptId, agent: lineAgent,
              ...(process.env.ELANOUS_HAND_RUN_ID ? { runId: process.env.ELANOUS_HAND_RUN_ID } : {}),
              ...(process.env.ELANOUS_HAND_PTY_ID ? { ptyId: process.env.ELANOUS_HAND_PTY_ID } : {}),
              ...(replyTo ? { replyTo } : {}),
              type: lineType, source: 'mission-reply', text, ...(opts.done ? { state: 'completed' } : {}),
              ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
              ...(opts.defaults !== undefined ? { defaults: opts.defaults } : {}),
              ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
              ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
              ...(opts.stop !== undefined ? { stop: opts.stop } : {}),
              ...(opts.priority !== undefined ? { priority: opts.priority } : {}),
            });
            event = {
              type: 'mission.reply', missionId, sequence: lineEvent.sequence,
              text: lineEvent.text, done: lineEvent.done, createdAt: lineEvent.createdAt,
              ...fields,
              ...(lineEvent.deadline ? { deadline: lineEvent.deadline } : {}),
            };
          } catch (error) {
            if (error instanceof MissionLineHttpError && error.status < 500) throw error;
            debug.log('agent-mission', 'line-ingress-fallback', { missionId, error: redactSecretText(String(error)) });
            const replyStore = await replyStoreAt(missionId);
            const persistedLine = replyStore.replies(missionId).find((reply) => reply.lineId === lineId);
            if (persistedLine) event = persistedLine;
            else {
              const existingReplies = replyStore.replies(missionId);
              const mission = replyStore.read(missionId);
              event = await replyStore.reply(missionId, text, opts.done ?? false, {
                ...fields,
                ...(existingReplies.length === 0 && mission ? {
                  who: lineAgent === 'claude' ? 'Claude' : 'Codex',
                  what: mission.prompt.replace(/\s+/g, ' ').trim().slice(0, 180) || 'hand mission',
                } : {}),
              });
            }
          }
          const linkedStore = await replyStoreAt(missionId);
          await syncAcceptedLinearReply(linkedStore, missionId, event);
          if (opts.kind === 'ask') {
            const answerStore = await replyStoreAt(missionId);
            const answer = await waitForMissionAnswer(answerStore, missionId, event, opts.defaults!);
            out(opts, { missionId, accepted: true, sequence: event.sequence, done: event.done, answer: answer.text, usedDefault: answer.usedDefault, ...(answer.kind === 'correct' ? { kind: answer.kind, scope: answer.scope, stop: answer.stop, priority: answer.priority, lineId: answer.lineId } : {}) });
          } else out(opts, { missionId, accepted: true, sequence: event.sequence, done: event.done });
          return;
        }
        const replyStore = await replyStoreAt(missionId);
        const event = await replyStore.reply(missionId, text, opts.done ?? false, {
          ...(replyTo !== undefined ? { replyTo } : {}),
          ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
          ...(opts.defaults !== undefined ? { defaults: opts.defaults } : {}),
          ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
          ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
          ...(opts.stop !== undefined ? { stop: opts.stop } : {}),
          ...(opts.priority !== undefined ? { priority: opts.priority } : {}),
        });
        await syncAcceptedLinearReply(replyStore, missionId, event);
        if (opts.kind === 'ask') {
          const answer = await waitForMissionAnswer(replyStore, missionId, event, opts.defaults!);
          out(opts, { missionId, accepted: true, sequence: event.sequence, done: event.done, answer: answer.text, usedDefault: answer.usedDefault, ...(answer.kind === 'correct' ? { kind: answer.kind, scope: answer.scope, stop: answer.stop, priority: answer.priority, lineId: answer.lineId } : {}) });
        } else out(opts, { missionId, accepted: true, sequence: event.sequence, done: event.done });
      } catch (e) { error(`${String(e)}\n`); process.exitCode = 1; }
    });

  cmd.command('correct [args...]')
    .description('Send a parent->child correction to a running external mission (outside classic dashboard; headless apply when no PTY)')
    .option('--mission <missionId>', 'Explicit mission ID')
    .option('--scope <text>', 'Correction scope (required)')
    .option('--stop', 'Stop the current child turn and re-apply correction')
    .option('--no-stop', 'Apply correction without stopping the current child turn')
    .option('--priority <value>', 'Correction priority (required, e.g. P0/P1)')
    .option('--reply-to <sequence>', 'Optional ask sequence being corrected')
    .option('--actor <actor>', 'Correction actor: agent or human', 'agent')
    .option('--run-id <runId>', 'Child runId for PTY-bound correction routing')
    .option('--pty-id <ptyId>', 'Child ptyId for PTY-bound correction routing')
    .option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (rawArgs: string[], opts: { mission?: string; scope?: string; stop?: boolean; priority?: string; replyTo?: string; actor?: string; runId?: string; ptyId?: string; json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.correct); return; }
      const args = [...rawArgs];
      const missionId = opts.mission?.trim() || args.shift();
      if (!missionId) { error('--mission <missionId> 또는 positional <missionId> 가 필요합니다\n'); process.exitCode = 2; return; }
      let text = args.join(' ');
      if (!text.trim()) text = await (deps.readStdin ?? (async () => (await import('../cli/piped-stdin.js')).readPipedStdin()))();
      try {
        if (!opts.scope?.trim() || opts.stop === undefined || !opts.priority?.trim()) {
          throw new Error('mission correct 에는 --scope, --stop/--no-stop, --priority 가 필요합니다');
        }
        const replyTo = opts.replyTo === undefined ? undefined : Number(opts.replyTo);
        if (opts.replyTo !== undefined && (!Number.isInteger(replyTo) || (replyTo ?? 0) < 1)) {
          throw new Error('--reply-to 는 양의 정수여야 합니다');
        }
        const actor = opts.actor === 'human' ? 'human' : 'agent';
        const stateRoot = missionContextForEnv(process.env, missionId)?.storeRoot ?? await root();
        const store = await replyStoreAt(missionId);
        const { dispatchParentMissionCorrection } = await import('./mission-hand-reply.js');
        const lineToken = process.env.ELANOUS_HAND_TOKEN?.trim();
        const lineAttemptId = process.env.ELANOUS_HAND_ATTEMPT_ID?.trim();
        const lineAgent = process.env.ELANOUS_HAND_AGENT === 'claude' ? 'claude' : 'codex';
        const nexusUrl = process.env.ELANOUS_NEXUS_URL?.trim();
        const target = opts.ptyId && opts.runId && lineToken && lineAttemptId && nexusUrl
          ? { missionId, attemptId: lineAttemptId, agent: lineAgent as 'codex' | 'claude', token: lineToken, nexusUrl, ptyId: opts.ptyId, runId: opts.runId }
          : undefined;
        const result = await dispatchParentMissionCorrection(
          {
            stateRoot,
            missionId,
            text,
            scope: opts.scope,
            stop: opts.stop,
            priority: opts.priority,
            actor,
            ...(replyTo !== undefined ? { replyTo } : {}),
            ...(opts.runId ? { runId: opts.runId } : {}),
            ...(target ? { target } : {}),
          },
          { store },
        );
        if (!result.ok) {
          out(opts, { missionId, ...result });
          process.exitCode = 1;
          return;
        }
        out(opts, { missionId, ...result });
      } catch (e) { error(`${String(e)}\n`); process.exitCode = 1; }
    });

  cmd.command('cancel <missionId>')
    .option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (missionId: string, opts: { json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.cancel); return; }
      const stateRoot = await root();
      const store = await storeAt();
      try {
        const current = store.read(missionId);
        if (current) await recoverInterruptedShipment(store, current);
        const { record, transitioned } = await store.cancel(missionId);
        if (transitioned) {
          appendMissionWorkerEvent(stateRoot, missionId, { kind: 'state', state: 'failed', message: 'cancelled' });
          appendMissionWorkerEvent(stateRoot, missionId, { kind: 'result', ok: false, summary: 'cancelled' });
        }
        if (record.workerPid && transitioned) {
          await terminateTree({ pid: record.workerPid }, { group: true, pidFallback: true });
        }
        out(opts, { id: missionId, missionId, status: missionOutPublicStatus(record.status), workerState: missionOutWorkerView(record.status), cancelled: record.status === 'cancelled' });
      } catch (e) { error(`${String(e)}\n`); process.exitCode = 1; }
    });

  // MISSION-AUTO-HARVEST C2: the HQ harvester relaunches a mission that ended on a provider auth error or with zero turns once on
  // the other provider — the same prompt · folder · output through the one `mission run` door (dispatched in this process).
  cmd.command('relaunch <missionId>')
    .description(missionUsage.commands.relaunch.description)
    .option('--agent <name>', missionAgents.join(', ')).option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (missionId: string, opts: { agent?: string; json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.relaunch); return; }
      if (!missionAgents.some(agent => agent === opts.agent)) { error(`--agent: ${missionAgents.join(' · ')}\n`); process.exitCode = 2; return; }
      const record = (await storeAt()).read(missionId);
      if (!record) { error(`미션을 찾을 수 없습니다: ${missionId}\n`); process.exitCode = 1; return; }
      if (record.status === 'running') { error(`미션이 아직 실행 중입니다: ${missionId}\n`); process.exitCode = 1; return; }
      const promptFile = `${record.targetOutputPath}.relaunch-${missionId}.prompt.md`;
      writeFileSync(promptFile, record.prompt);
      const here = process.cwd();
      process.chdir(record.cwd);   // `mission run` records its folder from the cwd
      try {
        await cmd.parseAsync(['run', '--agent', opts.agent!, '--prompt-file', promptFile, '--out', record.targetOutputPath, '--output-format', opts.json ? 'json' : (opts.outputFormat ?? 'text')], { from: 'user' });
      } finally { process.chdir(here); }
    });

  cmd.command('__ship-relay', { hidden: true }).action(async () => {
    const { shipRelayMissionOnHq } = await import('./hq-relay-mission.js');
    // RELAY-SHIP-STAGE-FAIL: the failed step (fetch · push · pr create) goes back to the relay as {"error"} — a thrown stack on
    // stderr reached only a debug channel, so 12-21's five refusals carried no reason to the spot or the audit.
    try { out({ json: true }, await shipRelayMissionOnHq()); } catch (e) {
      out({ json: true }, { error: String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 400) });
      process.exitCode = 1;
    }
  });

  cmd.command('__worker <missionId>', { hidden: true }).action(async (missionId: string) => {
    await runMissionOutWorker(missionContextForEnv(process.env, missionId)?.storeRoot ?? await root(), missionId);
  });
  return cmd;
}

export function registerLightMissionOutCommand(program: Command): void {
  registerMissionOutCommand(program, { replyLogCategory: 'mission.reply' });
}
