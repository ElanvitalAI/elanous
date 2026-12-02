// MISSION-CORRECTION-HEADLESS (0.4.12 · P1):
// Parent->child correction caller outside classic dashboard + durable headless apply.
// - Writes owner-only (0600) durable correction ledger rows (<root>/agent-missions/<id>.corrections.jsonl)
// - Applies corrections to running headless missions (store reply + worker event + optional agent stop)
// - Allows runMissionOutWorker to consume pending headless corrections and re-invoke with the directive
// - Provides dispatchParentMissionCorrection() for non-dashboard callers (CLI, Next TUI, orchestrators)

import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { appendMissionWorkerEvent } from './mission-worker-events.js';
import { terminateTree } from '../shell-primitive/terminate-tree.js';
import type { MissionOutRecord, MissionReplyMessageFields } from './mission-out.js';

export interface HeadlessMissionCorrectionRecord {
  readonly type: 'mission.correction';
  readonly lineId: string;
  readonly missionId: string;
  readonly text: string;
  readonly scope: string;
  readonly stop: boolean;
  readonly priority: string;
  readonly replyTo?: number;
  readonly actor: 'agent' | 'human';
  readonly createdAt: string;
}

interface HeadlessMissionCorrectionAck {
  readonly type: 'mission.correction.consumed';
  readonly lineId: string;
  readonly missionId: string;
  readonly consumedAt: string;
}

type HeadlessCorrectionLedgerEntry =
  | HeadlessMissionCorrectionRecord
  | HeadlessMissionCorrectionAck;

export interface HeadlessCorrectionStoreLike {
  read(missionId: string): MissionOutRecord | null;
  reply(missionId: string, text: string, done: boolean, fields?: MissionReplyMessageFields): Promise<unknown>;
}

export interface HeadlessCorrectionApplyInput {
  readonly stateRoot: string;
  readonly missionId: string;
  readonly text: string;
  readonly scope: string;
  readonly stop: boolean;
  readonly priority: string;
  readonly replyTo?: number;
  readonly actor?: 'agent' | 'human';
}

export interface HeadlessCorrectionApplyDeps {
  readonly now?: () => Date;
  readonly terminateAgent?: (pid: number) => Promise<void>;
  readonly appendWorkerEvent?: typeof appendMissionWorkerEvent;
}

export type HeadlessCorrectionApplyResult =
  | {
      ok: true;
      recorded: true;
      delivered: true;
      delivery: 'headless-apply';
      lineId: string;
      stopped: boolean;
      state: string;
    }
  | {
      ok: false;
      recorded: boolean;
      delivered: false;
      reason: string;
      lineId?: string;
    };

const POLICY_PATH = fileURLToPath(
  new URL('../../graphs/policies/mission-headless-correction.yaml', import.meta.url),
);

/** Read bounded headless correction re-run budget from graphs/policies/mission-headless-correction.yaml. */
export function headlessCorrectionRerunBudget(policyPath: string = POLICY_PATH): number {
  try {
    const parsed = parseYaml(readFileSync(policyPath, 'utf8')) as {
      headless_correction?: { max_reruns?: unknown };
    } | null;
    const raw = parsed?.headless_correction?.max_reruns;
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw;
  } catch {
    // Unreadable policy file falls back to safe single rerun.
  }
  return 1;
}

const MISSION_ID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function headlessCorrectionLedgerPath(stateRoot: string, missionId: string): string {
  if (!MISSION_ID_RE.test(missionId)) {
    throw new Error('missionId 형식이 올바르지 않습니다');
  }
  return join(stateRoot, 'agent-missions', `${missionId}.corrections.jsonl`);
}

function appendCorrectionLedgerEntry(
  stateRoot: string,
  missionId: string,
  entry: HeadlessCorrectionLedgerEntry,
): void {
  const filePath = headlessCorrectionLedgerPath(stateRoot, missionId);
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Best effort on platforms that ignore chmod.
  }
}

export function readHeadlessCorrectionEntries(
  stateRoot: string,
  missionId: string,
): {
  records: HeadlessMissionCorrectionRecord[];
  consumedLineIds: Set<string>;
} {
  let raw: string;
  try {
    raw = readFileSync(headlessCorrectionLedgerPath(stateRoot, missionId), 'utf8');
  } catch {
    return { records: [], consumedLineIds: new Set() };
  }
  const records: HeadlessMissionCorrectionRecord[] = [];
  const consumedLineIds = new Set<string>();
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<HeadlessCorrectionLedgerEntry>;
      if (parsed.type === 'mission.correction' && parsed.missionId === missionId && typeof parsed.lineId === 'string') {
        records.push(parsed as HeadlessMissionCorrectionRecord);
      } else if (
        parsed.type === 'mission.correction.consumed'
        && parsed.missionId === missionId
        && typeof parsed.lineId === 'string'
      ) {
        consumedLineIds.add(parsed.lineId);
      }
    } catch {
      // Ignore partial or corrupted trailing lines.
    }
  }
  return { records, consumedLineIds };
}

export function readPendingHeadlessCorrections(
  stateRoot: string,
  missionId: string,
): HeadlessMissionCorrectionRecord[] {
  const { records, consumedLineIds } = readHeadlessCorrectionEntries(stateRoot, missionId);
  return records.filter((record) => !consumedLineIds.has(record.lineId));
}

