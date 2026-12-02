import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type RegisteredLoopStage = 'proposed' | 'shadow' | 'live' | 'retiring' | 'retired';

export type SupervisorLivenessStatus = 'alive' | 'stale' | 'dead' | 'retired' | 'unmeasured';

export type SupervisorLivenessReason =
  | 'within_expected_interval'
  | 'heartbeat_or_tick_delayed'
  | 'heartbeat_and_tick_expired'
  | 'process_exited'
  | 'no_tick_or_heartbeat'
  | 'loop_retired';

export interface SupervisorLivenessBoardPolicy {
  schema: number;
  defaultExpectedIntervalMs: number;
  staleMultiplier: number;
  deadMultiplier: number;
  minDeadThresholdMs: number;
  failClosedOnMissingTimestamps: boolean;
  msPerSecond: number;
}

export interface RegisteredSupervisorLoopInput {
  loopId: string;
  stage: RegisteredLoopStage;
  expectedIntervalMs?: number | null;
  lastTickAtMs?: number | null;
  lastHeartbeatAtMs?: number | null;
  lastExitCode?: number | null;
  pidAlive?: boolean | null;
}

export interface SupervisorLivenessRow {
  loopId: string;
  stage: RegisteredLoopStage;
  expectedIntervalMs: number;
  lastTickAtMs: number | null;
  lastHeartbeatAtMs: number | null;
  lastTickAgeMs: number | null;
  lastHeartbeatAgeMs: number | null;
  latestSignalAgeMs: number | null;
  lastExitCode: number | null;
  pidAlive: boolean | null;
  status: SupervisorLivenessStatus;
  reason: SupervisorLivenessReason;
}

export interface SupervisorLivenessBoardSummary {
  totalLoops: number;
  aliveCount: number;
  staleCount: number;
  deadCount: number;
  retiredCount: number;
  unmeasuredCount: number;
  deadLoopIds: string[];
  staleLoopIds: string[];
}

export interface SupervisorLivenessBoard {
  observedAtMs: number;
  readOnly: true;
  rows: SupervisorLivenessRow[];
  summary: SupervisorLivenessBoardSummary;
  canonicalDigest: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/supervisor-liveness-board.yaml',
);

export function loadSupervisorLivenessBoardPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): SupervisorLivenessBoardPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<SupervisorLivenessBoardPolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid supervisor-liveness-board policy at ${policyPath}`);
  }
  const numKeys: (keyof SupervisorLivenessBoardPolicy)[] = [
    'schema',
    'defaultExpectedIntervalMs',
    'staleMultiplier',
    'deadMultiplier',
    'minDeadThresholdMs',
    'msPerSecond',
  ];
  for (const key of numKeys) {
    if (typeof parsed[key] !== 'number' || !Number.isFinite(parsed[key] as number)) {
      throw new Error(`Missing or invalid numeric policy field "${key}" in ${policyPath}`);
    }
  }
  if (typeof parsed.failClosedOnMissingTimestamps !== 'boolean') {
    throw new Error(`Missing boolean policy field "failClosedOnMissingTimestamps" in ${policyPath}`);
  }
  return parsed as SupervisorLivenessBoardPolicy;
}

function finiteTs(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function finitePos(value: number | null | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function classifyLoop(
  input: RegisteredSupervisorLoopInput,
  nowMs: number,
  policy: SupervisorLivenessBoardPolicy,
): SupervisorLivenessRow {
  const expectedIntervalMs = finitePos(input.expectedIntervalMs, policy.defaultExpectedIntervalMs);
  const lastTickAtMs = finiteTs(input.lastTickAtMs);
  const lastHeartbeatAtMs = finiteTs(input.lastHeartbeatAtMs);
  const lastTickAgeMs = lastTickAtMs === null ? null : Math.max(0, nowMs - lastTickAtMs);
  const lastHeartbeatAgeMs =
    lastHeartbeatAtMs === null ? null : Math.max(0, nowMs - lastHeartbeatAtMs);

  let latestSignalAgeMs: number | null = null;
  if (lastTickAgeMs !== null && lastHeartbeatAgeMs !== null) {
    latestSignalAgeMs = Math.min(lastTickAgeMs, lastHeartbeatAgeMs);
  } else if (lastTickAgeMs !== null) {
    latestSignalAgeMs = lastTickAgeMs;
  } else if (lastHeartbeatAgeMs !== null) {
    latestSignalAgeMs = lastHeartbeatAgeMs;
  }

  const lastExitCode =
    typeof input.lastExitCode === 'number' && Number.isFinite(input.lastExitCode)
      ? input.lastExitCode
      : null;
  const pidAlive = typeof input.pidAlive === 'boolean' ? input.pidAlive : null;

  const staleThresholdMs = expectedIntervalMs * policy.staleMultiplier;
  const deadThresholdMs = Math.max(
    policy.minDeadThresholdMs,
    expectedIntervalMs * policy.deadMultiplier,
  );

  let status: SupervisorLivenessStatus;
  let reason: SupervisorLivenessReason;

  if (input.stage === 'retired') {
    status = 'retired';
    reason = 'loop_retired';
  } else if (pidAlive === false) {
    status = 'dead';
    reason = 'process_exited';
  } else if (latestSignalAgeMs === null) {
    status = policy.failClosedOnMissingTimestamps ? 'unmeasured' : 'stale';
    reason = 'no_tick_or_heartbeat';
  } else if (latestSignalAgeMs >= deadThresholdMs) {
    status = 'dead';
    reason = 'heartbeat_and_tick_expired';
  } else if (latestSignalAgeMs >= staleThresholdMs) {
    status = 'stale';
    reason = 'heartbeat_or_tick_delayed';
  } else {
    status = 'alive';
    reason = 'within_expected_interval';
  }

  return {
    loopId: input.loopId.trim(),
    stage: input.stage,
    expectedIntervalMs,
    lastTickAtMs,
    lastHeartbeatAtMs,
    lastTickAgeMs,
    lastHeartbeatAgeMs,
    latestSignalAgeMs,
    lastExitCode,
    pidAlive,
    status,
    reason,
  };
}

/** Pure read-only liveness board over registered supervisor loops (never mutates state or restarts loops). */
export function buildSupervisorLivenessBoard(
  loops: readonly RegisteredSupervisorLoopInput[],
  nowMs: number,
  options?: { policy?: SupervisorLivenessBoardPolicy },
): SupervisorLivenessBoard {
  const policy = options?.policy ?? loadSupervisorLivenessBoardPolicy();
  const deduped = new Map<string, RegisteredSupervisorLoopInput>();
  for (const loop of loops) {
    const id = loop.loopId.trim();
    if (!id) continue;
    deduped.set(id, { ...loop, loopId: id });
  }

  const rows = [...deduped.values()]
    .sort((a, b) => a.loopId.localeCompare(b.loopId))
    .map((entry) => classifyLoop(entry, nowMs, policy));

  let aliveCount = 0;
  let staleCount = 0;
  let deadCount = 0;
  let retiredCount = 0;
  let unmeasuredCount = 0;
  const deadLoopIds: string[] = [];
  const staleLoopIds: string[] = [];

  for (const row of rows) {
    switch (row.status) {
      case 'alive':
        aliveCount += 1;
        break;
      case 'stale':
        staleCount += 1;
        staleLoopIds.push(row.loopId);
        break;
      case 'dead':
        deadCount += 1;
        deadLoopIds.push(row.loopId);
        break;
      case 'retired':
        retiredCount += 1;
        break;
      case 'unmeasured':
        unmeasuredCount += 1;
        break;
    }
  }

  const summary: SupervisorLivenessBoardSummary = {
    totalLoops: rows.length,
    aliveCount,
    staleCount,
    deadCount,
    retiredCount,
    unmeasuredCount,
    deadLoopIds,
    staleLoopIds,
  };

  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify({ observedAtMs: nowMs, rows, summary }))
    .digest('hex');

  return {
    observedAtMs: nowMs,
    readOnly: true,
    rows,
    summary,
    canonicalDigest,
  };
}

function fmtAgeSec(ms: number | null, msPerSecond: number): string {
  if (ms === null) return '-';
  return `${Math.floor(ms / msPerSecond)}s`;
}

export function renderSupervisorLivenessMarkdown(
  board: SupervisorLivenessBoard,
  options?: { policy?: SupervisorLivenessBoardPolicy },
): string {
  const policy = options?.policy ?? loadSupervisorLivenessBoardPolicy();
  const lines = [
    '| loop_id | stage | last_tick_age | last_hb_age | status | reason |',
    '| --- | --- | ---: | ---: | --- | --- |',
  ];
  for (const row of board.rows) {
    lines.push(
      `| ${row.loopId} | ${row.stage} | ${fmtAgeSec(row.lastTickAgeMs, policy.msPerSecond)} | ${fmtAgeSec(row.lastHeartbeatAgeMs, policy.msPerSecond)} | ${row.status} | ${row.reason} |`,
    );
  }
  const s = board.summary;
  lines.push(
    '',
    `Summary: total=${s.totalLoops} · alive=${s.aliveCount} · stale=${s.staleCount} · dead=${s.deadCount} · unmeasured=${s.unmeasuredCount} · retired=${s.retiredCount}`,
  );
  return lines.join('\n');
}

export function renderSupervisorLivenessTsv(
  board: SupervisorLivenessBoard,
  options?: { policy?: SupervisorLivenessBoardPolicy },
): string {
  const policy = options?.policy ?? loadSupervisorLivenessBoardPolicy();
  const header = ['loop_id', 'stage', 'last_tick_age', 'last_hb_age', 'status', 'reason'].join('\t');
  const rows = board.rows.map((row) =>
    [
      row.loopId,
      row.stage,
      fmtAgeSec(row.lastTickAgeMs, policy.msPerSecond),
      fmtAgeSec(row.lastHeartbeatAgeMs, policy.msPerSecond),
      row.status,
      row.reason,
    ].join('\t'),
  );
  return [header, ...rows].join('\n');
}
