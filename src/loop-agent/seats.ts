// LOOP-AGENT v2 supervisors (SUPERVISOR-REVIVE-1127) — `loop:<id>` → mail seat. A leaf module (no imports): msg-store reads it.
// Every v2 card's `address` must equal the value here (loop-agent seats test).
export const V2_AGENT_SEATS: Readonly<Record<string, string>> = {
  'run-supervisor': 'RUN-SUPERVISOR',
  'run-doctor': 'RUN-DOCTOR',
  autopsy: 'AUTOPSY',
  macrophage: 'MACROPHAGE',
  'train-manager': 'TRAIN-MANAGER',
  'release-rocket': 'RELEASE-ROCKET',
  'silence-watch': 'SILENCE-WATCH',
  'watchers-check': 'WATCHERS-CHECK',
  'hand-steward': 'HAND-STEWARD', // 행정관 (orchestrator duty) — not `orchestrator`: that id is the coordinator graph route
  'fed-analyst': 'FED-ANALYST', // 연방 분석관 (FED-ANALYST-LOOP-AGENT · 30-min analysis · L0 OP)
  'supervisor-auditor': 'SUPERVISOR-AUDITOR', // 감독 감사관 (SUPERVISOR-AUDITOR-LOOP · fleet-audit kind · L0 OP)
  'rail-canary': 'RAIL-CANARY', // 레일 캐너리 (RAIL-CANARY-AUTO-ROLLBACK · canary.check kind · L0 OP)
};

// LOOP-AGENT-DEMOTE (대표 11-29): alias registry DATA only — a demoted graph body has no voice, so its old seat (and `loop:<id>`)
// belongs to the owner supervisor that keeps its KPI (agent.yaml `supervises:`). The «없는 주소 가드» reads this map (correction
// notice · alias forward); this file decides nothing. The bodies' own posts keep their old `from` seat.
export const DEMOTED_AGENT_OWNER_SEATS: Readonly<Record<string, string>> = {
  'WATCHERS-CHECK': 'GUARDIAN',
  'SILENCE-WATCH': 'GUARDIAN',
  MACROPHAGE: 'GUARDIAN',
  'FED-ANALYST': 'GUARDIAN',
  'RUN-SUPERVISOR': 'RUN-DOCTOR',
  AUTOPSY: 'RUN-DOCTOR',
  'SUPERVISOR-AUDITOR': 'JUDGE-BUTLER',
};
