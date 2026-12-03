// HOST-SERVICE-CRASHLOOP-DETECT — guardian resource_check sensor for host-service restart loops.
// Design: 내부 문서 `HQ-MOVE` §5 node 12 (`soak-verify`): "재시작 수 N분 고정 · health · 소켓 주인 = 유닛 PID · …".
// Context (칸 body): 12-02 전환 뒤 nexus(MCP 등록 타임아웃·macOS 전용 MCP ENOENT·realpath 거부)·train-manager(node_modules
// 없음)·els(옛 nohup els 가 소켓 점유 · 864회) 가 systemd Restart 로 조용히 돌았고 사람이 찾았다. 처방: 수호자 resource_check
// 줄 — 유닛별 N분 재시작 수(systemd NRestarts · launchd runs) 임계 초과 = 사건 · 소켓/포트 외부 점유자 PID 표시.
//
// 플러그인 우선(.rules/50-engineering/plugin-first-supervisors.md): «신규 감독 = 플러그인 ⊕ 공용 실행기 kind — 에이전트별
// TS 로직 금지». This module does NOT invent a new detector decision language — it reuses the guardian's existing shared
// `resource-check` kind (src/loop-agent/v3/resource-check.ts: rows ⊕ normal_if ⊕ why ⊕ KPI counts, the same engine every
// other guardian sub already runs on). The only code here is:
//   (a) the sensor — classifyHostServiceRow turns a raw per-unit restart ledger (+ optional socket-occupant fact) into
//       the classified Row the engine reads (status: 'stable' | 'crashlooping'), and
//   (b) a declarative ResourceCheckSpec literal (hostServiceCrashloopCheckSpec) in the exact shape a guardian/agent.yaml
//       `kind: resource-check` sub block would hold — dropping it into graphs/loop-agents/guardian/agent.yaml subs: as
//       YAML is the follow-up wiring step; no new code is required to ship it there.
// The sim-world test (host-service-crashloop.sim.test.ts) exercises both through the real `runResourceCheck` engine.

import { fill, runResourceCheck } from '../../../loop-agent/v3/resource-check.js';
import type { CheckSpec, ResourceCheckPorts, ResourceCheckSpec, Row } from '../../../loop-agent/v3/resource-check.js';

export const HOST_SERVICE_CRASHLOOP_DETECTOR = 'host-service-crashloop';
export const HOST_SERVICE_CRASHLOOP_ROWS = 'host-services';

/** Thresholds supplied by the caller (would be `policies:` in guardian/agent.yaml). */
export interface HostServiceCrashloopPolicy {
  /** systemd NRestarts / launchd `runs` counting window — soak-verify's "N분". */
  readonly windowMin: number;
  /** restarts within windowMin still considered a clean rolling restart; one more flips the unit to crashlooping. */
  readonly restartMax: number;
}

/** One raw restart-ledger tick for a unit — systemd `NRestarts` increment or a launchd `runs` increment. */
export interface UnitRestartEvent {
  readonly unitId: string;
  readonly atMs: number;
}

/** The socket/port occupancy fact soak-verify names ("소켓 주인 = 유닛 PID") — `occupantPid` is who currently holds
 * the unit's socket/port; `ownPid` is the unit's own current PID. They differ when an old process (옛 nohup els 같은)
 * never released the socket the new unit needs. */
export interface UnitSocketOccupant {
  readonly unitId: string;
  readonly occupantPid: number | null;
  readonly ownPid: number;
}

/** Classifies one unit's row at `nowMs` from its raw restart ledger. The ONLY judgement this sensor makes is the
 * policy-threshold compare soak-verify's design line names; everything downstream (normal/abnormal, why text, KPI
 * count, incident ladder) is the shared resource-check engine's job, driven by the declarative spec below. */
export function classifyHostServiceRow(input: {
  readonly unitId: string;
  readonly host: string;
  readonly nowMs: number;
  readonly restartEvents: readonly UnitRestartEvent[];
  readonly socket?: UnitSocketOccupant | null;
  readonly policy: HostServiceCrashloopPolicy;
}): Row {
  const windowMs = input.policy.windowMin * 60_000;
  const restartsNMin = input.restartEvents.filter(
    (e) => e.unitId === input.unitId && e.atMs <= input.nowMs && input.nowMs - e.atMs < windowMs,
  ).length;
  const crashlooping = restartsNMin > input.policy.restartMax;
  const contested =
    input.socket && input.socket.unitId === input.unitId && input.socket.occupantPid !== null &&
    input.socket.occupantPid !== input.socket.ownPid;
  return {
    kind: HOST_SERVICE_CRASHLOOP_ROWS,
    id: input.unitId,
    owner: null,
    status: crashlooping ? 'crashlooping' : 'stable',
    lastSeen: new Date(input.nowMs).toISOString(),
    facts: {
      host: input.host,
      restartsNMin,
      windowMin: input.policy.windowMin,
      restartMax: input.policy.restartMax,
      socketOccupantPid: contested ? input.socket!.occupantPid : null,
      unitPid: input.socket?.ownPid ?? null,
    },
  };
}

