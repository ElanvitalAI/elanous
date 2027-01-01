import { relayUrlHere } from '../llm/brain-relay/serve-facts.js';
import { keyFromCacheOrEnv } from '../config.js';
import { registerMissionScratch } from './mission-scratch.js';
import { assertSessionHome, continuedArgs, continueMismatch, continueRefusal, firstGoalOf, sessionIdOf, type MissionContinues, type MissionSession } from './mission-continue.js';
import { AccountAtLineError, SessionAccountClosedError, TAKEOVER_NOTE, codexAccountLine, watchCodexLine } from './codex-line-stop.js';
import { codexMissionEffort, codexMissionModel, codexPrompt, measureModel, modelArgs, modelRefusal } from './mission-model.js';
import { approvalWait, waitingMissions } from './approval-wait.js';
import { missionBlockedJudge, missionRowsJudge, type MissionBlockedJudge } from './mission-blocked.js';
import type { PushScope } from './push-scope.js';
import { reportMission } from '../land-graph/train/known-tests.js';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { terminateTree } from '../shell-primitive/terminate-tree.js';
import { findElanousRepoRoot } from '../code-edit/system-file-guard.js';
import { inferHqRoot } from '../instance/work-root.js';
import { createHash, randomUUID } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { contractFromDocument } from '../kit/goal-contract/index.js';
import { spawn, spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { prodInstanceRoot } from '../instance/resolve.js';
import type { Command } from 'commander';
import { isPidAlive } from '../process/pid-liveness.js';
import { debug, redactSecretText } from '../debug/log.js';
import { acquireLockAsync, type AsyncLockHandle } from '../storage/file-lock.js';
import { withoutBareCodex } from '../oauth/bare-codex-home.js';
import { applyMissionCodexHome, codexAccountClosed, liveCodexHomePorts, pinCodexWorkerHome, type CodexCliHomeChoice, type LiveCodexHomePorts } from './codex-cli-home.js';
import type { HeldSeat } from '../worker/body-seat.js';
import { missionBodyReady, nextMissionBody, reportMissionBody, type MissionBodyChoice, type MissionBodyReady } from './mission-body.js';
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
  markHeadlessCorrectionsConsumed,
  readPendingHeadlessCorrections,
  renderHeadlessCorrectionPrompt,
} from './headless-correction.js';
import { missionNeedsCommit, refuseMissionDeliverable } from './mission-deliverable.js';

