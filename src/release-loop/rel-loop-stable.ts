// REL-LOOP-STABLE (0.4.2 P0) — autonomous unmanned release loop manager.
// Connects the release graph stages (cut → rehearsal-hard → preauth-go → publish → board-flip → update-all)
// with the real single pre-signature gate (src/kit/release-preauth · #40676), single-flight per-version lock,
// mid-run restart recovery from persisted state, and automatic surgery mode on read/write/stage failure.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { preAuthGate, type PreAuthGateIo } from '../kit/release-preauth/index.js';
import type { BoardFlipResult } from './release-graph-exec.js';

export type ReleaseManagerStageId =
  | 'cut'
  | 'rehearsal-hard'
  | 'preauth-go'
  | 'publish'
  | 'board-flip'
  | 'update-all';

export const RELEASE_STAGE_ORDER: readonly ReleaseManagerStageId[] = [
  'cut',
  'rehearsal-hard',
  'preauth-go',
  'publish',
  'board-flip',
  'update-all',
];

export type SurgeryCause = 'read-failure' | 'write-failure' | 'noncritical-guard' | 'hard-step-failure';

export class ReleaseStageError extends Error {
  readonly causeKind: SurgeryCause;
  constructor(causeKind: SurgeryCause, message: string) {
    super(message);
    this.name = 'ReleaseStageError';
    this.causeKind = causeKind;
  }
}

export interface SurgeryRecord {
  readonly active: boolean;
  readonly enteredAt: string | null;
  readonly step: ReleaseManagerStageId | null;
  readonly cause: SurgeryCause | null;
  readonly reason: string | null;
  readonly auditPath: string | null;
}

export interface StageOutcome {
  readonly stage: ReleaseManagerStageId;
  readonly status: 'done' | 'failed';
  readonly at: string;
  readonly ref?: string;
  readonly error?: string;
}

export interface ReleaseManagerEvent {
  readonly at: string;
  readonly kind: string;
  readonly version: string;
  readonly stage?: ReleaseManagerStageId;
  readonly detail?: Record<string, unknown>;
}

export interface ReleaseManagerState {
  version: string;
  nextVersion: string;
  startedAt: string;
  updatedAt: string;
  runCount: number;
  resumedFromRestart: boolean;
  done: boolean;
  humanApprovals: number;
  extraHumanInterventions: number;
  preAuthUseId: string | null;
  cutSha: string | null;
  notesSha256: string | null;
  rehearsalAt: string | null;
  rehearsalOk: boolean;
  publishedAt: string | null;
  boardFlipped: { readonly from: string | null; readonly to: string } | null;
  installedVersion: string | null;
  surgeryMode: SurgeryRecord;
  stages: Partial<Record<ReleaseManagerStageId, StageOutcome>>;
}

export interface ReleaseManagerDeps {
  readonly stateRoot: string;
  readonly version: string;
  readonly nextVersion: string;
  readonly notesFile: string;
  readonly approvalMode: 'signed' | 'none';
  readonly preAuthIo: PreAuthGateIo;
  readonly now?: () => Date;
  // 출처: 내부 문서 `release-loop-agent`
  readonly staleLockMs?: number;
  readonly runCut: (version: string) => Promise<{ readonly cutSha: string; readonly ref: string }>;
  readonly runHardRehearsal: (version: string, cutSha: string) => Promise<{ readonly ok: boolean; readonly ref: string; readonly at?: string }>;
  readonly runPublish: (version: string, cutSha: string, preAuthId: string) => Promise<{ readonly ref: string }>;
  readonly runBoardFlip: (version: string, nextVersion: string) => Promise<BoardFlipResult>;
  readonly runUpdateAll: (version: string) => Promise<{ readonly installedVersion: string; readonly ref: string }>;
  readonly readState?: (path: string) => string;
  readonly writeState?: (path: string, content: string) => void;
  readonly readNotes?: (path: string) => Buffer;
  readonly onBeforeStage?: (stage: ReleaseManagerStageId, state: ReleaseManagerState) => Promise<void> | void;
  readonly onAfterStage?: (stage: ReleaseManagerStageId, state: ReleaseManagerState) => Promise<void> | void;
}