/** The declarative `resource_check:` block — shape-identical to what graphs/loop-agents/guardian/agent.yaml's
 * `subs:` list holds for every other `kind: resource-check` detector (supervisor-dead · host-overload · fuel-90 ·
 * credential-expiring, …). Surfaces the external socket occupant PID in the abnormal `why` line per the cell's
 * "소켓/포트 외부 점유자 PID 표시" requirement. */
export function hostServiceCrashloopCheckSpec(): ResourceCheckSpec {
  const check: CheckSpec = {
    detector: HOST_SERVICE_CRASHLOOP_DETECTOR,
    rows: HOST_SERVICE_CRASHLOOP_ROWS,
    where: null,
    normalIf: { status: ['stable'] },
    why: {
      normal: '{id} stable ({facts.restartsNMin}/{facts.windowMin}m restarts)',
      abnormal:
        '{id} crashlooping: {facts.restartsNMin}/{facts.windowMin}m restarts over {facts.restartMax}' +
        '{?facts.socketOccupantPid: · socket held by external pid {facts.socketOccupantPid} (unit pid {facts.unitPid})}',
    },
    owner: false,
    complete: true,
    act: null,
    acted: null,
    cards: [],
  };
  return {
    run: [],
    checks: [check],
    runAfter: [],
    counts: {
      crashlooping: { rows: HOST_SERVICE_CRASHLOOP_ROWS, where: { status: ['crashlooping'] } },
    },
    line: { value: '{count.crashlooping} crashlooping', ok: [{ zero: ['count.crashlooping'] }] },
  };
}

/** Renders the abnormal `why` line for one row directly — used by tests that only need the text (PID surfacing),
 * without driving the full `runResourceCheck` KPI/ladder path. */
export function hostServiceCrashloopWhy(row: Row): string {
  const spec = hostServiceCrashloopCheckSpec();
  const check = spec.checks[0]!;
  const base = { at: row.lastSeen ?? '', day: '', hour: '', policies: {}, run: {} };
  const ctx = { ...base, id: row.id, kind: row.kind, owner: row.owner, status: row.status, lastSeen: row.lastSeen, facts: row.facts };
  return row.status === 'stable' ? fill(check.why.normal, ctx) : fill(check.why.abnormal, ctx);
}

// ── sim-world incident tracker ──────────────────────────────────────────────────────────────────────────────────────
// Stands in for the guardian's real `kit/case-ledger` ladder in this sim: the ladder opens one incident the first
// tick a unit's `obs.normal` flips false, and closes it the first tick it flips back true — so a unit stuck
// crashlooping across many ticks still counts as exactly 1 incident, matching the cell's done-when.

export interface RaisedIncident {
  readonly subject: string;
  readonly atMs: number;
}
export interface SimIncidentTracker {
  readonly raisedCount: () => number;
  readonly raised: () => readonly RaisedIncident[];
  readonly openSubjects: () => readonly string[];
  readonly ladder: ResourceCheckPorts['ladder'];
}

export function createIncidentTracker(nowMs: () => number): SimIncidentTracker {
  const open = new Set<string>();
  const raised: RaisedIncident[] = [];
  const ladder: ResourceCheckPorts['ladder'] = (_detector, obs) => {
    for (const o of obs) {
      const wasOpen = open.has(o.subject);
      if (!o.normal) {
        if (!wasOpen) {
          open.add(o.subject);
          raised.push({ subject: o.subject, atMs: nowMs() });
        }
      } else if (wasOpen) {
        open.delete(o.subject);
      }
    }
  };
  return { raisedCount: () => raised.length, raised: () => raised, openSubjects: () => [...open], ladder };
}

/** Minimal `ResourceCheckPorts` for a single-row sim tick — no act/cards are declared by the spec, so every other
 * port is a no-op; only `rows` and `ladder` matter. */
export function makeSimResourceCheckPorts(input: { readonly nowMs: number; readonly row: Row; readonly tracker: SimIncidentTracker }): ResourceCheckPorts {
  return {
    at: input.row.lastSeen ?? new Date(input.nowMs).toISOString(),
    nowMs: input.nowMs,
    policies: {},
    rows: (kind) => (kind === HOST_SERVICE_CRASHLOOP_ROWS ? [input.row] : []),
    sent: {},
    mark: () => {},
    post: () => null,
    act: () => undefined,
    run: () => null,
    card: () => undefined,
    ladder: input.tracker.ladder,
  };
}

/** Drives one tick of the host-service-crashloop check for a single unit — classify → runResourceCheck → tracker. */
export function tickHostServiceCrashloop(input: {
  readonly unitId: string;
  readonly host: string;
  readonly nowMs: number;
  readonly restartEvents: readonly UnitRestartEvent[];
  readonly socket?: UnitSocketOccupant | null;
  readonly policy: HostServiceCrashloopPolicy;
  readonly tracker: SimIncidentTracker;
}): { readonly row: Row; readonly kpi: { readonly value: string; readonly ok: boolean | null } } {
  const row = classifyHostServiceRow(input);
  const ports = makeSimResourceCheckPorts({ nowMs: input.nowMs, row, tracker: input.tracker });
  const { kpi } = runResourceCheck(hostServiceCrashloopCheckSpec(), ports);
  return { row, kpi };
}