export function markHeadlessCorrectionsConsumed(
  stateRoot: string,
  missionId: string,
  lineIds: readonly string[],
  now: () => Date = () => new Date(),
): void {
  const consumedAt = now().toISOString();
  for (const lineId of lineIds) {
    appendCorrectionLedgerEntry(stateRoot, missionId, {
      type: 'mission.correction.consumed',
      lineId,
      missionId,
      consumedAt,
    });
  }
}

export function renderHeadlessCorrectionPrompt(
  basePrompt: string,
  corrections: readonly HeadlessMissionCorrectionRecord[],
): string {
  if (corrections.length === 0) return basePrompt;
  const lines = [
    '',
    '[Elanous parent correction — apply immediately before continuing]',
    ...corrections.map((entry, index) => {
      const meta = [
        `scope=${entry.scope}`,
        `priority=${entry.priority}`,
        `stop=${String(entry.stop)}`,
        ...(entry.replyTo !== undefined ? [`replyTo=${entry.replyTo}`] : []),
      ].join(', ');
      return `${index + 1}. (${meta}) ${entry.text}`;
    }),
  ];
  return `${basePrompt}\n${lines.join('\n')}`;
}

/**
 * Durably record and apply a parent->child correction to a headless external mission:
 *  1. Validates mission running status + non-empty text/scope/priority + boolean stop
 *  2. Appends durable mission.reply row (kind='correct', state='correct 적용됨(headless...)')
 *  3. Appends durable headless correction ledger entry (<id>.corrections.jsonl, 0600)
 *  4. Emits a worker progress event for status/observers
 *  5. When stop=true and an active agentPid exists, terminates the stale agent tree so
 *     runMissionOutWorker immediately re-invokes with the correction directive.
 */
export async function applyHeadlessMissionCorrection(
  input: HeadlessCorrectionApplyInput,
  store: HeadlessCorrectionStoreLike,
  deps: HeadlessCorrectionApplyDeps = {},
): Promise<HeadlessCorrectionApplyResult> {
  const text = input.text.trim();
  const scope = input.scope.trim();
  const priority = input.priority.trim();
  if (!text) return { ok: false, recorded: false, delivered: false, reason: 'correction text is required' };
  if (!scope || !priority || typeof input.stop !== 'boolean') {
    return { ok: false, recorded: false, delivered: false, reason: 'reply kind=correct 에는 scope, stop, priority 가 필요합니다' };
  }
  if (input.replyTo !== undefined && (!Number.isInteger(input.replyTo) || input.replyTo < 1)) {
    return { ok: false, recorded: false, delivered: false, reason: 'replyTo 는 양의 정수여야 합니다' };
  }
  const record = store.read(input.missionId);
  if (!record) return { ok: false, recorded: false, delivered: false, reason: 'mission not found' };
  if (record.status !== 'running') {
    return { ok: false, recorded: false, delivered: false, reason: `mission is ${record.status}` };
  }

  const now = deps.now ?? (() => new Date());
  const lineId = randomUUID();
  const actor = input.actor ?? 'agent';
  let stopped = false;

  // Persist the durable correction ledger entry before stopping the agent so the
  // worker sees it immediately upon child exit without racing.
  try {
    appendCorrectionLedgerEntry(input.stateRoot, input.missionId, {
      type: 'mission.correction',
      lineId,
      missionId: input.missionId,
      text,
      scope,
      stop: input.stop,
      priority,
      ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
      actor,
      createdAt: now().toISOString(),
    });
  } catch (error) {
    return {
      ok: false,
      recorded: false,
      delivered: false,
      reason: error instanceof Error ? error.message : String(error),
      lineId,
    };
  }

  if (input.stop && typeof record.agentPid === 'number' && record.agentPid > 0) {
    const terminate = deps.terminateAgent
      ?? (async (pid: number) => {
        await terminateTree({ pid }, { group: true, pidFallback: true });
      });
    try {
      await terminate(record.agentPid);
      stopped = true;
    } catch {
      // Child may already have exited; the durable ledger still applies on next turn/waiter.
      stopped = false;
    }
  }

  const state = stopped ? 'correct 적용됨(headless:stop)' : 'correct 적용됨(headless)';
  const fields: MissionReplyMessageFields = {
    lineId,
    kind: 'correct',
    source: 'parent-hand-reply',
    state,
    scope,
    stop: input.stop,
    priority,
    ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
  };

  try {
    await store.reply(input.missionId, text, false, fields);
  } catch (error) {
    return {
      ok: false,
      recorded: false,
      delivered: false,
      reason: error instanceof Error ? error.message : String(error),
      lineId,
    };
  }

  const emitWorkerEvent = deps.appendWorkerEvent ?? appendMissionWorkerEvent;
  try {
    emitWorkerEvent(input.stateRoot, input.missionId, {
      kind: 'state',
      state: 'working',
      message: `parent correction applied (${priority}, scope=${scope}, stop=${String(input.stop)})`,
    });
  } catch {
    // Observation must not undo a durably applied correction.
  }

  return {
    ok: true,
    recorded: true,
    delivered: true,
    delivery: 'headless-apply',
    lineId,
    stopped,
    state,
  };
}
