// ── await-child — 자식 그래프 런 완료 대기 및 부모 런 자동 재개 훅 ──
//
// make-code@2 등 부모 그래프가 자식 런을 발사한 뒤 `launched` 상태에서 멈추지 않고,
// 자식 런이 종단 상태(done/failed/cancelled)에 도달하면 완료 훅을 통해
// 동일 부모 런(parentRunId)을 재개한다.

import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export type ChildRunTerminalStatus = 'done' | 'failed' | 'cancelled';

export interface ChildRunTerminalSnapshot {
  readonly graphId: string;
  readonly runId: string;
  readonly status: ChildRunTerminalStatus;
  readonly reason?: string;
  readonly output?: unknown;
  readonly completedAt?: string;
}

export type ParentChildWaitStatus = 'waiting' | 'resumed' | 'resume-failed';

export interface ParentChildWaitRecord {
  readonly waitId: string;
  readonly parentGraphId: string;
  readonly parentRunId: string;
  readonly parentNodeId: string;
  readonly childGraphId: string;
  readonly childRunId: string;
  readonly status: ParentChildWaitStatus;
  readonly createdAt: string;
  readonly resolvedAt?: string;
  readonly childTerminal?: ChildRunTerminalSnapshot;
  readonly resumeError?: string;
}

export interface RegisterChildWaitInput {
  readonly waitId?: string;
  readonly parentGraphId: string;
  readonly parentRunId: string;
  readonly parentNodeId: string;
  readonly childGraphId: string;
  readonly childRunId: string;
  readonly createdAt?: string;
}

export type ParentResumeCallback = (
  record: ParentChildWaitRecord,
  child: ChildRunTerminalSnapshot,
) => void | Promise<void>;

export interface ChildCompletionNotifyResult {
  readonly childRunId: string;
  readonly matchedWaits: number;
  readonly resumedWaitIds: readonly string[];
  readonly failedWaitIds: readonly string[];
}

function safeSegment(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`invalid child wait identifier: ${value}`);
  }
  return cleaned;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, filePath);
}

/**
 * 자식 런 완료를 감시·영속화하고 동일 부모 런을 재개하는 코디네이터.
 * 디스크(`.child-waits/`)와 메모리를 함께 유지해 프로세스 재기동 뒤에도
 * 자식 완료 시 부모 런 재개 연결이 유실되지 않는다.
 */
export class GraphChildRunAwaiter {
  readonly #waitDir: string;
  readonly #now: () => Date;
  readonly #inMemoryResolvers = new Map<string, Array<(record: ParentChildWaitRecord) => void>>();

