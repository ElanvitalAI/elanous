// SIM-WORLD scenario: HOST-SERVICE-CRASHLOOP-DETECT (칸 HOST-SERVICE-CRASHLOOP-DETECT)
// Design: 내부 문서 `HQ-MOVE` §5 node 12 (soak-verify). 3 crashloop scenes (nexus · train-manager · els) each
// raise exactly 1 incident within 5 simulated minutes; a single clean restart raises 0.
import { describe, expect, test } from 'bun:test';
import {
  createIncidentTracker,
  hostServiceCrashloopWhy,
  tickHostServiceCrashloop,
  type UnitRestartEvent,
  type UnitSocketOccupant,
} from './host-service-crashloop.js';

const T0 = 1_800_000_000_000; // fixed sim epoch (arbitrary, deterministic)
const FIVE_MIN_MS = 5 * 60_000;
const TICK_MS = 30_000; // 30s ticks · 11 ticks across the 5-minute window (0,30,...,300s)

/** Runs the detector every TICK_MS from T0 to T0+windowMs (inclusive) and returns the tracker + last row/kpi. */
function runScene(input: {
  readonly unitId: string;
  readonly host: string;
  readonly restartEvents: readonly UnitRestartEvent[];
  readonly socket?: UnitSocketOccupant | null;
  readonly windowMs?: number;
}) {
  const tracker = createIncidentTracker(() => nowMsRef.value);
  const nowMsRef = { value: T0 };
  const windowMs = input.windowMs ?? FIVE_MIN_MS;
  let last: ReturnType<typeof tickHostServiceCrashloop> | null = null;
  for (let t = 0; t <= windowMs; t += TICK_MS) {
    nowMsRef.value = T0 + t;
    last = tickHostServiceCrashloop({
      unitId: input.unitId,
      host: input.host,
      nowMs: T0 + t,
      restartEvents: input.restartEvents,
      socket: input.socket ?? null,
      policy: { windowMin: 5, restartMax: 2 },
      tracker,
    });
  }
  return { tracker, last: last! };
}

/** `n` restart events spaced `everyMs` apart starting at `startMs`, for one unit — a crashloop ledger. */
function crashloopEvents(unitId: string, startMs: number, everyMs: number, n: number): UnitRestartEvent[] {
  return Array.from({ length: n }, (_, i) => ({ unitId, atMs: startMs + i * everyMs }));
}

describe('HOST-SERVICE-CRASHLOOP-DETECT · 3 crashloop scenes + 1 clean restart', () => {
  test('nexus · MCP 등록 타임아웃/ENOENT/realpath 거부 restart loop → exactly 1 incident within 5 min', () => {
    const unitId = 'nexus';
    // crash-restarts every 60s — well inside the 5-minute window, past the restartMax=2 threshold by the 3rd restart.
    const restartEvents = crashloopEvents(unitId, T0, 60_000, 8);
    const { tracker, last } = runScene({ unitId, host: 'cloud-hq', restartEvents });

    expect(tracker.raisedCount()).toBe(1);
    expect(tracker.raised()[0]!.atMs - T0).toBeLessThanOrEqual(FIVE_MIN_MS);
    expect(tracker.openSubjects()).toEqual([unitId]);
    expect(last.row.status).toBe('crashlooping');
    expect(last.kpi.ok).toBe(false);
  });

  test('train-manager · node_modules 없음 restart loop → exactly 1 incident within 5 min', () => {
    const unitId = 'train-manager';
    const restartEvents = crashloopEvents(unitId, T0, 45_000, 10);
    const { tracker, last } = runScene({ unitId, host: 'cloud-hq', restartEvents });

    expect(tracker.raisedCount()).toBe(1);
    expect(tracker.raised()[0]!.atMs - T0).toBeLessThanOrEqual(FIVE_MIN_MS);
    expect(last.row.status).toBe('crashlooping');
    expect(last.kpi.ok).toBe(false);
  });

  test('els · 옛 nohup els 가 소켓 점유 restart loop → exactly 1 incident + external occupant PID surfaced', () => {
    const unitId = 'els';
    const occupantPid = 42864; // 출처: 칸 body "864회" — stand-in for the old nohup els holding the socket
    const ownPid = 90210;
    const socket: UnitSocketOccupant = { unitId, occupantPid, ownPid };
    const restartEvents = crashloopEvents(unitId, T0, 20_000, 16);
    const { tracker, last } = runScene({ unitId, host: 'cloud-hq', restartEvents, socket });

    expect(tracker.raisedCount()).toBe(1);
    expect(tracker.raised()[0]!.atMs - T0).toBeLessThanOrEqual(FIVE_MIN_MS);
    expect(last.row.status).toBe('crashlooping');
    expect(last.row.facts.socketOccupantPid).toBe(occupantPid);

    // 소켓/포트 외부 점유자 PID 표시 — the abnormal why line names both the external occupant and the unit's own PID.
    const why = hostServiceCrashloopWhy(last.row);
    expect(why).toContain(`external pid ${occupantPid}`);
    expect(why).toContain(`unit pid ${ownPid}`);
  });

  test('clean restart · a single graceful restart stays under threshold → 0 incidents', () => {
    const unitId = 'nexus';
    const restartEvents: UnitRestartEvent[] = [{ unitId, atMs: T0 }]; // one restart at deploy, never repeats
    const { tracker, last } = runScene({ unitId, host: 'cloud-hq', restartEvents });

    expect(tracker.raisedCount()).toBe(0);
    expect(tracker.openSubjects()).toEqual([]);
    expect(last.row.status).toBe('stable');
    expect(last.kpi.ok).toBe(true);
    expect(hostServiceCrashloopWhy(last.row)).not.toContain('crashlooping:');
  });
});