const MISSION_CONTEXT_ENV = 'ELANOUS_MISSION_CONTEXT';
const MISSION_RUNTIME_ENV_KEYS = [
  'PATH', 'TMPDIR', 'ELANOUS_ELN_BIN_DIR', 'ELANOUS_NEXUS_URL', 'ELANOUS_RUN_ID',
] as const;
const MISSION_GENERATED_ENV_KEYS = [
  MISSION_CONTEXT_ENV, 'ELANOUS_TRACK', 'ELANOUS_NEXUS_URL', 'ELANOUS_RUN_ID', 'GIT_COMMITTER_NAME', MISSION_PINNED_ELN_BIN,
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

export function missionChildEnv(root: string, missionId: string, base: Readonly<Record<string, string | undefined>> = process.env, line?: MissionHandLine, agent?: MissionAgent, prompt = '', noBareCodex?: () => string | null): NodeJS.ProcessEnv {
  const goal = prompt.split(/\r?\n/, 1)[0]?.match(/\[([^\]\r\n]+)\]/)?.[1]?.trim();
  const storeRoot = resolve(root);
  const childBase: Record<string, string> = {};
  for (const key of [...loadElanWorkdirPolicy().envKeep, ...MISSION_RUNTIME_ENV_KEYS]) {
    // CODEX_HOME · CLAUDE_CONFIG_DIR stay (policy env.keep): they pick the host's native subscription login (MISSION-LEASE-NATIVE).
    if (typeof base[key] === 'string') childBase[key] = base[key];
  }
  const childEnv: Record<string, string> = {
    ...childBase,
    GIT_COMMITTER_NAME: goal ? `${goal} · mission ${missionId.slice(0, 8)}` : missionId,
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
  // A bare `codex` typed in this hand's shell must not find the login of the machine (12-31: only eln's own shell was closed). A codex hand gets its account's home later.
  return (agent === 'codex' ? childEnv : withoutBareCodex<Record<string, string | undefined>>(childEnv, noBareCodex)) as NodeJS.ProcessEnv;
}

/** Mission hands. codex/claude/grok are CLI children (grok = `grok -p` headless on the subscription login · MISSION-AGENT-GROK); agy is an ACP hand (`agy acp` · acp-hand-runner). */
const missionAgents = ['codex', 'claude', 'agy', 'grok', 'subagent', 'acp-hq-relay'] as const;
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
  /** It was sent as the final answer, and the body was asked to go on: a later answer closes the mission. */
  withdrawn?: true;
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
  /** The body that runs this mission — after a permitted swap, the replacement's real name. */
  agent: MissionAgent;
  /** The body first asked for, kept once another one took over. */
  requestedAgent?: MissionAgent;
  /** The codex account the brain door picked with the body, or the one the caller named (ELANOUS_CODEX_ACCOUNT). */
  account?: string;
  /** The codex account the caller or the door named, and the one the body really started on (names only). null = nobody named one. */
  codexAccount?: { requested: string | null; used: string | null };
  /** The model the caller asked for, or the one the continued mission ran on. Absent = the policy's codex model · another CLI's own default. */
  model?: string;
  /** The model that answered, read from the CLI's own record (MISSION-MODEL-MEASURED). Absent = not known. */
  answeredModel?: string;
  /** The brain door chose the current body (the caller named none, or allowed a replacement). */
  doorChosen?: true;
  /** The caller lets the brain door replace a body that cannot run. Absent = the asked body runs or the mission fails. */
  allowFallback?: true;
  /** Stamped by the worker itself: the body's process really started. */
  workerStartedAt?: string;
  prompt: string;
  /** Digest of the exact input file, before launch instructions are added. */
  goalFileDigest?: string;
  /** Stable goal contract identity, retained for continuations. */
  goalId?: string;
  /** HQ admission held until this mission is terminal. */
  hqClaim?: { goal: string; branch: string };
  /** Original goal text before launch-specific push scope is appended. */
  goalContent?: string;
  /** The push scope written into this goal text (MISSION-PUSH-SCOPE). */
  pushScope?: PushScope;
  /** The provider session of the body that ran last (MISSION-RETURN-TO-BODY). */
  session?: MissionSession;
  /** This mission goes on in an ended mission's session. */
  continues?: MissionContinues;
  /** The mission that went on in this one's session: one session has one next run. */
  continuedBy?: string;
  /** What the caller says this mission makes (`--deliverable` · the fleet policy's kinds). Absent = the caller named none. */
  deliverable?: string;
  /** The caller takes the work from the folder: an HQ relay mission sends nothing to HQ itself. */
  keepsWork?: true;
  cwd: string;
  workdir?: string;
  branch?: string;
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
  shipmentWaiting?: true;
  workerPid?: number;
  agentPid?: number;
  /** The worker itself ran the mission's test on main and it was green: no brain was asked. */
  testedGreen?: true;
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

function contractGoalId(prompt: string): string | undefined {
  const parsed = contractFromDocument(prompt);
  return 'value' in parsed ? parsed.value.goal?.trim() : undefined;
}

function missionWorkingDirectory(cwd: string): string {
  try { return realpathSync(cwd); }
  catch { return resolve(cwd); }
}

/** Serialize lookup and record creation across CLI processes. The mission record, not the transient lock, is authoritative. */
async function createForGoal<T>(root: string, goalId: string | undefined, goalContent: string, cwd: string | undefined, create: () => T, warned: Set<string> = new Set()): Promise<{ record: T } | { active: string }> {
  const dir = join(root, 'agent-missions');
  const lockDir = join(dir, 'goal-locks');
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const lockKey = goalId ?? `prompt:${goalContent}`;
  const lockPath = join(lockDir, `${createHash('sha256').update(lockKey).digest('hex')}.sqlite`);
  // SQLite's process-held lock is released on exit, including SIGKILL. Never unlink this database:
  // replacing it while another process holds its inode would split the lock into two domains.
  const lock = new Database(lockPath, { create: true });
  try {
    lock.exec('PRAGMA busy_timeout = 6000');
    lock.exec('BEGIN IMMEDIATE');
    try {
      for (const name of readdirSync(dir)) {
        if (!/^[0-9a-f]{8}-[0-9a-f-]{27}\.json$/i.test(name)) continue;
        let value: MissionOutRecord;
        try {
          value = JSON.parse(readFileSync(join(dir, name), 'utf8')) as MissionOutRecord;
          if (!value || value.missionId !== name.slice(0, -5) || typeof value.prompt !== 'string' || !['running', 'completed', 'cancelled', 'failed', 'timeout'].includes(value.status)) throw new Error('invalid record');
        } catch {
          const path = join(dir, name);
          if (!warned.has(path)) { warned.add(path); console.error(`Cannot inspect mission record ${path}`); }
          continue;
        }
        const sameWorkdir = cwd === undefined || (typeof value.cwd === 'string' && missionWorkingDirectory(value.cwd) === cwd);
        if (value.status === 'running' && sameWorkdir && ((goalId && (value.goalId ?? contractGoalId(value.prompt)) === goalId)
          || (value.goalContent ?? value.prompt) === goalContent)) return { active: value.missionId };
      }
      return { record: create() };
    } finally { lock.exec('ROLLBACK'); }
  } finally { lock.close(); }
}

/** Snapshot the branch and common repository, so worktrees on the same branch share a claim. */
function missionBranch(cwd: string): { branch: string; common: string; tree: string } | undefined {
  const git = (...args: string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const branch = git('symbolic-ref', '--quiet', '--short', 'HEAD');
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir');
  const tree = git('rev-parse', '--show-toplevel');
  if (branch.status !== 0 || common.status !== 0 || tree.status !== 0 || !branch.stdout.trim()) return undefined;
  return { branch: branch.stdout.trim(), common: realpathSync(common.stdout.trim()), tree: tree.stdout.trim() };
}

export async function createForBranch<T>(root: string, cwd: string, create: (branch?: string, warned?: Set<string>) => Promise<{ record: T } | { active: string }>): Promise<{ record: T } | { active: string; branchConflict?: true }> {
  const target = missionBranch(cwd);
  const warned = new Set<string>();
  if (!target) return create(undefined, warned);
  // A process-held SQLite lock in the common git directory covers all worktrees and state roots.
  const lock = new Database(join(target.common, `mission-branch-${createHash('sha256').update(target.branch).digest('hex')}.sqlite`), { create: true });
  try {
    lock.exec('PRAGMA busy_timeout = 6000');
    lock.exec('BEGIN IMMEDIATE');
    try {
      const roots = [...new Set([resolve(root), resolve(prodInstanceRoot()), resolve(target.tree, '.elanous-test')])];
      for (const state of roots) {
        const dir = join(state, 'agent-missions');
        let names: string[];
        try { names = readdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e; }
        for (const name of names) {
          if (!/^[0-9a-f]{8}-[0-9a-f-]{27}\.json$/i.test(name)) continue;
          let value: MissionOutRecord;
          try {
            value = JSON.parse(readFileSync(join(dir, name), 'utf8')) as MissionOutRecord;
            if (!value || value.missionId !== name.slice(0, -5) || typeof value.prompt !== 'string' || !['running', 'completed', 'cancelled', 'failed', 'timeout'].includes(value.status)) throw new Error('invalid record');
          } catch {
            const path = join(dir, name);
            if (!warned.has(path)) { warned.add(path); console.error(`Cannot inspect mission record ${path}`); }
            continue;
          }
          if (value.status !== 'running' || (value.workerPid ? !isPidAlive(value.workerPid) : Date.now() - Date.parse(value.createdAt) >= MISSION_NO_WORKER_MS)) continue;
          const recorded = typeof value.cwd === 'string' ? missionBranch(value.cwd) : undefined;
          if (recorded?.common === target.common && (value.branch ?? recorded.branch) === target.branch) return { active: value.missionId, branchConflict: true };
        }
      }
      return await create(target.branch, warned);
    } finally { lock.exec('ROLLBACK'); }
  } finally { lock.close(); }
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
    create(input: { missionId?: string; agent: MissionAgent; prompt: string; goalId?: string; goalFileDigest?: string; goalContent?: string; hqClaim?: { goal: string; branch: string }; deliverable?: string; keepsWork?: true; cwd: string; workdir?: string; branch?: string; outputPath: string; targetOutputPath: string; linearLink?: LinearMissionLink; requestedAgent?: MissionAgent; account?: string; model?: string; doorChosen?: true; allowFallback?: true; pushScope?: PushScope; continues?: MissionContinues }): MissionOutRecord {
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
    /** The body is asked to go on: the final answer it already sent stays in the thread as an ordinary one, and the next one can close the mission. */
    withdrawFinal(missionId: string): Promise<void> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record || record.status !== 'running' || record.shipping || !record.doneReceived) return;
        const path = replyPath(root, missionId), temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
        const lines = replies(missionId).map(event => JSON.stringify(event.done ? { ...event, done: false, withdrawn: true, ...(event.lineType === 'final' ? { lineType: 'progress' } : {}) } : event));
        writeFileSync(temp, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
        if (!lock.stillHeld()) { unlinkSync(temp); throw new Error('Mission lock lost before the final answer was withdrawn'); }
        renameSync(temp, path);
        delete record.doneReceived;
        delete record.pendingFinalReply;
        record.updatedAt = now().toISOString();
        atomicJson(safeRecordPath(root, missionId), record);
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
    markShipmentWaiting(missionId: string): Promise<MissionOutRecord | null> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record || record.status !== 'running') return null;
        if (!lock.stillHeld()) throw new Error('Mission lock lost before HQ shipment wait');
        record.shipping = true;
        record.shipmentWaiting = true;
        delete record.workerPid;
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
        delete record.shipmentWaiting;
        record.updatedAt = now().toISOString();
        record.result = finalText;
        record.doneReceived = true;
        delete record.pendingFinalReply;
        atomicJson(safeRecordPath(root, missionId), record);
        reportMission(root, missionId, new Date(record.updatedAt), finalText, hostname());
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
          delete record.shipmentWaiting;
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
    setBody(missionId: string, body: MissionBodyChoice): Promise<MissionOutRecord> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (!record) throw new Error(`미션을 찾을 수 없습니다: ${missionId}`);
        if (record.status === 'running' && record.agent !== body.agent) {
          record.requestedAgent ??= record.agent;
          record.agent = body.agent;
          delete record.account;
          delete record.doorChosen;
          delete record.session;
          if (body.account) record.account = body.account;
          if (body.doorChosen) record.doorChosen = true;
          record.updatedAt = now().toISOString();
          if (!lock.stillHeld()) throw new Error('미션 상태 잠금을 잃어 몸 교대를 저장하지 않았습니다');
          atomicJson(safeRecordPath(root, missionId), record);
        }
        return record;
      });
    },
    setPids(missionId: string, pids: { workerPid?: number; agentPid?: number; workerStartedAt?: string; codexAccount?: MissionOutRecord['codexAccount']; account?: string; answeredModel?: string; testedGreen?: true }): Promise<MissionOutRecord> {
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
    setSession(missionId: string, session: MissionSession): Promise<void> {
      return withLock(missionId, (lock) => {
        const record = read(missionId);
        if (record?.status !== 'running' || !lock.stillHeld()) return;
        atomicJson(safeRecordPath(root, missionId), { ...record, session, updatedAt: now().toISOString() });
      });
    },
    /** Under the prior mission's lock, so two callers cannot both take its session. Returns the refusal, or null when it is taken. */
    takeSession(priorId: string, missionId: string): Promise<string | null> {
      return withLock(priorId, (lock) => {
        const refused = continueRefusal(read, priorId);
        if (refused) return refused;
        if (!lock.stillHeld()) return `continue-busy: the lock of ${priorId} was lost`;
        atomicJson(safeRecordPath(root, priorId), { ...read(priorId)!, continuedBy: missionId });
        return null;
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

async function recoverInterruptedShipment(store: ReturnType<typeof createMissionOutStore>, record: MissionOutRecord, root: string,
  startSender?: (queueDir: string) => void): Promise<MissionOutRecord> {
  // A worker that died after it asked HQ left the entry and no `waiting` mark. The entry decides.
  const left = record.status === 'running' && record.shipping && !!record.workerPid && !isPidAlive(record.workerPid);
  const { defaultShipQueueDir: queueOf } = left ? await import('./hq-relay-mission.js') : { defaultShipQueueDir: null };
  if (left && queueOf && existsSync(join(queueOf(root, record.outputPath), `${record.missionId}.json`))) record = await store.markShipmentWaiting(record.missionId) ?? store.read(record.missionId) ?? record;
  if (record.status === 'running' && record.shipmentWaiting) {
    const { defaultShipQueueDir, keepShipmentMoving, spawnShipmentSender } = await import('./hq-relay-mission.js');
    const kept = await keepShipmentMoving(defaultShipQueueDir(root, record.outputPath), record.missionId, startSender ?? (dir => spawnShipmentSender(dir, process.env)));
    // The sender writes the mission's end before it drops the entry: only a mission that still waits after that has lost it.
    const now = kept === 'gone' ? store.read(record.missionId) : record;
    if (kept !== 'gone' || !now || now.status !== 'running' || !now.shipmentWaiting) return now ?? record;
    return store.finish(record.missionId, { status: 'failed', error: `HQ shipment outcome is unknown for mission ${record.missionId}: its queue entry is gone. Check HQ for its mission branch and PR before retrying.` });
  }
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

/** How long a mission may stay `running` with no worker PID recorded before it counts as never started. */
const MISSION_NO_WORKER_MS = 120_000;   // not-policy: the launcher writes the PID right after the spawn

/** MISSION-RUN-REFUSE-MISSING-BODY: `running` is a claim about a live worker. A worker that is gone without a terminal state ends
 *  the mission as failed the first time anyone reads it. */
export async function settleDeadMission(store: ReturnType<typeof createMissionOutStore>, record: MissionOutRecord, now = Date.now()): Promise<MissionOutRecord> {
  if (record.status !== 'running' || record.shipping) return record;
  if (record.workerPid ? isPidAlive(record.workerPid) : now - Date.parse(record.createdAt) < MISSION_NO_WORKER_MS) return record;
  // the worker writes its terminal state before it exits — read again after seeing it gone
  const latest = store.read(record.missionId);
  if (!latest || latest.status !== 'running' || latest.shipping || latest.workerPid !== record.workerPid) return latest ?? record;
  return store.finish(record.missionId, { status: 'failed', error: latest.workerStartedAt
    ? `worker-died: the mission worker (pid ${String(latest.workerPid)}) exited without recording a result`
    : 'worker-never-started: the mission worker exited or was never spawned before its body started' });
}

/** A session is held only by a live mission: settle every mission that continued this one before asking who holds it. */
async function settleChain(store: ReturnType<typeof createMissionOutStore>, missionId: string): Promise<void> {
  const seen = new Set<string>();
  for (let at = store.read(missionId); at && !seen.has(at.missionId); at = at.continuedBy ? store.read(at.continuedBy) : null) {
    seen.add(at.missionId);
    await settleDeadMission(store, at);
  }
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
  if (/unavailable|not.installed|binary-missing|binary-not-executable|ENOENT|command not found/i.test(text)) return 'unavailable';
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

/** A fixed body order for tests. Production has none here: the central brain door names every replacement (mission-body.ts). */
export type MissionBodyOrder = (first: MissionAgent) => MissionAgent[];

/** MISSION-BODY-ROTATE-ON-NO-PROGRESS — what a body left in the mission's folder: its git HEAD and whether the tree has edits. */
export type MissionProgressProbe = (cwd: string) => { readonly head: string; readonly dirty: boolean } | null;
const gitProgress: MissionProgressProbe = (cwd) => {
  const git = (...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }); // not-policy: a local git read bound
  const head = git('rev-parse', 'HEAD');
  if (head.status !== 0) return null;
  const status = git('status', '--porcelain');
  return { head: head.stdout.trim(), dirty: status.status === 0 ? status.stdout.trim() !== '' : true };
};

/** Worker seams: the body order (test only) or the door's next body, plus the HQ relay mission's own deps (env · slots · relay client) when the agent is acp-hq-relay. */
export type MissionWorkerDeps = {
  bodyOrder?: MissionBodyOrder;
  /** The next body after the tried ones — default: the brain door (kit/brain-door), asked only when the caller allowed a fallback. */
  nextBody?: typeof nextMissionBody;
  /** MISSION-BODY-ROTATE-ON-NO-PROGRESS: the work tree's HEAD and whether it has edits (null = not a git work tree) — default: git. */
  progress?: MissionProgressProbe;
  relay?: Parameters<typeof import('./hq-relay-mission.js').prepareHqRelayMission>[1];
  /** Is the test this mission repairs green already, in each of three runs? — default: worker/already-green.ts greenAlready. */
  greenAlready?: typeof import('../worker/already-green.js').greenAlready;
  /** The memory seat of this host — default: body-seat.ts missionSeat. */
  seat?: (missionId: string, stopped: () => boolean) => Promise<HeldSeat | null>;
};
export async function runMissionOutWorker(root: string, missionId: string, runAgent?: MissionAgentRunner, deps: MissionWorkerDeps = {}): Promise<void> {
  const store = await createObservedMissionOutStore(root);
  const record = store.read(missionId);
  if (!record || record.status !== 'running') return;
  let seat: HeldSeat | null = null;
  const hqClaim = record.hqClaim && { action: 'claim' as const, ...record.hqClaim, missionId, renew: true as const };
  let launchClaim: { stop(): Promise<void> } | undefined;
  let releaseRelay: (() => Promise<void>) | undefined, handOver: (() => boolean) | undefined, blocked: MissionBlockedJudge | undefined;
  try {
    await store.setPids(missionId, { workerPid: process.pid, workerStartedAt: new Date().toISOString() });
    if (store.read(missionId)?.status !== 'running') return;
    // The claim of the launch lives while this worker says so, also while it waits for its seat.
    if (hqClaim) {
      const say = (event: string, error?: string) => debug.log('agent-mission', event, { missionId, goal: hqClaim.goal, branch: hqClaim.branch, ...(error ? { error } : {}) }, { level: 'warn' });
      try {
        const { requestHqMissionClaim, missionClaimTimes } = await import('./hq-mission-claim.js');
        launchClaim = (await import('./claim-renewal.js')).renewClaim(async () => (await requestHqMissionClaim(hqClaim)).ok, () => say('hq-claim-lost'), missionClaimTimes().renewMs);
      } catch (error) { say('hq-claim-not-renewed', redactSecretText(String(error))); } // the mission goes on
    }
    // HOST-MEMORY-LEDGER: the agent starts only with a memory seat of this host
    if (!runAgent || deps.seat) seat = await (deps.seat ?? (await import('../worker/body-seat.js')).missionSeat)(missionId, () => store.read(missionId)?.status !== 'running');
    if (store.read(missionId)?.status !== 'running') return;
    // MISSION-ASKS-TEST-FIRST: the test is the witness, never a brain's word. Red, cut or unread = the body starts as before.
    const already = await import('../worker/already-green.js'), named = record.continues ? [] : already.testsOf(record.prompt), first = named.length === 1 ? named[0]! : null;
    const green = first && await (deps.greenAlready ?? already.greenAlready)({ repo: record.cwd, file: first.file, goal: first.goal, most: 600 });   // not-policy: work_limits.command_default_sec decides first
    if (store.read(missionId)?.status !== 'running') return;
    if (green) {
      await store.setPids(missionId, { testedGreen: true });
      writeFileSync(record.outputPath, green, { mode: 0o600 });
      await store.reply(missionId, green, true);
      await store.complete(missionId);
      appendMissionWorkerEvent(root, missionId, { kind: 'state', state: 'done' });
      appendMissionWorkerEvent(root, missionId, { kind: 'result', ok: true, summary: 'its test is green on main: no brain was asked', artifacts: [toWorkerArtifact(record.targetOutputPath)] });
      return;
    }
    // Ordinary local missions need no HQ; once configured, every body must claim there.
    if (record.agent !== 'acp-hq-relay' || runAgent) {
      const relayDeps = deps.relay?.relay;
      const url = (relayDeps?.url ?? (() => relayUrlHere(deps.relay?.env)))();
      const token = (relayDeps?.token ?? (() => keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN')))();
      if (url || token) {
        const git = spawnSync('git', ['branch', '--show-current'], { cwd: record.cwd, encoding: 'utf8', timeout: 10_000 });
        const branch = git.status === 0 ? git.stdout.trim() : '';
        releaseRelay = await (await import('./hq-relay-mission.js')).holdMissionClaim(record, branch, { ...relayDeps, url: () => url, token: () => token }, deps.relay?.env);
      }
    }
    const basePrompt = record.agent === 'acp-hq-relay'
      ? record.prompt
      : record.agent === 'agy'
        ? renderAgyMissionPrompt(record)
        : `${record.prompt}${renderMissionAgentInstructions(missionId, root)}\n\nWrite the final answer to the requested output file: ${record.outputPath}`;
    const relay = record.agent === 'acp-hq-relay' && !runAgent
      ? await (await import('./hq-relay-mission.js')).prepareHqRelayMission(record, { answered: model => store.setPids(missionId, { answeredModel: model }), goesOn: () => store.withdrawFinal(missionId), ...deps.relay, storeRoot: deps.relay?.storeRoot ?? root })
      : undefined;
    if (relay) releaseRelay = relay.release;
    handOver = relay?.handOver;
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
    const fixedOrder = record.agent === 'acp-hq-relay' ? [record.agent] : deps.bodyOrder?.(record.agent);
    const triedBodies: Array<{ agent: MissionAgent; why: string }> = [];
    // An asked body is never replaced unless the caller allowed it (12-22: agy signed out → codex on paid credits, reported as agy).
    const nextBody = async (): Promise<{ body: MissionBodyChoice } | { refused?: string }> => {
      if (fixedOrder) { const agent = fixedOrder[triedBodies.length]; return agent ? { body: { agent } } : {}; }
      if (!record.allowFallback) return {};
      const next = await (deps.nextBody ?? nextMissionBody)(root, triedBodies);
      return next.ok ? { body: next.body } : { refused: next.refused };
    };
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
    // MISSION-DELIVERABLE-KIND: the declared kind decides — code must commit, any other kind must answer, no kind keeps the old rule.
    const needsCommit = await missionNeedsCommit(record);
    const startHead = needsCommit ? probe(record.cwd)?.head : undefined;
    if (needsCommit === undefined) {
      appendMissionWorkerEvent(root, missionId, { kind: 'output', stream: 'stderr', text: 'deliverable-undeclared: 산출 종류 없음 · the old commit rule applies' });
    }
    // MISSION-BLOCKED-IS-A-CLAIM: a «blocked» answer is the body's word. Unproven, it is one more turn in the same session (or, for a body
    // that keeps none, in the same folder with what it said) — never the mission's result. The HQ relay judges it inside its own loop.
    blocked = relay ? undefined : missionBlockedJudge(record);
    const rows = relay ? undefined : missionRowsJudge(record, missionChildEnv(root, missionId, process.env, undefined, record.agent, record.prompt));
    const runBody = async (bodyRecord: MissionOutRecord, prompt: string): Promise<MissionAgentResult> => {
      for (let turn = await attemptBody(bodyRecord, prompt); ;) {
        if (turn.code !== 0 || store.read(missionId)?.status !== 'running') return turn;
        const answer = existsSync(record.outputPath) ? readFileSync(record.outputPath, 'utf8') : '', verdict = blocked?.judge(answer, turn.stderr);
        if (!verdict) {
          const row = await rows?.(answer);
          if (!row || row.kind === 'done') {
            if (row?.unmeasured && existsSync(record.outputPath)) appendFileSync(record.outputPath, `\n${row.unmeasured}\n`);
            return turn;
          }
          if (row.kind === 'stop') return { ...turn, code: 1, failureClass: 'blocked-unproven', stderr: row.reason };
          const session = store.read(missionId)?.session, resumes = session && (bodyRecord.agent === 'codex' || bodyRecord.agent === 'claude');
          await recordTry(bodyRecord.agent, turn);
          await store.withdrawFinal(missionId);
          if (existsSync(record.outputPath)) unlinkSync(record.outputPath);
          turn = resumes ? await attemptBody({ ...bodyRecord, continues: { missionId, session } }, row.next)
            : await attemptBody(bodyRecord, `${prompt}\n\n## Your last turn in this folder ended with\n${answer.trim()}\n\n## Go on from the work that is here\n${row.next}`);
          continue;
        }
        appendMissionWorkerEvent(root, missionId, { kind: 'state', state: 'working', message: `blocked claim ${verdict.kind}: ${redactSecretText(verdict.kind === 'accepted' ? verdict.evidence : answer.trim().split('\n').at(-1)!).slice(0, 300)}` });
        if (verdict.kind === 'accepted') return turn;
        if (verdict.kind === 'unproven') return { ...turn, code: 1, turns: turn.turns || 1, failureClass: 'blocked-unproven', stderr: `${verdict.reason}: ${answer.trim().split('\n').at(-1)!.slice(0, 300)}` };
        await recordTry(bodyRecord.agent, turn);
        const session = store.read(missionId)?.session, resumes = session && (bodyRecord.agent === 'codex' || bodyRecord.agent === 'claude');
        await store.withdrawFinal(missionId);
        unlinkSync(record.outputPath);
        turn = resumes ? await attemptBody({ ...bodyRecord, continues: { missionId, session } }, `${verdict.next}\n\nWrite the final answer to the requested output file: ${record.outputPath}`)
          : await attemptBody(bodyRecord, `${prompt}\n\n## Your last turn in this folder ended with\n${answer.trim()}\n\n## Go on from the work that is here\n${verdict.next}`);
      }
    };
    const rejectEmptyTurn = (attempt: MissionAgentResult, before: ReturnType<MissionProgressProbe>, after: ReturnType<MissionProgressProbe>): MissionAgentResult => {
      // M5-ONE-TURN-ZERO-COMMIT-FAIL: an answer file or dirty tree is not a commit.
      // Only measured git attempts qualify; unknown evidence is not zero.
      if (attempt.code !== 0 || !before || !after || before.head !== after.head) return attempt;
      const answered = existsSync(record.outputPath) && statSync(record.outputPath).size > 0;
      debug.log('agent-mission', 'ended-without-commit', { missionId, body: currentRecord.agent, deliverable: record.deliverable ?? null, answered, turns: attempt.turns ?? null });
      // The HQ relay asks for the commit itself and ships a dirty tree (hq-relay-mission.ts).
      if (needsCommit === false || record.agent === 'acp-hq-relay') return attempt;
      if (needsCommit) {
        // A later run (a correction, the next body) stands on the commit an earlier one made in this mission.
        return after.head !== startHead ? attempt
          : { ...attempt, code: 1, failureClass: 'no-progress', stderr: `The mission ended without a commit (deliverable: ${record.deliverable}). Retry with another body or hand off for investigation.` };
      }
      if (attempt.turns !== 1) return attempt;
      return { ...attempt, code: 1, failureClass: 'no-progress', stderr: 'One turn ended without a commit. Retry with another body or hand off for investigation.' };
    };
    let swapRefused = '';
    for (;;) {
      if (store.read(missionId)?.status !== 'running') return;
      const before = probe(record.cwd);
      result = await runBody(currentRecord, currentPrompt);
      // Probe the final body too: exhausted empty turns must persist as failed.
      const after = before && result.code === 0 ? probe(record.cwd) : null;
      result = rejectEmptyTurn(result, before, after);
      const submitted = store.read(missionId)?.pendingFinalReply;
      if (needsCommit === false && result.code === 0 && submitted && (!existsSync(record.outputPath) || statSync(record.outputPath).size === 0)) writeFileSync(record.outputPath, submitted);
      const answered = existsSync(record.outputPath) && statSync(record.outputPath).size > 0;
      const noProgress = result.failureClass === 'no-progress' || (needsCommit === false && result.code === 0 && !relay && !answered) || (!!before && !!after && after.head === before.head && !after.dirty && !answered && startupClass(result) === undefined);
      const failureClass = await recordTry(currentRecord.agent, result, noProgress);
      const why = redactSecretText(result.stderr?.trim() || (result.code === 0 ? 'completed' : `exit ${String(result.code)}`));
      // A submitted final reply closes this mission's reply ledger. Fail it rather than
      // allowing a replacement body to publish the rejected body's pending answer.
      triedBodies.push({ agent: currentRecord.agent, why });
      if (!noProgress && (failureClass || result.code === 0)) {
        await reportMissionBody(root, currentRecord, failureClass ? { ok: false, class: failureClass, why } : { ok: true });
      }
      if (!failureClass) break;
      const swap = store.read(missionId)?.doneReceived ? {} : await nextBody();
      if (!('body' in swap)) { bodiesExhausted = true; swapRefused = swap.refused ?? ''; }
      if (!('body' in swap) || store.read(missionId)?.status !== 'running') break;
      // A failed body may have written a partial answer; it cannot validate the next body.
      try { unlinkSync(record.outputPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      appendMissionWorkerEvent(root, missionId, { kind: 'tool', name: 'body.swapped', phase: 'end', summary: `${currentRecord.agent} → ${swap.body.agent}: ${why}` });
      await store.setBody(missionId, swap.body);
      currentRecord = { ...record, agent: swap.body.agent, account: swap.body.account, doorChosen: swap.body.doorChosen ? true : undefined };
    }
    let reruns = 0;
    // A start failure that used up every body ends here: each body runs once, the last reason goes to a human.
    // Each run takes the corrections that came in, so it ends when nobody corrects any more.
    while (!bodiesExhausted) {
      const liveRecord = store.read(missionId);
      if (!liveRecord || liveRecord.status !== 'running' || (result.failureClass === 'no-progress' && liveRecord.doneReceived)) break;
      const pendingCorrections = readPendingHeadlessCorrections(root, missionId);
      if (pendingCorrections.length === 0) break;
      markHeadlessCorrectionsConsumed(root, missionId, pendingCorrections.map((entry) => entry.lineId));
      appendMissionWorkerEvent(root, missionId, {
        kind: 'state',
        state: 'working',
        message: `applying ${pendingCorrections.length} headless parent correction(s) (rerun ${reruns + 1})`,
      });
      currentRecord = { ...liveRecord, agent: currentRecord.agent };
      currentPrompt = renderHeadlessCorrectionPrompt(basePrompt, pendingCorrections);
      reruns += 1;
      // Only the corrected attempt's answer can count as output or be delivered.
      try { unlinkSync(record.outputPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const before = probe(record.cwd);
      result = await runBody(currentRecord, currentPrompt);
      result = rejectEmptyTurn(result, before, before && result.code === 0 ? probe(record.cwd) : null);
      await recordTry(currentRecord.agent, result, result.failureClass === 'no-progress');
    }
    if (result.code !== 0) throw new Error(`agent exited with code ${String(result.code)}${result.stderr?.trim() ? `: ${result.stderr.trim()}` : ''}${!bodiesExhausted ? '' : triedBodies.length === 1 && !record.allowFallback && !fixedOrder ? `\n${record.agent} was asked for by name and was not replaced (--allow-fallback lets the brain door choose another body).` : `\nAll mission bodies failed to start or make progress; human intervention required.${swapRefused ? ` ${swapRefused}` : ''}`}`);
    if (!relay && (!existsSync(record.outputPath) || statSync(record.outputPath).size === 0)) throw new Error('결과 파일이 없어 미션을 실패 처리했습니다');
    const latest = relay && !relay.blocked ? await store.beginShipment(missionId) : store.read(missionId);
    if (!latest || latest.status !== 'running') return;
    if (relay && !relay.blocked) {
      appendMissionWorkerEvent(root, missionId, { kind: 'state', state: 'working', message: 'HQ shipment in progress' });
      const pub = await relay.publish();
      if (pub?.waiting) {
        await store.markShipmentWaiting(missionId);
        appendMissionWorkerEvent(root, missionId, { kind: 'state', state: 'working', message: 'HQ shipment waiting for HQ' });
        return;
      }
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
    const waits = approvalWait(await store.complete(missionId));
    handOver = undefined;
    relay?.settled();
    appendMissionWorkerEvent(root, missionId, waits ? { kind: 'state', state: 'needs-approval', message: waits } : { kind: 'state', state: 'done' });
    appendMissionWorkerEvent(root, missionId, { kind: 'result', ok: !waits, ...(waits ? { summary: `waiting for approval: ${waits}` } : {}), artifacts: [toWorkerArtifact(record.targetOutputPath)] });
  } catch (e) {
    const latest = store.read(missionId);
    // HQ holds the PR, or may: the entry of the shipment finishes this mission, not an error of this host.
    if (latest?.status === 'running' && latest.shipping && handOver?.()) {
      await store.markShipmentWaiting(missionId).catch(error => debug.log('agent-mission', 'shipment-wait-not-marked', { missionId, error: redactSecretText(String(error)) }, { level: 'warn' }));
    } else if (latest?.status === 'running') {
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
    if (record.pushScope) appendMissionWorkerEvent(root, missionId, { kind: 'tool', name: 'push.scope', phase: 'end', summary: (await import('./push-scope.js')).endPushScope(root, record, record.pushScope) });
    // The attempt credential belongs to this worker job, including failure and
    // cancellation paths. Revocation is idempotent when a final line already
    // closed the token at the NEXUS ingress.
    const finalStatus = store.read(missionId)?.status;
    await launchClaim?.stop();
    if (record.hqClaim && finalStatus && ['completed', 'failed', 'cancelled', 'timeout'].includes(finalStatus)) {
      try { await (await import('./hq-mission-claim.js')).requestHqMissionClaim({ action: 'release', ...record.hqClaim, missionId }); }
      catch (error) { debug.log('agent-mission', 'hq-claim-release-failed', { missionId, error: String(error) }, { level: 'warn' }); }
    }
    await releaseRelay?.();
    seat?.leave(); // the worker leads the agent's process group: the seat goes when the last of them is gone
    blocked?.release();
    createMissionLineStore(root).revoke(missionId);
    if (record.workdir && store.read(missionId)?.status !== 'running') {
      try { (await import('../worker/capsule-workspace-store.js')).finishMissionWorkspace(record.workdir, root); }
      catch (wsErr) { debug.log('agent-mission', 'workspace-finish-failed', { missionId, workdir: record.workdir, error: String(wsErr) }); }
    }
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

export function createProcessAgentRunner(root: string, spawnProcess: typeof spawn = spawn, baseEnv: Readonly<Record<string, string | undefined>> = process.env, codexHomePorts?: LiveCodexHomePorts, subagentDeps?: import('../agent/subagent-callable.js').CreateSubagentCallableOpts): MissionAgentRunner {
  return async (record, prompt, line) => {
    if (record.agent === 'acp-hq-relay') throw new Error('HQ relay requires the mission worker');
    if (record.agent === 'subagent') return (await import('./subagent-mission.js')).runSubagentMission(root, record, prompt, subagentDeps);
    if (record.agent === 'agy') return (await import('./agy-acp-mission.js')).runAgyAcpMission(root, record, prompt, { baseEnv });
    const scratch = registerMissionScratch(record.missionId);
    try {
      const task = prompt + '\nUse $TMPDIR for all temporary working copies. It is removed on exit.';
      const child = { ...record, agent: record.agent };
      const full: (AccountAtLineError | SessionAccountClosedError)[] = [];
      for (;;) {
        try {
          if (!full.length) return await runChild(child, task, line, scratch.path);
          const ports = codexHomePorts ?? liveCodexHomePorts(baseEnv.HOME?.trim() || undefined);
          // As the door's own choice: an account that may bill credits is never taken.
          // A new session has read nothing: a later turn's text alone (a red check) would not say what the work is.
          const kept = createMissionOutStore(root), goal = record.continues ? firstGoalOf(id => kept.read(id), record.missionId) : '';
          const said = goal ? kept.replies(record.missionId).at(-1)?.text ?? (record.continues ? kept.replies(record.continues.missionId).at(-1)?.text : undefined) : undefined;
          const whole = goal && !task.includes(goal) ? `${goal}\n\n${said ? `## What the last worker reported\n${said}\n\n` : ''}## What the last turn was told\n${task}` : task;
          return await runChild({ ...child, account: undefined, doorChosen: true, continues: undefined, takeover: true }, `${TAKEOVER_NOTE}\n\n${whole}`, line, scratch.path,
            { ...ports, accounts: () => ports.accounts().filter(a => !full.some(f => f.account === a.account)) });
        } catch (error) {
          if (error instanceof AccountAtLineError || error instanceof SessionAccountClosedError) {
            full.push(error);
            appendMissionWorkerEvent(root, record.missionId, { kind: 'tool', name: 'account.left', phase: 'end', summary: error.message });
            debug.log('agent-mission', 'account-at-line', { missionId: record.missionId, account: error.account, ...(error instanceof AccountAtLineError ? { usedPercent: error.usedPercent, line: error.line } : { why: error.message }) }, { level: 'warn' });
            continue;
          }
          if (full.length) return { code: 1, stderr: `${full.map(f => f.message).join(' · ')} · no other account took it: ${redactSecretText(String((error as Error)?.message ?? error))}`, turns: 1 };
          throw error;
        }
      }
    } finally {
      try { scratch.release(); }
      catch (error) { debug.log('agent-mission', 'scratch-cleanup-failed', { missionId: record.missionId, error: String(error) }, { level: 'error' }); }
    }
  };

  async function runChild(record: MissionOutRecord & { agent: MissionCliAgent; takeover?: boolean }, prompt: string, line: MissionAttemptLine | undefined, path: string, homePorts = codexHomePorts): Promise<MissionAgentResult> {
    // --skip-git-repo-check: a mission folder may be a plain folder (대표 12-04 09:53) — codex refuses it otherwise
    const backend = record.agent === 'codex'
      ? { command: 'codex', args: ['exec', '--json', '--skip-git-repo-check', '--approve-for-me', '--output-last-message', record.outputPath, '-'] }
      : record.agent === 'grok'
        ? { command: 'grok', args: [...GROK_MISSION_ARGS] }
        : { command: 'claude', args: ['-p', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions'] };
    const env = missionChildEnv(root, record.missionId, baseEnv, line, record.agent, record.prompt);
    env.TMPDIR = env.TMP = env.TEMP = path;
    // CODEX-CLI-BODY-ACCOUNT-HOME: the account (pin · else lowest pace) → its CODEX_HOME (llm/accounts.yaml homes) before the login probe.
    const continued = record.continues?.session;
    let picked: CodexCliHomeChoice | null = null;
    try {
      if (record.agent === 'codex') picked = applyMissionCodexHome(env as Record<string, string | undefined>, baseEnv, continued?.account ? { ...record, account: continued.account } : record, homePorts);
      if (continued) assertSessionHome(continued, record.agent === 'codex' ? (env.CODEX_HOME ?? null) : null);
    } catch (error) {
      const closed = record.agent === 'codex' && continued?.account ? codexAccountClosed(continued.account, baseEnv, homePorts) : null;
      throw closed ? new SessionAccountClosedError(continued!.account!, closed) : error;
    }
    const home = record.agent === 'codex' ? (env.CODEX_HOME ?? null) : null;
    // No model named: the policy's own, never the CLI's default (it may be a far dearer one).
    const model = record.model ?? (record.agent === 'codex' ? codexMissionModel(picked?.account ?? record.account) : undefined);
    if (record.agent !== 'grok') backend.args = modelArgs(record.agent, backend.args, model, record.agent === 'codex' ? codexMissionEffort(model) : undefined);
    if (record.continues && record.agent !== 'grok') backend.args = continuedArgs(record.agent, backend.args, record.continues.session.id);
    if (picked) await createMissionOutStore(root).setPids(record.missionId, record.takeover && picked.account
      // status, and a later `mission continue`, follow the account that holds the session now · the account first asked for stays in `requested`
      ? { account: picked.account, codexAccount: { requested: createMissionOutStore(root).read(record.missionId)?.codexAccount?.requested ?? null, used: picked.account } }
      : { codexAccount: { requested: record.account ?? null, used: picked.account } });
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
    let completedTurns = 0;
    let reportedTurns: number | undefined;
    // provider work frames (assistant text · item started/completed) — `turn.started` is not work: codex sends it before the provider
    // answers (a 401 run is thread.started · turn.started · error · turn.failed) · a non-JSON line or a JSON frame of an unknown kind
    // makes the count unprovable (null · judgment withheld)
    let items = 0; let itemsKnown = true;
    let unknownFrame = false;
    let liveState: WorkerState = 'working';
    let sessionSaved: Promise<void> | undefined;
    const measured = measureModel(record.agent, model, home, () => { try { child.kill('SIGTERM'); } catch { /* already exited */ } });
    const paidBy = record.agent === 'codex' ? picked?.account ?? null : null;
    const accountLine = watchCodexLine(paidBy, home, paidBy ? codexAccountLine(paidBy) : null, continued?.id ?? null, () => { try { child.kill('SIGTERM'); } catch { /* already exited */ } });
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
        measured.line(line.trim());
        accountLine.line(line.trim());
        const sessionId = sessionSaved ? null : sessionIdOf(line.trim());
        if (sessionId) sessionSaved = createMissionOutStore(root).setSession(record.missionId, { id: sessionId, home, account: picked?.account ?? null })
          .catch((error: unknown) => { debug.log('agent-mission', 'session-not-recorded', { missionId: record.missionId, error: redactSecretText(String(error)) }, { level: 'warn' }); });
        try {
          const event = JSON.parse(line) as { type?: string; subtype?: string; num_turns?: unknown };
          if (record.agent === 'codex' && event.type === 'turn.completed') completedTurns += 1;
          if (record.agent === 'claude' && event.type === 'result' && typeof event.num_turns === 'number' && Number.isInteger(event.num_turns) && event.num_turns >= 0) reportedTurns = event.num_turns;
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
    child.stdin?.end(record.agent === 'codex' ? codexPrompt(prompt, backend.args) : prompt);
    const outcome = await processOutcome;
    accountLine.close?.();
    await sessionSaved;
    if (outcome.error) throw outcome.error;
    if (accountLine.hit && outcome.code !== 0) throw accountLine.hit; // it had finished by itself = nothing to hand over
    const modelRefused = measured.end(record.model !== undefined && outcome.code === 0);
    if (measured.answered) await createMissionOutStore(root).setPids(record.missionId, { answeredModel: measured.answered });
    debug.log('agent-mission', 'model-measured', { missionId: record.missionId, agent: record.agent, asked: model ?? null, answered: measured.answered });
    if (modelRefused) throw new Error(modelRefused);
    const code = outcome.code ?? null;
    const successfulTurns = record.agent === 'codex' && completedTurns > 0 ? completedTurns : reportedTurns;
    return { code, stderr: redactSecretText(stderrTail), ...(code !== 0 ? { turns: turns === 0 && unknownFrame ? undefined : turns, items: itemsKnown ? items : null } : successfulTurns === undefined ? {} : { turns: successfulTurns }) };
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
      args: [], flags: [`--agent ${missionAgents.join('|')}`, '--model <model>', '--allow-fallback', '--prompt <text>|--prompt-file <path>', '--out <path>', '--workdir <dir>', '--deliverable code|document|data|media', '--keep-work', '--linear-issue-id <id>', '--dry-run', '--output-format json'],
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
    continue: {
      args: ['<missionId>'], flags: ['--prompt-file <path>', '--out <path>', '--output-format json'],
      description: 'Give an ended codex or claude mission one more task in the same session, folder and account',
      responseSchema: { type: 'object', required: ['id', 'missionId', 'status'], properties: { id: { type: 'string', format: 'uuid' }, missionId: { type: 'string', format: 'uuid' }, status: { const: 'running' } } },
    },
    'launch-env': {
      args: [], flags: ['--output-format json'],
      description: 'Print the values of this host that a mission started on another host needs: ssh <host> "$(eln mission launch-env) eln mission run …"',
      responseSchema: { type: 'object', required: ['env'], properties: { env: { type: 'object' } } },
    },
    waiting: {
      args: [], flags: ['--hours <n>', '--output-format json'],
      description: 'Count missions that stopped because the approval review refused an action',
      responseSchema: { type: 'object', required: ['count', 'unread', 'waiting'], properties: { count: { type: 'integer' }, unread: { type: 'integer' }, waiting: { type: 'array', items: { type: 'object', required: ['missionId', 'at', 'cwd', 'result', 'why'] } } } },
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
  /** Start the sender of waiting shipments · default: a process of its own. */
  startShipmentSender?: (queueDir: string) => void;
  /** Can the body start on this host? Default: missionBodyReady; an injected startWorker launches no body, so it has nothing to check. */
  bodyReady?: (body: MissionBodyChoice) => Promise<MissionBodyReady>;
  /** Test seam; production resolves the registered current NEXUS endpoint. */
  resolveNexusUrl?: () => string | null;
  handoffEnv?: Readonly<Record<string, string | undefined>>;
  /** Outside-world HQ reader, injectable for an isolated universe. */
  hqBranchSnapshot?: () => import('./mission-hq-branch.js').HqBranchSnapshot | null | Promise<import('./mission-hq-branch.js').HqBranchSnapshot | null>;
  /** Reason already authorized by the fleet registration door. */
  branchOverrideReason?: string;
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
    .option('--agent <name>', missionAgents.join(', ') + ' (subagent-tools@1) · this body or a failure; omitted = the brain door chooses')
    .option('--model <model>', 'Model the codex or claude CLI must use; another one answering stops the mission')
    .option('--allow-fallback', 'Let the brain door replace the body when it cannot start')
    .option('--prompt <text>', 'Mission prompt')
    .option('--prompt-file <path>', 'Read the prompt from a UTF-8 file')
    .option('--out <path>', 'Internal result file required for fail-closed completion')
    .option('--workdir <dir>', 'Mission working directory')
    .option('--deliverable <kind>', 'What the mission makes: code must end with a commit in this folder · document, data and media with an answer')
    .option('--keep-work', 'acp-hq-relay: leave the commit in this folder for the caller, and send nothing to HQ')
    .option('--linear-issue-id <id>', 'Bind this mission to a verified DEMO subtask')
    .option('--continue-of <missionId>', 'Go on in the session of this ended mission (`eln mission continue` fills it in)')
    .option('--dry-run', 'Resolve and print request without creating a job')
    .option('--json', 'Emit JSON')
    .option('--output-format <format>', 'text or json', 'text')
    .action(async (opts: { agent?: string; model?: string; allowFallback?: boolean; prompt?: string; promptFile?: string; out?: string; workdir?: string; deliverable?: string; keepWork?: boolean; linearIssueId?: string; continueOf?: string; dryRun?: boolean; json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.run); return; }
      const json = !!opts.json || opts.outputFormat === 'json';
      if (!opts.out) return refuse(json, '--out is required', 2);
      if (opts.agent !== undefined && !missionAgents.some(agent => agent === opts.agent)) return refuse(json, `--agent: ${missionAgents.join(' · ')}`, 2);
      if ((opts.prompt === undefined) === (opts.promptFile === undefined)) return refuse(json, 'Specify exactly one of --prompt and --prompt-file', 2);
      const noModel = opts.model === undefined ? null : !opts.model.trim() ? '--model is empty' : opts.allowFallback ? '--model and --allow-fallback exclude each other' : modelRefusal(opts.agent);
      if (noModel) return refuse(json, noModel, 2);
      if (opts.outputFormat && !['text', 'json'].includes(opts.outputFormat)) return refuse(json, '--output-format must be text or json', 2);
      if (opts.keepWork && opts.agent !== 'acp-hq-relay') return refuse(json, '--keep-work is for --agent acp-hq-relay: every other body leaves its commit already', 2);
      if (opts.deliverable !== undefined) {
        const refused = await refuseMissionDeliverable(opts.deliverable);
        if (refused) return refuse(json, refused, 2);
      }
      const advice: string[] = [];
      const printAdvice = () => { for (const line of advice) error(`advice: ${line}\n`); };
      let store: Awaited<ReturnType<typeof storeAt>> | undefined;
      let record: MissionOutRecord | undefined;
      let registeredWorkdir: { path: string; stateRoot: string } | undefined;
      let hqClaim: { goal: string; branch: string; missionId: string } | undefined;
      let workerLaunched = false;
      try {
        const prompt = opts.promptFile ? readFileSync(resolve(opts.promptFile), 'utf8') : opts.prompt ?? '';
        if (!prompt.trim()) return refuse(json, 'The mission prompt is empty', 2);
        let cwd = process.cwd();
        let workdir: string | undefined;
        if (opts.workdir !== undefined) {
          const resolvedWorkdir = resolve(opts.workdir);
          if (!statSync(resolvedWorkdir, { throwIfNoEntry: false })?.isDirectory()) return refuse(json, '--workdir must be an existing directory', 2);
          workdir = realpathSync(resolvedWorkdir);
          cwd = workdir;
        }
        // Branch ownership is checked before a record or worker is created. The reason lives in the
        // submitted goal contract, not in an inferred natural-language instruction.
        const contract = contractFromDocument(prompt);
        const suppliedReason = 'value' in contract ? contract.value.duplicateOverrideReason : undefined;
        if (suppliedReason !== undefined && typeof suppliedReason !== 'string') return refuse(json, 'A duplicate override requires a nonblank reason', 2);
        const { missionHqBranchRefusal } = await import('./mission-hq-branch.js');
        const { branchOverrideFromEnv } = await import('../autopilot/mission-run-lock.js');
        // The written reason and the override setting open both branch checks alike. A blank setting is refused below, in its own words.
        const writtenReason = deps.branchOverrideReason ?? suppliedReason;
        const branchOverride = writtenReason !== undefined ? { override: true, overrideReason: writtenReason } : branchOverrideFromEnv();
        const branchRefusal = await missionHqBranchRefusal(cwd, writtenReason ?? (branchOverride.overrideReason?.trim() || undefined), deps.hqBranchSnapshot);
        if (branchRefusal) return refuse(json, branchRefusal);
        // User projects can share both the package name and AGENTS.md. Require actual mission source.
        const candidate = findElanousRepoRoot(cwd);
        const repoRoot = candidate && existsSync(join(candidate, 'AGENTS.md'))
          && existsSync(join(candidate, 'src/agent-mission/mission-out.ts')) ? candidate : undefined;
        const hqRoot = process.env.ELANOUS_HQ_ROOT?.trim() || inferHqRoot();
        // Outside a checkout, leave proof lookup to the lint kit's own repository root.
        if (repoRoot || statSync(join(hqRoot, 'seat-state'), { throwIfNoEntry: false })?.isDirectory()) {
          const { contractFromDocument } = await import('../kit/goal-contract/index.js');
          const missions = await storeAt();
          const { principlesDoor } = await import('../kit/principles-lint/live.js');
          // A continuation is judged by the goal its session started from; the red it carries back is no new goal.
          const goalText = opts.continueOf ? firstGoalOf(id => missions.read(id), opts.continueOf) : prompt;
          principlesDoor('launch', { subject: 'goal', id: 'mission run', evidenceTags: [], contract: contractFromDocument(goalText), goalText, repoRoot }, { warn: line => advice.push(line) });
        }
        const targetOutputPath = resolve(opts.out);
        if (opts.dryRun) {
          printAdvice();
          out(opts, { agent: opts.agent ?? 'brain-door', promptChars: prompt.length, outputConfigured: true, cwd, ...(workdir ? { workdir } : {}), resolved: true });
          return;
        }
        try { (await import('../worker/body-seat.js')).noteBodySeats(); } catch (error) { debug.log('body-seat', 'sizes-unreadable', { error: String(error) }, { level: 'warn' }); }
        const stateRootForBody = await root();
        const ready = deps.bodyReady ?? (deps.startWorker ? async (): Promise<MissionBodyReady> => ({ ok: true }) : (b: MissionBodyChoice) => missionBodyReady(stateRootForBody, b));
        const missions = await storeAt();
        if (opts.continueOf) await settleChain(missions, opts.continueOf);
        const prior = opts.continueOf ? missions.read(opts.continueOf) : null;
        const cannot = opts.continueOf ? continueRefusal(id => missions.read(id), opts.continueOf) ?? continueMismatch(prior!, cwd, opts.deliverable) : null;
        if (cannot) return refuse(json, cannot);
        // Only the body that owns the session can go on in it.
        const allowFallback = !prior && (!opts.agent || !!opts.allowFallback);
        let chosen: MissionBodyChoice | undefined = prior ? { agent: prior.agent, ...(prior.account ? { account: prior.account } : {}), ...(prior.doorChosen ? { doorChosen: true as const } : {}) }
          : opts.agent ? { agent: opts.agent as MissionAgent } : undefined;
        const tried: Array<{ agent: MissionAgent; why: string }> = [];
        if (chosen) {
          const verdict = await ready(chosen);
          if (!verdict.ok) {
            await reportMissionBody(stateRootForBody, chosen, { ok: false, class: verdict.reason, why: verdict.detail });
            if (!allowFallback) return refuse(json, `${verdict.reason}: ${verdict.detail}`);
            tried.push({ agent: chosen.agent, why: `${verdict.reason}: ${verdict.detail}` });
            chosen = undefined;
          }
        }
        if (!chosen) {
          const next = await nextMissionBody(stateRootForBody, tried, { ready });
          if (!next.ok) return refuse(json, `no-body: ${[...tried.map(t => t.why), next.refused].join(' · ')}`);
          chosen = next.body;
        }
        store = await storeAt();
        const linearLink = opts.linearIssueId
          ? await (await import('../intake-plane/linear-mission-sync.js')).resolveDemoLinearMissionLink(opts.linearIssueId)
          : undefined;
        const missionId = randomUUID();
        const { launchPushScope, pushScopeText } = await import('./push-scope.js');
        const pushScope = chosen.agent === 'acp-hq-relay' ? undefined : launchPushScope(await root(), cwd, chosen.agent);   // HQ pushes for a relay mission
        // FLEET-CODEX-OUTPUT-SYMLINK: the agent writes the internal file under the real directory · the reported target is unchanged
        const outputPath = canonicalOutputPath(`${targetOutputPath}.eln-mission-${missionId}.tmp`);
        const goalFileDigest = opts.promptFile ? createHash('sha256').update(prompt, 'utf8').digest('hex') : undefined;
        const dedupWorkdir = missionWorkingDirectory(cwd);
        const missionDir = join(await root(), 'agent-missions');
        let goalLock: AsyncLockHandle | undefined;
        const { spawnSync } = await import('node:child_process');
        const gitBranchAt = (dir: string): string => {
          const r = spawnSync('git', ['-C', dir, 'symbolic-ref', '--short', 'HEAD'], { encoding: 'utf8' });
          return r.status === 0 ? (r.stdout ?? '').trim() : '';
        };
        const missionBranch = process.env.ELANOUS_MISSION_BRANCH?.trim() || pushScope?.branch || gitBranchAt(workdir ?? cwd);
        const { admitMissionBranch } = await import('../autopilot/mission-run-lock.js');
        if (missionBranch || process.env.ELANOUS_MISSION_BRANCH !== undefined || branchOverride.override) {
          const hqDir = process.env.ELANOUS_HQ_CONDUCTOR_DIR?.trim() || join(stateRootForBody, 'loop-agents', 'fleet-conductor');
          const admission = admitMissionBranch({ branch: missionBranch, missionId, hqDir, ...branchOverride });
          if (!admission.ok) return refuse(json, admission.reason);
          if (admission.overridden) {
            debug.log('agent-mission', 'branch-override', { missionId, branch: missionBranch, reason: admission.reason, conflictHost: admission.conflict.host, conflictMissionId: admission.conflict.missionId });
          }
        }
        if (goalFileDigest) {
          mkdirSync(missionDir, { recursive: true, mode: 0o700 });
          goalLock = await acquireLockAsync(join(missionDir, 'goal-launch.lock'), { breakDeadHolder: true });
        }
        try {
          if (goalLock && goalFileDigest) {
            for (const name of readdirSync(missionDir)) {
              if (!name.endsWith('.json') || !validId(name.slice(0, -5))) continue;
              const existing = JSON.parse(readFileSync(join(missionDir, name), 'utf8')) as MissionOutRecord;
              if (existing.missionId !== name.slice(0, -5) || !['running', 'completed', 'cancelled', 'failed', 'timeout'].includes(existing.status)) throw new Error(`Mission record is invalid: ${name}`);
              if (existing.status === 'running' && typeof existing.cwd === 'string' && missionWorkingDirectory(existing.cwd) === dedupWorkdir
                && (existing.goalFileDigest === goalFileDigest || (!existing.goalFileDigest && existing.prompt === prompt))) {
                process.exitCode = 1;
                out(opts, { refused: true, missionId: existing.missionId, reason: 'A mission with this goal is already running' });
                return;
              }
            }
            if (!goalLock.stillHeld()) throw new Error('Mission goal lock lost before launch');
          }
          const goalId = prior?.goalId ?? contractGoalId(prior ? firstGoalOf(id => missions.read(id), prior.missionId) : prompt);
          if (chosen.agent === 'acp-hq-relay' && goalId && missionBranch && (!deps.startWorker || (await import('../llm/brain-relay/serve-facts.js')).relayUrlHere())) {
            const pending = { goal: goalId, branch: missionBranch, missionId };
            const { requestHqMissionClaim } = await import('./hq-mission-claim.js');
            // An HQ that cannot answer never stops a start. The worker asks again, with the same claim, while it lives.
            const ask = async (): Promise<Awaited<ReturnType<typeof requestHqMissionClaim>>> => {
              try { return await requestHqMissionClaim({ action: 'claim', ...pending }); }
              catch (error) {
                debug.log('agent-mission', 'hq-claim-unheard', { missionId, goal: goalId, branch: missionBranch, error: redactSecretText(String(error)).slice(0, 240) }, { level: 'warn' });
                return { ok: true };
              }
            };
            let remote = await ask();
            if (!remote.ok && remote.active) {
              // Only the owning host has authoritative local process information.
              // An unknown/missing PID or process group is not evidence of death.
              const previous = store.read(remote.active);
              const pid = previous?.workerPid;
              let groupGone = false;
              if (process.platform !== 'win32' && Number.isSafeInteger(pid) && pid! > 0 && !isPidAlive(pid!)) {
                try { process.kill(-pid!, 0); }
                catch (error) { groupGone = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
              }
              if (groupGone && !previous?.shipping && previous?.hqClaim?.goal === goalId && previous.hqClaim.branch === missionBranch) {
                const settled = await settleDeadMission(store, previous);
                if (['completed', 'failed', 'cancelled', 'timeout'].includes(settled.status)) {
                  await requestHqMissionClaim({ action: 'release', ...previous.hqClaim, missionId: previous.missionId }).catch(() => undefined);
                  remote = await ask();
                }
              }
            }
            if (!remote.ok) {
              process.exitCode = 1;
              out(opts, { refused: true, reason: 'A mission for this goal and branch is already running', missionId: remote.active });
              return;
            }
            hqClaim = pending;
          }
          const claim = await createForBranch(stateRootForBody, cwd, (branch, warned) => createForGoal(stateRootForBody, goalId, prompt, goalFileDigest ? dedupWorkdir : undefined, () => store!.create({ goalContent: prompt, ...(hqClaim ? { hqClaim: { goal: hqClaim.goal, branch: hqClaim.branch } } : {}), ...(branch ? { branch } : {}), ...(goalId ? { goalId } : {}), ...(goalFileDigest ? { goalFileDigest } : {}), missionId, agent: chosen!.agent, ...(opts.agent && opts.agent !== chosen.agent ? { requestedAgent: opts.agent as MissionAgent } : {}), ...(chosen.account ? { account: chosen.account } : {}), ...(opts.model ?? prior?.model ?? prior?.answeredModel ? { model: opts.model ?? prior!.model ?? prior!.answeredModel } : {}), ...(chosen.doorChosen ? { doorChosen: true as const } : {}), ...(allowFallback ? { allowFallback: true as const } : {}), ...(prior ? { continues: { missionId: prior.missionId, session: prior.session! } } : {}), prompt: pushScope ? `${prompt.trimEnd()}\n\n${pushScopeText(pushScope)}\n` : prompt, ...(pushScope ? { pushScope } : {}), ...(opts.deliverable ? { deliverable: opts.deliverable } : {}), ...(opts.keepWork ? { keepsWork: true as const } : {}), cwd, ...(workdir ? { workdir } : {}), outputPath, targetOutputPath, ...(linearLink ? { linearLink } : {}) }), warned));
          if ('active' in claim) {
            if (hqClaim) { await (await import('./hq-mission-claim.js')).requestHqMissionClaim({ action: 'release', ...hqClaim }).catch(() => undefined); hqClaim = undefined; }
            process.exitCode = 1;
            const reason = 'branchConflict' in claim ? 'A mission on this branch is already running' : 'A mission for this goal is already running';
            if (json) out(opts, { refused: true, reason, missionId: claim.active });
            else write(`REFUSED: ${reason}: ${claim.active}\n`);
            return;
          }
          record = claim.record;
        } finally { goalLock?.release(); }
        // The new record comes first: a session is never promised to a mission that does not exist.
        if (prior) { const taken = await store.takeSession(prior.missionId, missionId); if (taken) throw new Error(taken); }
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
        mkdirSync(dirname(targetOutputPath), { recursive: true });
        let workerPid: number;
        let workerGone: (() => boolean) | undefined;
        if (deps.startWorker) workerPid = deps.startWorker(await root(), record.missionId);
        else {
          const { spawn } = await import('node:child_process');
          const entry = process.argv[1];
          if (!entry) throw new Error('Cannot resolve the CLI entry point');
          const stateRoot = await root();
          const handEnv = missionChildEnv(stateRoot, record.missionId, { ...process.env, ELANOUS_NEXUS_URL: nexusUrl ?? undefined }, undefined, record.agent, record.prompt);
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
          // Its name travels on the record: the worker judges the same account again, and a run whose account nobody can name is refused.
          const pinned = record.agent === 'codex' ? pinCodexWorkerHome(workerEnv, process.env)?.account : null;
          if (pinned) await store.setPids(record.missionId, { account: pinned });
          const verdict = wd.validateElanWorkdirContract({ ...body, env: workerEnv }, {
            scope: 'mission', policy: wpolicy, extraEnv: MISSION_GENERATED_ENV_KEYS,
          });
          if (!verdict.ok) throw new Error(wd.elanWorkdirRefusalLine(verdict));
          // The supervisor needs the claim credential; missionChildEnv strips it again before a brain or tool starts.
          const relayUrl = (await import('../llm/brain-relay/serve-facts.js')).relayUrlHere(process.env);
          const relayToken = (await import('../config.js')).keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN');
          if (relayUrl) Object.assign(workerEnv, { ELANOUS_BRAIN_RELAY_URL: relayUrl });
          if (relayToken) Object.assign(workerEnv, { ELANOUS_BRAIN_RELAY_TOKEN: relayToken });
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
          workerGone = () => child.exitCode !== null || child.signalCode !== null;
        }
        workerLaunched = true;
        await store.setPids(record.missionId, { workerPid });
        if (workdir) {
          const stateRoot = await root();
          try {
            const ws = await import('../worker/capsule-workspace-store.js');
            ws.registerWorkspace(workdir, ws.gitCommonRepo(workdir) ?? '', 'mission-workdir', undefined, stateRoot, { pid: workerPid, owner: `mission:${record.missionId}` });
            registeredWorkdir = { path: workdir, stateRoot };
          } catch (regErr) { debug.log('agent-mission', 'workspace-register-failed', { missionId: record.missionId, workdir, error: String(regErr) }); }
        }
        if (workerGone) {
          // `running` is answered only after the worker itself said it started; a slow start keeps `running` and status settles it.
          const until = Date.now() + 15_000;   // not-policy: a local process start bound
          let live = store.read(record.missionId);
          while (live?.status === 'running' && !live.workerStartedAt && !workerGone() && Date.now() < until) {
            await Bun.sleep(50);
            live = store.read(record.missionId);
          }
          if (live?.status === 'running' && !live.workerStartedAt && workerGone()) live = store.read(record.missionId);
          if (live?.status === 'running' && !live.workerStartedAt && workerGone()) throw new Error('worker-never-started: the mission worker exited before its body started');
          if (live?.status === 'failed') throw new Error(live.error ?? 'the mission failed at its start');
        }
        printAdvice();
        out(opts, { id: record.missionId, missionId: record.missionId, body: record.agent, status: 'running', artifacts: [] });
      } catch (e) {
        if (hqClaim && !workerLaunched) {
          try { await (await import('./hq-mission-claim.js')).requestHqMissionClaim({ action: 'release', ...hqClaim }); }
          catch (error) { debug.log('agent-mission', 'hq-claim-release-failed', { missionId: hqClaim.missionId, error: String(error) }, { level: 'warn' }); }
        }
        if (registeredWorkdir) {
          try { (await import('../worker/capsule-workspace-store.js')).finishMissionWorkspace(registeredWorkdir.path, registeredWorkdir.stateRoot); }
          catch { /* bookkeeping failure never masks launch error */ }
        }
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
      const record = await settleDeadMission(store, await recoverInterruptedShipment(store, current, stateRoot, deps.startShipmentSender));
      const lockStale = store.lockStale(missionId);
      if (lockStale && !deps.emit) {
        const { registerStandaloneLogSink } = await import('../domains/standalone-log-sink.js');
        await registerStandaloneLogSink('agent-mission');
        debug.log('agent-mission', 'lock-stale', { missionId, recovery: 'manual-or-retry', observedBy: 'status' });
      }
      const workerEvents = readMissionWorkerEvents(stateRoot, missionId);
      const waits = approvalWait(record);
      const publicRecord = {
        id: record.missionId, missionId: record.missionId, agent: record.agent,
        status: missionOutPublicStatus(record.status),
        workerState: waits ? { state: 'needs-approval' as const, reason: waits } : resolveMissionLiveWorkerView(record.status, workerEvents, { lockStale }),
        lockStale,
        ...(record.requestedAgent !== undefined ? { requestedAgent: record.requestedAgent } : {}),
        ...(record.account !== undefined ? { account: record.account } : {}),
        ...(record.model !== undefined ? { model: record.model } : {}),
        ...(record.answeredModel !== undefined ? { answeredModel: record.answeredModel } : {}),
        ...(record.testedGreen ? { testedGreen: true } : {}),
        ...(record.tried !== undefined ? { tried: record.tried } : {}),
        ...(record.deliverable !== undefined ? { deliverable: record.deliverable } : {}),
        ...(record.result !== undefined ? { body: record.result, artifacts: [record.targetOutputPath] }
          : record.error !== undefined ? { body: record.error, artifacts: [] as string[] }
            : { artifacts: [] as string[] }),
        createdAt: record.createdAt, updatedAt: record.updatedAt,
        ...(record.doneReceived ? { doneReceived: true } : {}),
        ...(record.status === 'running' && record.shipmentWaiting ? { shipmentWaiting: true } : {}),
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

  cmd.command('launch-env').description(missionUsage.commands['launch-env'].description)
    .option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (opts: { json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands['launch-env']); return; }
      const env = (await import('./launch-env.js')).launchEnv(await root());
      if (opts.json || opts.outputFormat === 'json') { out(opts, { env }); return; }
      write(Object.entries(env).map(([key, value]) => `${key}='${value.replaceAll("'", "'\\''")}' `).join(''));
    });

  cmd.command('waiting').description(missionUsage.commands.waiting.description)
    .option('--hours <n>', 'How far back to look', '24')
    .option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (opts: { hours: string; json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.waiting); return; }
      const hours = Number(opts.hours);
      if (!(hours > 0)) { error('--hours must be a positive number\n'); process.exitCode = 2; return; }
      const { waiting, unread } = waitingMissions(await root(), Date.now() - hours * 3_600_000);
      if (opts.json || opts.outputFormat === 'json') { out(opts, { count: waiting.length, unread, waiting }); return; }
      write(`${waiting.length} mission(s) waiting for approval in the last ${hours} h${unread ? ` · ${unread} record(s) unreadable` : ''}\n`);
      for (const w of waiting) write(`  ${w.missionId} · ${w.at} · ${w.result}\n    ${w.why}\n    ${w.cwd}\n`);
    });

  cmd.command('cancel <missionId>')
    .option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (missionId: string, opts: { json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.cancel); return; }
      const stateRoot = await root();
      const store = await storeAt();
      try {
        const current = store.read(missionId);
        if (current) await recoverInterruptedShipment(store, current, stateRoot, deps.startShipmentSender);
        const { record, transitioned } = await store.cancel(missionId);
        if (transitioned) {
          appendMissionWorkerEvent(stateRoot, missionId, { kind: 'state', state: 'failed', message: 'cancelled' });
          appendMissionWorkerEvent(stateRoot, missionId, { kind: 'result', ok: false, summary: 'cancelled' });
        }
        if (record.workerPid && transitioned) {
          await terminateTree({ pid: record.workerPid }, { group: true, pidFallback: true });
        }
        if (transitioned && record.workdir) {
          try { (await import('../worker/capsule-workspace-store.js')).finishMissionWorkspace(record.workdir, stateRoot); }
          catch (wsErr) { debug.log('agent-mission', 'workspace-finish-failed', { missionId, workdir: record.workdir, error: String(wsErr) }); }
        }
        out(opts, { id: missionId, missionId, status: missionOutPublicStatus(record.status), workerState: missionOutWorkerView(record.status), cancelled: record.status === 'cancelled' });
      } catch (e) { error(`${String(e)}\n`); process.exitCode = 1; }
    });

  // MISSION-AUTO-HARVEST C2: the HQ harvester relaunches a mission that ended on a provider auth error or with zero turns once on
  // the other provider — the same prompt · folder · output through the one `mission run` door (dispatched in this process).
  cmd.command('relaunch <missionId>')
    .description(missionUsage.commands.relaunch.description)
    .option('--agent <name>', missionAgents.join(', ') + ' (subagent-tools@1)').option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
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
        await cmd.parseAsync(['run', '--agent', opts.agent!, '--prompt-file', promptFile, '--out', record.targetOutputPath, ...(record.workdir ? ['--workdir', record.workdir] : []), ...(record.deliverable ? ['--deliverable', record.deliverable] : []), '--output-format', opts.json ? 'json' : (opts.outputFormat ?? 'text')], { from: 'user' });
      } finally { process.chdir(here); }
    });

  cmd.command('continue <missionId>')
    .description(missionUsage.commands.continue.description)
    .requiredOption('--prompt-file <path>', 'What the ended session must do now').option('--out <path>', 'Result file (default: next to the ended mission\'s)')
    .option('--json', 'Emit JSON').option('--output-format <format>', 'text or json', 'text')
    .action(async (missionId: string, opts: { promptFile: string; out?: string; json?: boolean; outputFormat?: string; usage?: boolean }, command: Command) => {
      if (opts.usage || command.optsWithGlobals().usage) { out({ json: true }, missionUsage.commands.continue); return; }
      const json = !!opts.json || opts.outputFormat === 'json';
      const missions = await storeAt();
      await settleChain(missions, missionId);
      const prior = missions.read(missionId), refused = continueRefusal(id => missions.read(id), missionId);
      if (refused || !prior) return refuse(json, refused ?? missionId);
      const promptFile = resolve(opts.promptFile), target = opts.out ? resolve(opts.out) : `${prior.targetOutputPath}.continue-${missionId.slice(0, 8)}`;
      const here = process.cwd();
      process.chdir(prior.cwd);   // `mission run` records its folder from the cwd
      try {
        await cmd.parseAsync(['run', '--continue-of', missionId, '--prompt-file', promptFile, '--out', target, ...(prior.deliverable ? ['--deliverable', prior.deliverable] : []), ...(json ? ['--output-format', 'json'] : [])], { from: 'user' });
      } finally { process.chdir(here); }
    });

  cmd.command('__ask-doctor', { hidden: true }).action(async () => {
    const input = JSON.parse(await Bun.stdin.text()) as { host?: unknown; question?: Record<string, unknown> };
    const { answerOnHq } = await import('../kit/ask-doctor/live.js');
    out({ json: true }, typeof input.host === 'string' && input.question ? await answerOnHq(await root(), input.question, input.host) : { ok: false, code: 'invalid-question', status: 400 });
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

  cmd.command('__ship-wait <queueDir>', { hidden: true }).action(async (queueDir: string) => {
    const { runShipmentSender } = await import('./hq-relay-mission.js');
    await runShipmentSender({ queueDir });
  });
  return cmd;
}

export function registerLightMissionOutCommand(program: Command): void {
  registerMissionOutCommand(program, { replyLogCategory: 'mission.reply' });
}
