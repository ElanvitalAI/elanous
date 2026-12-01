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
  dsp: 'DSP', // DSP · 배정자 (DSP-DISPATCHER 11-30 · DSP-RENAME 12-01: id dsp) — not `orchestrator`: that id is the coordinator graph route
  'fed-analyst': 'FED-ANALYST', // 연방 분석관 (FED-ANALYST-LOOP-AGENT · 30-min analysis · L0 OP)
  'supervisor-auditor': 'AUD', // AUD · SUP 대표 · 감독 감사관 (SUPERVISOR-AUDITOR-LOOP · fleet-audit kind · AUD-SUP-REPRESENTATIVE 11-30 · old address SUPERVISOR-AUDITOR → mail-door alias)
  'rail-canary': 'RAIL-CANARY', // 레일 캐너리 (RAIL-CANARY-AUTO-ROLLBACK · canary.check kind · L0 OP)
  'steward-mail': 'COS', // COS · OP 비서실장 (OP-CHIEF-OF-STAFF · mail-queue.observe kind · L0 OP · old address STEWARD-MAIL → mail-door alias)
  'review-loop': 'REVIEW-LOOP', // 리뷰 루프 (JUD-LOOP-REVIEW · review-loop.observe kind · L0 JUD by duty veto · absorbs the REVIEW-1 tab)
  brd: 'BRD', // 판·피처 서브 조율자 (BRD-LOOP-AGENT · rights-turn.observe kind · L0 OP · space OP · was the BRD eln tab — the same address)
  admin: 'ADMIN', // 행정 집사 (ADMIN-STEWARD-LOOP · obligation-ledger.observe kind · L0 OP · space OP · was the ADMIN eln tab)
  'memory-steward': 'MEMORY-STEWARD', // 메모리 집사 (MEMORY-STEWARD-LOOP · memory-steward.observe kind · L0 OP · space SUP)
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
  AUD: 'JUDGE-BUTLER', // AUD-SUP-REPRESENTATIVE (11-30): the auditor's voice now — still a body, so its owner answers its mail
  'LAND-STEWARD': 'TRAIN-MANAGER', // TRAIN-MANAGER-ABSORBS-LAND-STEWARD (12-01): the land steward lives on as the train manager's land body
};

// DSP-RENAME (대표 12-01 10:5x «HAND-STEWARD 도 바로 처분»): loop agents whose id changed — old id → new id. DATA only, read by
// (1) the msg store: `loop:<old>` still resolves to the new agent's address (old scripts) and (2) the agent memory: the state home
// {stateRoot}/loop-agents/<old> moves to <new> once (src/loop-agent/memory.ts migrateRenamedAgentHome). The old trigger id is
// retired by the new agent.yaml `absorbs: [{ kind: trigger }]` (one ticker). Never write an old id.
export const RENAMED_LOOP_AGENTS: Readonly<Record<string, string>> = {
  'hand-steward': 'dsp',
};