export interface ReleaseManagerResult {
  readonly version: string;
  readonly ok: boolean;
  readonly skipped: boolean;
  readonly skipReason: string | null;
  readonly stagesExecuted: readonly ReleaseManagerStageId[];
  readonly stagesCompleted: readonly ReleaseManagerStageId[];
  readonly humanApprovals: number;
  readonly extraHumanInterventions: number;
  readonly preAuthUseId: string | null;
  readonly boardFlipped: { readonly from: string | null; readonly to: string } | null;
  readonly installedVersion: string | null;
  readonly surgeryMode: SurgeryRecord;
  readonly resumedFromRestart: boolean;
  readonly statePath: string;
  readonly ledgerPath: string;
  readonly surgeryAuditPath: string;
  readonly events: readonly ReleaseManagerEvent[];
}

export function releaseManagerDir(stateRoot: string, version: string): string {
  return join(stateRoot, 'release-manager', version);
}

export function releaseManagerStatePath(stateRoot: string, version: string): string {
  return join(releaseManagerDir(stateRoot, version), 'state.json');
}

export function releaseManagerLedgerPath(stateRoot: string, version: string): string {
  return join(releaseManagerDir(stateRoot, version), 'ledger.jsonl');
}

export function releaseManagerSurgeryAuditPath(stateRoot: string, version: string): string {
  return join(releaseManagerDir(stateRoot, version), 'surgery-audit.jsonl');
}

function releaseManagerLockPath(stateRoot: string, version: string): string {
  return join(stateRoot, 'release-manager', `${version}.lock`);
}

function emptySurgery(): SurgeryRecord {
  return { active: false, enteredAt: null, step: null, cause: null, reason: null, auditPath: null };
}

function initialState(version: string, nextVersion: string, at: string): ReleaseManagerState {
  return {
    version,
    nextVersion,
    startedAt: at,
    updatedAt: at,
    runCount: 1,
    resumedFromRestart: false,
    done: false,
    humanApprovals: 0,
    extraHumanInterventions: 0,
    preAuthUseId: null,
    cutSha: null,
    notesSha256: null,
    rehearsalAt: null,
    rehearsalOk: false,
    publishedAt: null,
    boardFlipped: null,
    installedVersion: null,
    surgeryMode: emptySurgery(),
    stages: {},
  };
}

function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

function classifyError(error: unknown, fallback: SurgeryCause): { cause: SurgeryCause; reason: string } {
  if (error instanceof ReleaseStageError) {
    return { cause: error.causeKind, reason: error.message };
  }
  const reason = error instanceof Error ? error.message : String(error);
  const code = (error as NodeJS.ErrnoException | null)?.code ?? '';
  if (/read-fail|EACCES|ENOENT|read error|unreadable/i.test(`${code} ${reason}`)) {
    return { cause: 'read-failure', reason };
  }
  if (/write-fail|ENOSPC|EROFS|EIO|write error/i.test(`${code} ${reason}`)) {
    return { cause: 'write-failure', reason };
  }
  return { cause: fallback, reason };
}

function tryAcquireLock(lockDir: string, staleLockMs: number, nowMs: number): boolean {
  mkdirSync(dirname(lockDir), { recursive: true });
  try {
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, 'owner.json'), `${JSON.stringify({ pid: process.pid, atMs: nowMs })}\n`);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== 'EEXIST') throw error;
    try {
      const ownerPath = join(lockDir, 'owner.json');
      let lockedAt = statSync(lockDir).mtimeMs;
      if (existsSync(ownerPath)) {
        const parsed = JSON.parse(readFileSync(ownerPath, 'utf8')) as { atMs?: number };
        if (typeof parsed.atMs === 'number') lockedAt = parsed.atMs;
      }
      if (nowMs - lockedAt >= staleLockMs) {
        rmSync(lockDir, { recursive: true, force: true });
        mkdirSync(lockDir);
        writeFileSync(join(lockDir, 'owner.json'), `${JSON.stringify({ pid: process.pid, atMs: nowMs })}\n`);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }
}

