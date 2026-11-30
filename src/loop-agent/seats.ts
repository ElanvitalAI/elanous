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
  'hand-steward': 'DSP', // DSP · 배정자 (DSP-DISPATCHER 11-30 · was 행정관 HAND-STEWARD → mail-door alias) — not `orchestrator`: that id is the coordinator graph route
  'fed-analyst': 'FED-ANALYST', // 연방 분석관 (FED-ANALYST-LOOP-AGENT · 30-min analysis · L0 OP)
  'supervisor-auditor': 'AUD', // AUD · SUP 대표 · 감독 감사관 (SUPERVISOR-AUDITOR-LOOP · fleet-audit kind · AUD-SUP-REPRESENTATIVE 11-30 · old address SUPERVISOR-AUDITOR → mail-door alias)
  'rail-canary': 'RAIL-CANARY', // 레일 캐너리 (RAIL-CANARY-AUTO-ROLLBACK · canary.check kind · L0 OP)
  'steward-mail': 'COS', // COS · OP 비서실장 (OP-CHIEF-OF-STAFF · mail-queue.observe kind · L0 OP · old address STEWARD-MAIL → mail-door alias)
  'review-loop': 'REVIEW-LOOP', // 리뷰 루프 (JUD-LOOP-REVIEW · review-loop.observe kind · L0 JUD by duty veto · absorbs the REVIEW-1 tab)
  admin: 'ADMIN', // 행정 집사 (ADMIN-STEWARD-LOOP · obligation-ledger.observe kind · L0 OP · space OP · was the ADMIN eln tab)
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
};
