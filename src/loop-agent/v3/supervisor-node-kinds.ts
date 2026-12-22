import { FLEET_POLICY_NAMES } from '../../kit/fleet-audit/policy-names.js';
import { CANARY_POLICY_NAMES } from '../../kit/canary/policy-names.js';
import { TAB_LLM_POLICY_NAMES, TAB_POLICY_NAMES } from '../../kit/tab-health/index.js';
import { TA_LAND_POLICY_NAMES } from '../../kit/ta-land/index.js';
import { ORG_CHANGE_POLICY_NAMES } from '../../kit/org-change/index.js';
import { OBLIGATION_POLICY_NAMES } from '../../kit/obligation-ledger/policy-names.js';
import { MEMORY_STEWARD_POLICY_NAMES } from '../../kit/memory-steward/policy-names.js';
import { REVIEW_LOOP_POLICY_NAMES } from '../../kit/review-loop/policy-names.js';
import type { NodeKindDef } from './node-kinds.js';

/** Shared supervisor bodies reusable across agent.yaml instances. */
export const SUPERVISOR_NODE_KINDS: Readonly<Record<string, NodeKindDef>> = {
  // SUPERVISOR-AUDITOR-LOOP (대표 11-28 16:5x «스스로 돌아가도록»): a whole body as ONE shared kind — any agent.yaml whose entry
  // node is this kind audits the loop-agent fleet with its own policies (src/loop-agent/v3/fleet-audit-kind.ts ⊕ kit/fleet-audit ·
  // the body registry binds it by kind, never by id). An HQ auditor today; a kingdom's fleet auditor is another agent.yaml.
  'fleet-audit.observe': {
    kind: 'fleet-audit.observe', status: 'ready', step: 'observe',
    describe: 'fleet audit (kit/fleet-audit) — every loop agent home: tick age · KPI · breach · acts/fails/refusals · lessons → six axes ⊕ trend · watch-only / false-green / tick-stale / KPI-missing → ladder refire → owner card → ✋ L0 · report (ledger ⊕ HQ bus ⊕ hourly OP mail) · red → OP ⊕ telegram once',
    needsKpis: ['watch_only_agents'],
    needsPolicies: ['subject_lost_ticks', ...FLEET_POLICY_NAMES],
  },
  // RAIL-CANARY-AUTO-ROLLBACK (대표 11-29 02:3x): a whole body as ONE shared kind — any agent.yaml whose entry node is this kind
  // measures the installed build after a swap with the probes of graphs/policies/<canary.pack | id>.yaml (kit/canary) and rolls
  // a regressed build back through the existing door once per sha (src/loop-agent/v3/canary-kind.ts · bound by kind).
  'canary.check': {
    kind: 'canary.check', status: 'ready', step: 'observe',
    describe: 'build canary (kit/canary) — install.json swap → pack probes vs the previous build inside the watch window (confirm re-reads) → rollback once per sha (existing door ⊕ restart doors ⊕ OP card with prev..new suspects) · limit / unknown target / false rollback → one OP card',
    needsKpis: ['canary_fail_to_rollback_minutes'],
    needsPolicies: ['subject_lost_ticks', ...CANARY_POLICY_NAMES],
  },
  // HAND-TAB-NORMALIZE (대표 11-30 05:2x): hand tab health as ONE shared kind — fed snapshot rows → kit/tab-health → restart on the
  // same session (seat-control migrate · exited → --resume) → one work-next wake → an incident after N restarts (tab-health-kind.ts).
  'tab-health.observe': {
    kind: 'tab-health.observe', status: 'ready', step: 'observe',
    describe: 'hand tab health (kit/tab-health) — old build · mail watch · stuck queue · no turn · failed turn · exited → same-session restart (≤ per tick · working hands never) → one eln work next wake → incident (GUARDIAN · OP) after N restarts',
    needsKpis: ['hand_tab_healthy'],
    needsPolicies: ['subject_lost_ticks', ...TAB_POLICY_NAMES, ...TAB_LLM_POLICY_NAMES],
  },
  // TA-LAND-NORMALIZE (대표 11-30 05:2x): TA run → landed rate as ONE shared kind — finish metrics ⊕ autopsy classes → prescription
  // (the class's graph refired) → same class N× → one upstream cell (graphs/policies/ta-land.yaml · ta-land-kind.ts).
  'ta-land.observe': {
    kind: 'ta-land.observe', status: 'ready', step: 'observe',
    describe: 'TA land rate (kit/ta-land) — 24h landed self-impl PRs ÷ launched harness runs · death classes from the autopsy ledger → prescription graph refired once per class episode → same class N× → one upstream cell (owner from the pack)',
    needsKpis: ['ta_land_rate'],
    needsPolicies: ['subject_lost_ticks', ...TA_LAND_POLICY_NAMES],
  },
  // ORG-CHANGE-ALWAYS-TO-OP (대표 11-30 11:0x «주요 보직 변경 등은 OP 가 무조건 알게» · «배치도 그렇고요 els»): 보직·배치 변경 as ONE
  // shared kind — canon landings (YAML key diff) ⊕ ops ledgers ⊕ els layout → OP card (COS ①) ⊕ HQ bus ⊕ pinned memory card (org-change-kind.ts).
  'org-change.observe': {
    kind: 'org-change.observe', status: 'ready', step: 'observe',
    describe: '보직·배치 변경 (kit/org-change · graphs/policies/org-change.yaml) — main first-parent landings × canon YAML keys (seat-roles · org-map · agent.yaml · 주소록 · ✋ 사다리) ⊕ ops ledgers ⊕ els journal/layout audit → one OP card per PR / command / actor batch (COS ① urgent) ⊕ HQ bus decision ⊕ org-current memory card · unseen → one re-notify → incident (AUD) · hand tabs → DSP ledger',
    needsKpis: ['org_change_unseen'],
    needsPolicies: ['subject_lost_ticks', ...ORG_CHANGE_POLICY_NAMES],
  },
  // QA-LEDGER-3H-RETRO (대표 11-30 09:3x · 10:0x 4h): the question ⊕ answer ledger (a view over ✋ · blocks · mail · judge · land) →
  // L4 shapes → L5 leverage → L6 hypotheses → rule-promotion ⊕ upstream-cell proposals ⊕ the COS card · 21:00 the daily (qa-retro-kind.ts).
  'qa-retro.observe': {
    kind: 'qa-retro.observe', status: 'ready', step: 'observe',
    describe: 'question retro (kit/qa-ledger) — every window_h: questions by structured shape (top N) · what vanishes with each · which door/policy/owner is missing → fixed-answer rule proposals (same shape ≥ promote_min · one answer) ⊕ upstream cell proposals to BRD (cell-door lint) ⊕ one COS card to OP (five «체계 회의» lines) · daily_hour: the org/KPI daily',
    needsKpis: ['questions_per_land'],
    needsPolicies: ['subject_lost_ticks'],
  },
  // OP-CHIEF-OF-STAFF (대표 11-30 06:1x «OP 비서실장 · 지능 있는 루프 에이전트»): a recipient seat's queue as ONE shared kind — unacked
  // ledger mail ⊕ open ✋ → pass · answer (pack rule inside the authority ceiling) · close · fold (one card) · brief (one mail ⊕
  // a decision-bus pointer) · 대표 원문 → 소화 초안 (src/loop-agent/v3/mail-queue-kind.ts ⊕ graphs/policies/<mail_queue.pack>.yaml).
  'mail-queue.observe': {
    kind: 'mail-queue.observe', status: 'ready', step: 'observe',
    describe: 'recipient queue (unacked mail ⊕ open ✋) → structured class first · Jev closed choice for the rest (down → brief) · answer by pack rule (✋ ladder resolve · writer-check · block table) · fold → one card · brief → one mail ⊕ decision-bus pointer · close via the handled-by door (proxy-ack) · 👑 ceo-request → digest draft card · OUTCOME probes',
    needsKpis: ['op_queue_depth'],
    needsPolicies: ['subject_lost_ticks', 'steward_tick_every_min', 'jev_calls_per_tick', 'brief_llm_per_hour', 'crown_drafts_per_tick', 'outcome_after_min', 'kpi_window_h', 'state_keep_h'],
    acts: ['answer', 'brief', 'fold', 'close', 'crown-draft', 'reopen'],
  },
  // RISK-REPORT-RESPONDERS (0.4.4 P1 · OP #282775 · after #42111 위험 국면 프로토콜): any agent.yaml whose body names this
  // kind answers COS's «위험 국면 상황 보고 요청» mail for its own risk-phase respondent address inside the 10-minute
  // deadline (src/kit/risk-phase/respond.ts ⊕ live.ts liveRiskReportRespond · graphs/policies/risk-phase.yaml report:).
  'dsp.supply-watermark': {
    kind: 'dsp.supply-watermark', status: 'ready',
    describe: 'DSP supply watermark: observe the train and fleet, place one disjoint batch, or signal BRD',
  },
  // DSP-CONDUCTOR-QUEUE-PIN-REFILL (0.4.12 P0): the supply line (pipeline-check conductor_queue ≥ N) → pinned goals into the conductor queue
  'dsp.supply-refill': {
    kind: 'dsp.supply-refill', status: 'ready',
    describe: 'DSP supply refill (kit/supply-refill): conductor queue below the pipeline-check supply line ⊕ an idle host → pin node (origin/main paths · git grep score → high/medium/low) → high/medium pins become goals with ## CONTRACT (one per file group · ≤ policy cap) → conductor ledger verified rows ⊕ pin store ⊕ cell «대상 경로:» line',
  },
  // ORPHAN-FAIL-PR-ADOPTION (0.4.20 P0): a review-FAILed PR whose author body ended (kit/owner-body) → its repair cell back into supply
  'dsp.orphan-adopt': {
    kind: 'dsp.orphan-adopt', status: 'ready',
    describe: 'DSP orphan FAIL-PR adoption (kit/orphan-pr): the newest review of an open PR head is a FAIL older than answer_grace_min ⊕ no fresh writer on LAND-REPAIR-<pr> ⊕ no live conductor goal ⊕ no acting author loop (kit/owner-body) → one DSP supply row (adoption ledger) ⊕ the head marked adopted (PR · branch · conductor row untouched — archive / push right = EDGE ORPHAN-ADOPT-ARCHIVE-ATOMIC) · receiver resolved by owner-body (adopt_to → deputy / up → «대행 요청» row) · older than close_after_days → close-candidate row',
  },
  // ELAN-IMPLEMENTS-VIA-BODY (0.4.20 P0 · CEO 12-19 21:5x «엘란도 하나의 구현체»): the Elan carries repair cells through borrowed bodies
  'dsp.elan-implement': {
    kind: 'dsp.elan-implement', status: 'ready',
    describe: 'DSP Elan implements via a body (kit/elan-implement · graphs/policies/elan-implement.yaml): a LAND-REPAIR cell no hand pulled for unpulled_min → lease a tab main thread (seat assign POOL) → supervise new commits on the PR head → stalled (a turn or stall_min with 0 commits) → re-lease a capsule body (harness child = the conductor repair goal · subagent = a CLI child on the pace-ranked brain) → harvest PR · head · commits into the Elan ledger · a hand taking the cell wins (yield)',
  },
  'bottleneck-doctor.diagnose': {
    kind: 'bottleneck-doctor.diagnose', status: 'ready', step: 'observe',
    describe: 'Choose the first red stage, prescribe to its owner, and verify due episodes for COS',
  },
  // CORE4-COUNCIL-WHOLE-BOARD (0.4.18 P0 · 대표 12-17 03:1x): the core four (OP · COS · GUARDIAN · TC) read the same whole board before judging.
  'board.read': {
    kind: 'board.read', status: 'ready',
    describe: 'whole board read (src/coordination/board-live.ts liveBoardRead) — the organ\'s board card (board@1 share: contradictions · sub escalations · stage holds · board id) as its judgement input · a stale card starts one detached `eln fed board --write` (single flight) · never blocks the tick · fail-open',
  },
  'risk-report.respond': {
    kind: 'risk-report.respond', status: 'ready',
    describe: 'risk-phase report auto-answer (kit/risk-phase respond.ts) — an unanswered «위험 국면 상황 보고 요청» addressed to this seat in the active phase → one 3-line answer (KPI · 막힌 것 · 필요한 결정 · fallback 정상 운영/없음/없음) through the same door `eln risk report` uses (recordReport) · never answers another seat · fail-open (never blocks the tick)',
  },
  // ADMIN-STEWARD-LOOP (대표 11-30 10:5x «ADMIN 은 2번 — 루프 에이전트로»): a deadline ledger as ONE shared kind — the ledger location is an
  // instance setting (never the repo) · confirmed dates → D-30·D-7·D-1 preparation cards · unknown dates → a weekly question batch ·
  // every card is one mail to the L0 (src/loop-agent/v3/obligation-kind.ts ⊕ kit/obligation-ledger ⊕ graphs/policies/<pack>.yaml).
  'obligation-ledger.observe': {
    kind: 'obligation-ledger.observe', status: 'ready', step: 'observe',
    describe: 'deadline ledger (kit/obligation-ledger) — instance setting → ledger read only → confirmed due: one preparation card per rung (evidence paths ⊕ human steps in order) · past due: one check card · unknown due: one question batch per question_every_days · cards = mail to the L0 (pack card kind · never a mirrored kind) · ledger and documents never written',
    needsKpis: ['deadline_missed'],
    needsPolicies: ['subject_lost_ticks', ...OBLIGATION_POLICY_NAMES],
    acts: ['prep-card', 'overdue-card', 'questions'],
  },
  // BRD-LOOP-AGENT (대표 12-01 11:3x) — a coordinator seat as a loop: situation KPI ⊕ the declared rights table (kit/agent-rights).
  'rights-turn.observe': {
    kind: 'rights-turn.observe', status: 'ready', step: 'observe',
    describe: 'coordinator-grade loop (src/loop-agent/v3/rights-turn-kind.ts) — agent.yaml rights_turn: situation measure vs the card KPI target → one LLM turn picks commands from the rights table (graphs/policies/<file>#rights · kit/agent-rights: arg kinds · no shell · deny row = one L0 card) · the same table rides the voice · a live replaced tab (rights_turn.tab) = observe only · rights_turn.frame = flow ⊕ stock as two labelled fields · rights_turn.breach = flow miss → ≥ breach_commands_min commands (one retry → policy fallback row)',
    needsPolicies: ['subject_lost_ticks', 'turn_every_min', 'turn_commands_max', 'context_chars_max', 'breach_commands_min'],
    optionalPolicies: ['lever_ask_dsp_every_min', 'lever_ask_dsp_max_per_hour', 'situation_stale_min'],   // BRD-BREACH-COOLDOWN-NEXT-LEVER r1
    acts: ['rights-turn'],
  },
  // COORD-PROBE-30M (대표 12-05 08:43 · FEDERATION-HOMEOSTASIS §2): the diagnosis elan — every coordinator's seven vital signs ⊕ host infra hygiene
  // → grades · desired-state prescription rows for GUARDIAN · verify next cycle · owner cards · one COS digest (coord-homeostasis-kind.ts).
  'coord-homeostasis.observe': {
    kind: 'coord-homeostasis.observe', status: 'ready', step: 'observe',
    describe: 'federation homeostasis (kit/coord-homeostasis) — the light incremental loop dump ⊕ liaison map ⊕ situation ⊕ commitments ⊕ GUARDIAN pulse world rows → seven vital signs per coordinator ⊕ infra classes per host → healthy/degraded/sick/dead · prescriptions = desired-state rows for GUARDIAN (never mail) · next cycle verify → closed / escalated (OP) · owner card once per episode (cooldown · storm fold) · one COS digest · hourly fed snapshot line',
    needsKpis: ['coord_unhealthy'],
    needsPolicies: ['subject_lost_ticks'],
    acts: ['prescribe'],
  },
  // TRIGGER-STEWARD-MULTILANE (0.4.18 P0 · 대표 12-17 09:4x): lanes = trigger owners (liaison-map actors) · KPI 5 per lane → prescription rows
  // (trigger-steward-kind.ts ⊕ kit/trigger-steward ⊕ graphs/policies/trigger-steward.yaml).
  'trigger-steward.observe': {
    kind: 'trigger-steward.observe', status: 'ready', step: 'observe',
    describe: 'trigger steward (kit/trigger-steward) — registry rows ⊕ the last install-pass drift batch ⊕ liaison-map actors → lanes per owner · KPI 5 (declaration↔registry drift · retry-wait ratio ⊕ spike · exception · fire lag vs own cadence · owner gap) → prescription rows (reregister · declaration-fix · cause-card · reassign-owner) in its own home; bounded same-owner declaration drift repair through the registry update door',
    needsKpis: ['trigger_lanes_unhealthy'],
    needsPolicies: ['subject_lost_ticks'],
    acts: ['record'],
  },
  // MEMORY-STEWARD-LOOP (0.4.2 P0): out-of-turn sleep-time memory consolidation & canary recall verification across coordinator
  // seats (src/loop-agent/v3/memory-steward-kind.ts ⊕ kit/memory-steward ⊕ graphs/policies/<pack>.yaml).
  'memory-steward.observe': {
    kind: 'memory-steward.observe', status: 'ready', step: 'observe',
    describe: 'sleep-time memory consolidation (kit/memory-steward) — atomic per-seat lock (crash recovery) → lossless dedup (N→1) · superseded/expired invalidation & archival · cap-compliant MEMORY.md core block rewrite · rollback on write failure · canary recall verification',
    needsKpis: ['canary_recall_hit_rate', 'stale_cards'],
    needsPolicies: ['subject_lost_ticks', ...MEMORY_STEWARD_POLICY_NAMES],
    acts: ['consolidate', 'alert-card'],
  },
  // JUD-LOOP-REVIEW (대표 11-30 18:4x · 판정국 루프화 · REVIEW-1 탭 흡수): the land graph's review-required PRs → one review each inside the
  // review slot cap (ReviewSlotLedger) with the review-mix reviewer minus overloaded ones · triage = security-4 real defects bind, the
  // rest is rejected as over-strict · none left → one delta-waiver card to the L0 (src/loop-agent/v3/review-loop-kind.ts ⊕ kit/review-loop).
  'review-loop.observe': {
    kind: 'review-loop.observe', status: 'ready', step: 'observe',
    describe: 'review loop (kit/review-loop) — land graph review-required rows → reviews inside the slot cap · reviewer = review-mix (Terra:Claude ACP sticky by PR) minus overload_streak_max overloads → the other half → grok under cap → delta-waiver card to the L0 · triage: security-4 must → author · rest rejected (reason) ⊕ edge FU class · no result in no_result_min → stop ⊕ retry once → incident · GLM never',
    needsKpis: ['review_waiting'],
    needsPolicies: ['subject_lost_ticks', ...REVIEW_LOOP_POLICY_NAMES],
    acts: ['review', 'settle', 'slot-reclaim', 'waiver-card'],
  },
};
