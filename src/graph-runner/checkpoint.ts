// ── checkpoint — 저장 손실 0 그래프 런 체크포인트 저장소 ──
//
// 원칙:
//   1. 매 체크포인트는 불변 시퀀스 파일(<seq>-<checkpointId>.json)에
//      임시 파일 쓰기 → fsync → 원자적 rename 으로 커밋한다.
//   2. payload SHA-256 다이제스트를 함께 저장해 반쪽 쓰기·손상을 결정론적으로 검출한다.
//   3. 최신 포인터(latest.json)나 마지막 파일이 손상되어도 이전 정상 체크포인트로
//      손실 없이 자동 복구한다(recoverLatestValidCheckpoint).

import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { ExternalEventDisposition, ExternalEventProjection } from './external-events.js';

export type CheckpointTriggerReason =
  | 'node-boundary'
  | 'external-event'
  | 'manual';

export interface GraphRunCheckpointInput {
  readonly checkpointId?: string;
  readonly runId: string;
  readonly graphId: string;
  readonly currentNodeId: string;
  readonly runStatus: 'running' | 'paused' | 'aborted' | 'completed';
  readonly completedNodes: readonly string[];
  readonly stateVars: Readonly<Record<string, unknown>>;
  readonly triggerReason: CheckpointTriggerReason;
  readonly externalEventId?: string;
  readonly externalDisposition?: ExternalEventDisposition;
  readonly savedAt?: string;
}

export interface GraphRunCheckpoint {
  readonly checkpointId: string;
  readonly sequence: number;
  readonly runId: string;
  readonly graphId: string;
  readonly currentNodeId: string;
  readonly runStatus: 'running' | 'paused' | 'aborted' | 'completed';
  readonly completedNodes: readonly string[];
  readonly stateVars: Readonly<Record<string, unknown>>;
  readonly triggerReason: CheckpointTriggerReason;
  readonly externalEventId?: string;
  readonly externalDisposition?: ExternalEventDisposition;
  readonly savedAt: string;
  readonly sha256: string;
}

export interface CheckpointRecoveryResult {
  readonly checkpoint: GraphRunCheckpoint | null;
  readonly skippedCorruptFiles: readonly string[];
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .filter((k) => record[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`)
    .join(',')}}`;
}

/** 체크포인트 본문(sha256 제외)의 SHA-256 무결성 해시를 계산한다. */
export function computeCheckpointDigest(
  payload: Omit<GraphRunCheckpoint, 'sha256'>,
): string {
  return createHash('sha256').update(stableJson(payload), 'utf8').digest('hex');
}

/** 체크포인트 JSON 레코드의 형식과 SHA-256 무결성을 검증한다. */
export function verifyCheckpointIntegrity(candidate: unknown): candidate is GraphRunCheckpoint {
  if (!candidate || typeof candidate !== 'object') return false;
  const rec = candidate as Partial<GraphRunCheckpoint>;
  if (
    typeof rec.checkpointId !== 'string' ||
    typeof rec.sequence !== 'number' ||
    !Number.isInteger(rec.sequence) ||
    typeof rec.runId !== 'string' ||
    typeof rec.graphId !== 'string' ||
    typeof rec.currentNodeId !== 'string' ||
    typeof rec.runStatus !== 'string' ||
    !Array.isArray(rec.completedNodes) ||
    !rec.stateVars ||
    typeof rec.stateVars !== 'object' ||
    typeof rec.triggerReason !== 'string' ||
    typeof rec.savedAt !== 'string' ||
    typeof rec.sha256 !== 'string'
  ) {
    return false;
  }
  const { sha256, ...rest } = rec as GraphRunCheckpoint;
  return computeCheckpointDigest(rest) === sha256;
}

function atomicWriteFileDurable(filePath: string, content: string): void {
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  const fd = openSync(tmpPath, 'w', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } catch (err) {
    try { closeSync(fd); } catch { /* noop */ }
    try { unlinkSync(tmpPath); } catch { /* noop */ }
    throw err;
  }
  closeSync(fd);
  renameSync(tmpPath, filePath);
}

function safeRunDirSegment(runId: string): string {
  const cleaned = runId.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`invalid checkpoint runId: ${runId}`);
  }
  return cleaned;
}

/** 원자적 쓰기·SHA-256 검증·손상 우회 복구를 제공하는 영속 체크포인트 저장소. */
export class GraphCheckpointStore {
  readonly #rootDir: string;
  readonly #now: () => Date;

