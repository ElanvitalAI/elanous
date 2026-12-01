// ── loop-wall-budget — graph v2 `loop.budget.wall` 결정론적 파싱 및 fail-closed 집행 ──
//
// `lower.ts` 가 허용하는 `loop.budget.wall` 시간량 문자열(`<정수>(ms|s|m|h|d)`)을
// 밀리초로 해석하고, 그래프 런 시작 시각 대비 경과 시간이 벽시계 예산을 넘으면
// fail-closed 로 런을 중단한다.

const WALL_DURATION_UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

const WALL_DURATION_RE = /^(\d+)(ms|s|m|h|d)$/;

/** 양의 시간량 문자열(`50ms`, `30s`, `15m`, `2h`, `1d`)을 밀리초 정수로 파싱한다. 0 이하·오형식은 fail-closed 예외. */
export function parseLoopWallDurationMs(raw: unknown): number {
  if (typeof raw !== 'string') {
    throw new Error('loop.budget.wall must be a positive duration string (e.g. 30s, 5m, 1h)');
  }
  const match = WALL_DURATION_RE.exec(raw.trim());
  if (!match) {
    throw new Error(`loop.budget.wall has invalid duration syntax: ${raw}`);
  }
  const amount = Number.parseInt(match[1], 10);
  const unitMs = WALL_DURATION_UNIT_MS[match[2]];
  if (!Number.isSafeInteger(amount) || amount < 1 || !unitMs) {
    throw new Error(`loop.budget.wall must be a positive duration (> 0): ${raw}`);
  }
  const totalMs = amount * unitMs;
  if (!Number.isSafeInteger(totalMs) || totalMs < 1) {
    throw new Error(`loop.budget.wall exceeds safe integer range: ${raw}`);
  }
  return totalMs;
}

export function isValidLoopWallDuration(raw: unknown): boolean {
  try {
    parseLoopWallDurationMs(raw);
    return true;
  } catch {
    return false;
  }
}

export interface LoopWallCheckResult {
  readonly exceeded: boolean;
  readonly elapsedMs: number;
  readonly remainingMs: number;
  readonly wallMs: number;
}

/** 런 시작 시각(`startedAtIso`) 기준으로 벽시계 예산 초과 여부를 계산한다. */
export function checkLoopWallBudget(
  startedAtIso: string,
  wallMs: number,
  nowMs: number = Date.now(),
): LoopWallCheckResult {
  const startedMs = Date.parse(startedAtIso);
  if (!Number.isFinite(startedMs)) {
    // 시작 시각이 손상됐으면 fail-closed 로 초과 판정한다.
    return { exceeded: true, elapsedMs: wallMs, remainingMs: 0, wallMs };
  }
  const elapsedMs = Math.max(0, nowMs - startedMs);
  const remainingMs = Math.max(0, wallMs - elapsedMs);
  return {
    exceeded: elapsedMs >= wallMs,
    elapsedMs,
    remainingMs,
    wallMs,
  };
}

/** 벽시계 예산 초과 시 표준 사유 문자열을 생성한다. */
export function formatLoopWallExceededReason(wallRaw: string): string {
  return `loop-budget-wall-exceeded:${wallRaw}`;
}

/** 벽시계 예산 초과 시 fail-closed 예외를 던진다. */
export function assertLoopWallBudgetNotExceeded(
  graphId: string,
  runId: string,
  startedAtIso: string,
  wallMs: number,
  wallRaw: string,
  nowMs: number = Date.now(),
): LoopWallCheckResult {
  const verdict = checkLoopWallBudget(startedAtIso, wallMs, nowMs);
  if (verdict.exceeded) {
    throw new Error(
      `loop budget wall exceeded for ${graphId}/${runId}: ${wallRaw} (elapsed ${verdict.elapsedMs}ms)`,
    );
  }
  return verdict;
}