  constructor(rootDir: string, options: { readonly now?: () => Date } = {}) {
    this.#waitDir = join(rootDir, 'graph-runs', '.child-waits');
    this.#now = options.now ?? (() => new Date());
    mkdirSync(this.#waitDir, { recursive: true, mode: 0o700 });
  }

  #filePathFor(childRunId: string, waitId: string): string {
    return join(this.#waitDir, `${safeSegment(childRunId)}--${safeSegment(waitId)}.json`);
  }

  /** 부모 런이 특정 자식 런의 완료를 기다리고 있음을 영속 원장에 등록한다. */
  registerWait(input: RegisterChildWaitInput): ParentChildWaitRecord {
    const waitId = input.waitId?.trim() || `wait-${randomUUID().slice(0, 12)}`;
    const record: ParentChildWaitRecord = {
      waitId,
      parentGraphId: input.parentGraphId,
      parentRunId: input.parentRunId,
      parentNodeId: input.parentNodeId,
      childGraphId: input.childGraphId,
      childRunId: input.childRunId,
      status: 'waiting',
      createdAt: input.createdAt ?? this.#now().toISOString(),
    };
    atomicWriteJson(this.#filePathFor(record.childRunId, record.waitId), record);
    return record;
  }

  /** 특정 자식 런에 연결된 모든 대기 레코드를 읽는다. */
  listWaitsForChild(childRunId: string): readonly ParentChildWaitRecord[] {
    if (!existsSync(this.#waitDir)) return [];
    const prefix = `${safeSegment(childRunId)}--`;
    const records: ParentChildWaitRecord[] = [];
    for (const file of readdirSync(this.#waitDir).sort()) {
      if (!file.startsWith(prefix) || !file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(this.#waitDir, file), 'utf8')) as ParentChildWaitRecord;
        if (parsed && parsed.childRunId === childRunId) records.push(parsed);
      } catch {
        /* 손상 파일은 건너뛴다 */
      }
    }
    return records;
  }

  /** 특정 부모 런이 기다리고 있는 미완료 자식 레코드를 조회한다. */
  listPendingWaitsForParent(parentRunId: string): readonly ParentChildWaitRecord[] {
    if (!existsSync(this.#waitDir)) return [];
    const pending: ParentChildWaitRecord[] = [];
    for (const file of readdirSync(this.#waitDir).sort()) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(this.#waitDir, file), 'utf8')) as ParentChildWaitRecord;
        if (parsed && parsed.parentRunId === parentRunId && parsed.status === 'waiting') {
          pending.push(parsed);
        }
      } catch {
        /* skip */
      }
    }
    return pending;
  }

  /**
   * 자식 런이 종단 상태에 도달했을 때 호출되는 완료 훅.
   * 대기 중인 부모 레코드마다 `resumeParent` 를 1회만 호출하고 결과를 영속 기록한다(멱등).
   */
  async notifyChildTerminal(
    child: ChildRunTerminalSnapshot,
    resumeParent?: ParentResumeCallback,
  ): Promise<ChildCompletionNotifyResult> {
    const waits = this.listWaitsForChild(child.runId);
    const waiting = waits.filter((w) => w.status === 'waiting');
    const resumedWaitIds: string[] = [];
    const failedWaitIds: string[] = [];

    const normalizedChild: ChildRunTerminalSnapshot = {
      ...child,
      completedAt: child.completedAt ?? this.#now().toISOString(),
    };

    for (const record of waiting) {
      let updated: ParentChildWaitRecord;
      try {
        if (resumeParent) {
          await resumeParent(record, normalizedChild);
        }
        updated = {
          ...record,
          status: 'resumed',
          resolvedAt: this.#now().toISOString(),
          childTerminal: normalizedChild,
        };
        resumedWaitIds.push(record.waitId);
      } catch (err) {
        updated = {
          ...record,
          status: 'resume-failed',
          resolvedAt: this.#now().toISOString(),
          childTerminal: normalizedChild,
          resumeError: err instanceof Error ? err.message : String(err),
        };
        failedWaitIds.push(record.waitId);
      }

      atomicWriteJson(this.#filePathFor(updated.childRunId, updated.waitId), updated);
      const waiters = this.#inMemoryResolvers.get(updated.waitId);
      if (waiters) {
        this.#inMemoryResolvers.delete(updated.waitId);
        for (const resolve of waiters) resolve(updated);
      }
    }

    return {
      childRunId: child.runId,
      matchedWaits: waiting.length,
      resumedWaitIds,
      failedWaitIds,
    };
  }

  /** 인프로세스 호출자가 특정 대기 레코드의 완료를 Promise 로 기다린다. */
  waitForCompletion(
    childRunId: string,
    waitId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ParentChildWaitRecord> {
    const existing = this.listWaitsForChild(childRunId).find((r) => r.waitId === waitId);
    if (!existing) {
      return Promise.reject(new Error(`child wait record not found: ${childRunId}/${waitId}`));
    }
    if (existing.status !== 'waiting') {
      return Promise.resolve(existing);
    }

    return new Promise<ParentChildWaitRecord>((resolve, reject) => {
      const onAbort = (): void => {
        const list = this.#inMemoryResolvers.get(waitId);
        if (list) {
          const next = list.filter((fn) => fn !== onDone);
          if (next.length > 0) this.#inMemoryResolvers.set(waitId, next);
          else this.#inMemoryResolvers.delete(waitId);
        }
        reject(new Error(`child wait aborted: ${childRunId}/${waitId}`));
      };

      const onDone = (resolved: ParentChildWaitRecord): void => {
        options.signal?.removeEventListener('abort', onAbort);
        resolve(resolved);
      };

      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const list = this.#inMemoryResolvers.get(waitId) ?? [];
      list.push(onDone);
      this.#inMemoryResolvers.set(waitId, list);
    });
  }
}

export type ChildTerminalListener = (child: ChildRunTerminalSnapshot) => void | Promise<void>;

const childTerminalListeners = new Set<ChildTerminalListener>();

/** 러너 종단 훅에 자식 완료 리스너를 등록한다. 반환 함수로 해제한다. */
export function registerChildRunTerminalHook(listener: ChildTerminalListener): () => void {
  childTerminalListeners.add(listener);
  return () => {
    childTerminalListeners.delete(listener);
  };
}

/** 그래프 런이 종단 상태에 도달할 때 등록된 완료 훅을 fail-soft 로 통지한다. */
export async function emitChildRunTerminalHook(
  snapshot: ChildRunTerminalSnapshot,
): Promise<void> {
  for (const listener of [...childTerminalListeners]) {
    try {
      await listener(snapshot);
    } catch {
      /* 개별 리스너 오류가 다른 리스너나 러너 반환을 깨지 않는다. */
    }
  }
}