  constructor(rootDir: string, options: { readonly now?: () => Date } = {}) {
    this.#rootDir = rootDir;
    this.#now = options.now ?? (() => new Date());
    mkdirSync(this.#rootDir, { recursive: true, mode: 0o700 });
  }

  runDirectory(runId: string): string {
    return join(this.#rootDir, safeRunDirSegment(runId));
  }

  #listCheckpointFiles(runDir: string): string[] {
    if (!existsSync(runDir)) return [];
    return readdirSync(runDir)
      .filter((name) => /^\d{6}-.+\.json$/.test(name))
      .sort();
  }

  #nextSequence(runDir: string): number {
    const files = this.#listCheckpointFiles(runDir);
    if (files.length === 0) return 1;
    const last = files[files.length - 1];
    const parsed = Number.parseInt(last.slice(0, 6), 10);
    return Number.isFinite(parsed) ? parsed + 1 : files.length + 1;
  }

  /** 새 체크포인트를 불변 파일로 원자적 기록하고 latest.json 포인터를 갱신한다. */
  save(input: GraphRunCheckpointInput): GraphRunCheckpoint {
    const runDir = this.runDirectory(input.runId);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });

    const sequence = this.#nextSequence(runDir);
    const checkpointId = input.checkpointId?.trim() || `ckpt-${randomUUID().slice(0, 12)}`;
    const body: Omit<GraphRunCheckpoint, 'sha256'> = {
      checkpointId,
      sequence,
      runId: input.runId,
      graphId: input.graphId,
      currentNodeId: input.currentNodeId,
      runStatus: input.runStatus,
      completedNodes: [...input.completedNodes],
      stateVars: { ...input.stateVars },
      triggerReason: input.triggerReason,
      ...(input.externalEventId ? { externalEventId: input.externalEventId } : {}),
      ...(input.externalDisposition ? { externalDisposition: input.externalDisposition } : {}),
      savedAt: input.savedAt ?? this.#now().toISOString(),
    };
    const record: GraphRunCheckpoint = {
      ...body,
      sha256: computeCheckpointDigest(body),
    };

    const fileName = `${String(sequence).padStart(6, '0')}-${checkpointId}.json`;
    const serialized = `${JSON.stringify(record, null, 2)}\n`;
    atomicWriteFileDurable(join(runDir, fileName), serialized);
    atomicWriteFileDurable(join(runDir, 'latest.json'), serialized);
    return record;
  }

  /** 특정 런의 모든 유효 체크포인트를 시퀀스 오름차순으로 읽는다. */
  listValid(runId: string): readonly GraphRunCheckpoint[] {
    const runDir = this.runDirectory(runId);
    const valid: GraphRunCheckpoint[] = [];
    for (const file of this.#listCheckpointFiles(runDir)) {
      try {
        const parsed = JSON.parse(readFileSync(join(runDir, file), 'utf8')) as unknown;
        if (verifyCheckpointIntegrity(parsed)) valid.push(parsed);
      } catch {
        // corrupt file skipped cleanly
      }
    }
    return valid;
  }

  /**
   * 최신 정상 체크포인트를 복구한다.
   * latest.json 이나 최신 시퀀스 파일이 손상·변조돼도 직전 정상 체크포인트로 자동 폴백한다.
   */
  recoverLatestValid(runId: string): CheckpointRecoveryResult {
    const runDir = this.runDirectory(runId);
    const skippedCorruptFiles: string[] = [];

    const latestPath = join(runDir, 'latest.json');
    if (existsSync(latestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(latestPath, 'utf8')) as unknown;
        if (verifyCheckpointIntegrity(parsed)) {
          return { checkpoint: parsed, skippedCorruptFiles };
        }
        skippedCorruptFiles.push('latest.json');
      } catch {
        skippedCorruptFiles.push('latest.json');
      }
    }

    const files = this.#listCheckpointFiles(runDir).reverse();
    for (const file of files) {
      try {
        const parsed = JSON.parse(readFileSync(join(runDir, file), 'utf8')) as unknown;
        if (verifyCheckpointIntegrity(parsed)) {
          return { checkpoint: parsed, skippedCorruptFiles };
        }
        skippedCorruptFiles.push(file);
      } catch {
        skippedCorruptFiles.push(file);
      }
    }

    return { checkpoint: null, skippedCorruptFiles };
  }
}

/** 외부 사건 투영이 체크포인트를 요구할 때 즉시 영속 체크포인트를 기록하는 결합 헬퍼. */
export function checkpointOnExternalEvent(
  store: GraphCheckpointStore,
  projection: ExternalEventProjection,
  snapshot: {
    readonly currentNodeId: string;
    readonly completedNodes: readonly string[];
    readonly stateVars: Readonly<Record<string, unknown>>;
  },
): GraphRunCheckpoint | null {
  if (!projection.requiresCheckpoint) return null;
  const nextStatus = projection.disposition === 'checkpoint-and-abort' ? 'aborted' : 'paused';
  return store.save({
    runId: projection.event.runId,
    graphId: projection.event.graphId,
    currentNodeId: snapshot.currentNodeId,
    runStatus: nextStatus,
    completedNodes: snapshot.completedNodes,
    stateVars: snapshot.stateVars,
    triggerReason: 'external-event',
    externalEventId: projection.event.eventId,
    externalDisposition: projection.disposition,
  });
}