export function readReleaseManagerLedger(stateRoot: string, version: string): ReleaseManagerEvent[] {
  const path = releaseManagerLedgerPath(stateRoot, version);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as ReleaseManagerEvent);
}

export function readSurgeryAudit(stateRoot: string, version: string): Array<Record<string, unknown>> {
  const path = releaseManagerSurgeryAuditPath(stateRoot, version);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

/**
 * Run the autonomous unmanned release loop for one version.
 * Order: cut → rehearsal-hard → preauth-go → publish → board-flip → update-all.
 * Single-flight locked per version; restart-resumable; enters surgery mode automatically on any failure.
 */
export async function runReleaseManager(deps: ReleaseManagerDeps): Promise<ReleaseManagerResult> {
  const clock = deps.now ?? (() => new Date());
  const nowDate = () => clock();
  const nowIso = () => nowDate().toISOString();
  // 출처: 내부 문서 `release-loop-agent`
  const staleLockMs = deps.staleLockMs ?? 10 * 60_000;
  const statePath = releaseManagerStatePath(deps.stateRoot, deps.version);
  const ledgerPath = releaseManagerLedgerPath(deps.stateRoot, deps.version);
  const surgeryPath = releaseManagerSurgeryAuditPath(deps.stateRoot, deps.version);
  const lockDir = releaseManagerLockPath(deps.stateRoot, deps.version);
  const readStateFn = deps.readState ?? ((p: string) => readFileSync(p, 'utf8'));
  const writeStateFn = deps.writeState ?? atomicWrite;
  const readNotesFn = deps.readNotes ?? ((p: string) => readFileSync(p));

  const events: ReleaseManagerEvent[] = [];
  const appendLedger = (kind: string, stage?: ReleaseManagerStageId, detail?: Record<string, unknown>): void => {
    const ev: ReleaseManagerEvent = {
      at: nowIso(),
      kind,
      version: deps.version,
      ...(stage ? { stage } : {}),
      ...(detail ? { detail } : {}),
    };
    events.push(ev);
    try {
      mkdirSync(dirname(ledgerPath), { recursive: true });
      appendFileSync(ledgerPath, `${JSON.stringify(ev)}\n`);
    } catch { /* fallback audit handles durable surgery recording */ }
  };

  const lockHeld = tryAcquireLock(lockDir, staleLockMs, nowDate().getTime());
  if (!lockHeld) {
    appendLedger('concurrent-skip', undefined, { reason: 'concurrent-lock-held' });
    return {
      version: deps.version,
      ok: false,
      skipped: true,
      skipReason: 'concurrent-lock-held',
      stagesExecuted: [],
      stagesCompleted: [],
      humanApprovals: 0,
      extraHumanInterventions: 0,
      preAuthUseId: null,
      boardFlipped: null,
      installedVersion: null,
      surgeryMode: emptySurgery(),
      resumedFromRestart: false,
      statePath,
      ledgerPath,
      surgeryAuditPath: surgeryPath,
      events,
    };
  }

  const stagesExecuted: ReleaseManagerStageId[] = [];
  let state: ReleaseManagerState = initialState(deps.version, deps.nextVersion, nowIso());

  const enterSurgery = (step: ReleaseManagerStageId, cause: SurgeryCause, reason: string): ReleaseManagerResult => {
    const at = nowIso();
    const record: SurgeryRecord = {
      active: true,
      enteredAt: at,
      step,
      cause,
      reason,
      auditPath: surgeryPath,
    };
    state.surgeryMode = record;
    state.updatedAt = at;
    state.stages[step] = { stage: step, status: 'failed', at, error: reason };
    try {
      mkdirSync(dirname(surgeryPath), { recursive: true });
      appendFileSync(surgeryPath, `${JSON.stringify({ at, version: deps.version, step, cause, reason, mode: 'surgery' })}\n`);
    } catch { /* best-effort */ }
    appendLedger('auto-surgery', step, { cause, reason, auditPath: surgeryPath });
    try {
      writeStateFn(statePath, `${JSON.stringify(state, null, 2)}\n`);
    } catch { /* primary write may be the injected fault */ }
    return buildResult(false);
  };

  const persist = (stage: ReleaseManagerStageId): void => {
    state.updatedAt = nowIso();
    try {
      writeStateFn(statePath, `${JSON.stringify(state, null, 2)}\n`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ReleaseStageError('write-failure', `state write failed at ${stage}: ${msg}`);
    }
  };

  const buildResult = (ok: boolean): ReleaseManagerResult => ({
    version: deps.version,
    ok,
    skipped: false,
    skipReason: null,
    stagesExecuted,
    stagesCompleted: RELEASE_STAGE_ORDER.filter(s => state.stages[s]?.status === 'done'),
    humanApprovals: state.humanApprovals,
    extraHumanInterventions: state.extraHumanInterventions,
    preAuthUseId: state.preAuthUseId,
    boardFlipped: state.boardFlipped,
    installedVersion: state.installedVersion,
    surgeryMode: state.surgeryMode,
    resumedFromRestart: state.resumedFromRestart,
    statePath,
    ledgerPath,
    surgeryAuditPath: surgeryPath,
    events,
  });

  try {
    if (existsSync(statePath)) {
      try {
        const raw = readStateFn(statePath);
        const parsed = JSON.parse(raw) as ReleaseManagerState;
        state = parsed;
      } catch (error) {
        const { reason } = classifyError(error, 'read-failure');
        return enterSurgery('cut', 'read-failure', `state read failed: ${reason}`);
      }
      if (state.done) {
        appendLedger('already-done', undefined, { boardFlipped: state.boardFlipped, installedVersion: state.installedVersion });
        return buildResult(true);
      }
      const alreadyDone = RELEASE_STAGE_ORDER.filter(s => state.stages[s]?.status === 'done');
      state.runCount = (state.runCount ?? 1) + 1;
      if (alreadyDone.length > 0) {
        state.resumedFromRestart = true;
        appendLedger('restart-resume', undefined, { runCount: state.runCount, completedStages: alreadyDone });
      }
    } else {
      appendLedger('run-started', undefined, { nextVersion: deps.nextVersion, approvalMode: deps.approvalMode });
      try {
        persist('cut');
      } catch (error) {
        const { cause, reason } = classifyError(error, 'write-failure');
        return enterSurgery('cut', cause, reason);
      }
    }

    for (const stage of RELEASE_STAGE_ORDER) {
      if (state.stages[stage]?.status === 'done') {
        appendLedger('stage-reused', stage, { ref: state.stages[stage]?.ref ?? null });
        continue;
      }
      try {
        if (deps.onBeforeStage) await deps.onBeforeStage(stage, state);
        if (stage === 'cut') {
          const cut = await deps.runCut(deps.version);
          state.cutSha = cut.cutSha;
          state.stages.cut = { stage: 'cut', status: 'done', at: nowIso(), ref: cut.ref };
          stagesExecuted.push('cut');
          appendLedger('stage-done', 'cut', { cutSha: cut.cutSha, ref: cut.ref });
          persist('cut');
        } else if (stage === 'rehearsal-hard') {
          if (!state.cutSha) throw new ReleaseStageError('read-failure', 'missing cutSha before rehearsal-hard');
          const reh = await deps.runHardRehearsal(deps.version, state.cutSha);
          if (!reh.ok) throw new ReleaseStageError('hard-step-failure', `rehearsal-hard failed (${reh.ref})`);
          state.rehearsalOk = true;
          state.rehearsalAt = reh.at ?? nowIso();
          state.stages['rehearsal-hard'] = { stage: 'rehearsal-hard', status: 'done', at: nowIso(), ref: reh.ref };
          stagesExecuted.push('rehearsal-hard');
          appendLedger('stage-done', 'rehearsal-hard', { ref: reh.ref, ok: true });
          persist('rehearsal-hard');
        } else if (stage === 'preauth-go') {
          if (deps.approvalMode !== 'signed') {
            throw new ReleaseStageError('hard-step-failure', `unmanned release requires --approval signed (got ${deps.approvalMode})`);
          }
          if (!state.cutSha) throw new ReleaseStageError('read-failure', 'missing cutSha before preauth-go');
          let notesBytes: Buffer;
          try {
            notesBytes = readNotesFn(deps.notesFile);
          } catch (error) {
            throw new ReleaseStageError('read-failure', `notes read failed: ${error instanceof Error ? error.message : String(error)}`);
          }
          const notesSha256 = createHash('sha256').update(notesBytes).digest('hex');
          state.notesSha256 = notesSha256;
          const binding = { version: deps.version, cutSha: state.cutSha, notesSha256 };
          const gate = await preAuthGate(
            deps.preAuthIo,
            {
              binding,
              preparedCommit: state.cutSha,
              branchHead: state.cutSha,
              notesFile: deps.notesFile,
              dryRunPass: { cutSha: state.cutSha, notesSha256, at: state.rehearsalAt ?? nowIso() },
            },
            { record: true, by: 'release-manager:run' },
          );
          if (!gate.ok) {
            throw new ReleaseStageError('hard-step-failure', `preauth rejected: ${gate.reasons.join('; ')}`);
          }
          state.preAuthUseId = gate.use.preAuthId;
          state.humanApprovals = 1;
          state.extraHumanInterventions = 0;
          state.stages['preauth-go'] = { stage: 'preauth-go', status: 'done', at: nowIso(), ref: gate.use.preAuthId };
          stagesExecuted.push('preauth-go');
          appendLedger('stage-done', 'preauth-go', { preAuthId: gate.use.preAuthId, mode: gate.use.mode, humanApprovals: 1 });
          persist('preauth-go');
        } else if (stage === 'publish') {
          if (!state.cutSha || !state.preAuthUseId) {
            throw new ReleaseStageError('read-failure', 'missing cutSha or preAuthUseId before publish');
          }
          const pub = await deps.runPublish(deps.version, state.cutSha, state.preAuthUseId);
          state.publishedAt = nowIso();
          state.stages.publish = { stage: 'publish', status: 'done', at: state.publishedAt, ref: pub.ref };
          stagesExecuted.push('publish');
          appendLedger('stage-done', 'publish', { ref: pub.ref, preAuthId: state.preAuthUseId });
          persist('publish');
        } else if (stage === 'board-flip') {
          const flip = await deps.runBoardFlip(deps.version, deps.nextVersion);
          if (flip.kind === 'refused') {
            throw new ReleaseStageError('write-failure', `board-flip refused: ${flip.reason ?? 'unknown'}`);
          }
          state.boardFlipped = { from: flip.previous, to: flip.current };
          state.stages['board-flip'] = {
            stage: 'board-flip',
            status: 'done',
            at: nowIso(),
            ref: `${flip.previous ?? '-'}->${flip.current}`,
          };
          stagesExecuted.push('board-flip');
          appendLedger('stage-done', 'board-flip', { outcome: flip.kind, from: flip.previous, to: flip.current });
          persist('board-flip');
        } else if (stage === 'update-all') {
          const upd = await deps.runUpdateAll(deps.version);
          if (upd.installedVersion !== deps.version) {
            throw new ReleaseStageError('hard-step-failure', `update-all mismatch: installed ${upd.installedVersion} !== ${deps.version}`);
          }
          state.installedVersion = upd.installedVersion;
          state.stages['update-all'] = { stage: 'update-all', status: 'done', at: nowIso(), ref: upd.ref };
          stagesExecuted.push('update-all');
          appendLedger('stage-done', 'update-all', { installedVersion: upd.installedVersion, ref: upd.ref });
          persist('update-all');
        }
        if (deps.onAfterStage) await deps.onAfterStage(stage, state);
      } catch (error) {
        const { cause, reason } = classifyError(error, 'hard-step-failure');
        return enterSurgery(stage, cause, reason);
      }
    }

    state.done = true;
    try {
      persist('update-all');
    } catch (error) {
      const { cause, reason } = classifyError(error, 'write-failure');
      return enterSurgery('update-all', cause, reason);
    }
    appendLedger('finished', undefined, {
      ok: true,
      humanApprovals: state.humanApprovals,
      extraHumanInterventions: state.extraHumanInterventions,
      boardFlipped: state.boardFlipped,
      installedVersion: state.installedVersion,
      resumedFromRestart: state.resumedFromRestart,
    });
    return buildResult(true);
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}
