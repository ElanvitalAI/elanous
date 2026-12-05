// LOOP-AGENT v3 YAML — what this install can execute (LOOP-AGENT-V3-YAML · 대표 11-27 «그래프러너 v2 처럼 yaml 로 정의»).
// An agent.yaml's manifest.requires is checked against THIS table: a node kind, kit or executor that is not here is a loud
// refusal (lint exit 1 · runtime refuses the agent and reports to its L0), never a silent skip.
//
// Node kinds are the graph-runner-v2 vocabulary for a loop agent's body. A «body» kind binds an existing TS body (the body
// code is not rewritten — the kind is its name in YAML); `needsKpis` are the KPI names the bound body judges, so a missing
// KPI in the YAML is a lint error instead of an undefined threshold at tick time. «hook» kinds are the v3 smartness slots
// (reflection · plan · learn-to-knowhow): accepted only as `optional: true` nodes until an executor version runs them.

import { FLEET_POLICY_NAMES } from '../../kit/fleet-audit/policy-names.js';
import { CANARY_POLICY_NAMES } from '../../kit/canary/policy-names.js';
import { TAB_LLM_POLICY_NAMES, TAB_POLICY_NAMES } from '../../kit/tab-health/index.js';
import { TA_LAND_POLICY_NAMES } from '../../kit/ta-land/index.js';
import { ORG_CHANGE_POLICY_NAMES } from '../../kit/org-change/index.js';
import { OBLIGATION_POLICY_NAMES } from '../../kit/obligation-ledger/policy-names.js';
import { MEMORY_STEWARD_POLICY_NAMES } from '../../kit/memory-steward/policy-names.js';
import { REVIEW_LOOP_POLICY_NAMES } from '../../kit/review-loop/policy-names.js';

/** Policies each v3 hook node reads (LOOP-AGENT-V3-SMART) — lint refuses an agent.yaml with the hook but not the policy. */
export const HOOK_POLICIES = {
  reflect: ['act_grace_min', 'lesson_repeat_min', 'reflect_window_min'],
  plan: ['plan_ambiguity_margin', 'unacted_penalty', 'plan_llm_per_hour'],
  'learn-knowhow': ['lesson_cap', 'knowhow_promote_min', 'knowhow_cap'],
  // LOOP-AGENT-V3-SMART-2: periodic retro (journal ⊕ KPI window → what worked · what failed and why · one change to try)
  retro: ['retro_every_h'],
} as const;

/** The executor this install runs (`manifest.requires.executor` must name the same major). */
export const EXECUTOR = { name: 'loop-agent', major: 3, minor: 2 } as const; // 3.2 = retro hook ⊕ soul block ⊕ shell plan (LOOP-AGENT-V3-SMART-2)
export const EXECUTOR_TAG = `${EXECUTOR.name}@${EXECUTOR.major}.${EXECUTOR.minor}`;

/** Kits installed with this executor (src/kit/<name>). bus-post = CONTEXT-BUS-FEDERATION ③; receipt/host-pick/reap/mail-route/trigger-lock/secret-lease = KIT-AS-NODE-KIND. */
export const INSTALLED_KITS: readonly string[] = [
  'kpi', 'bus-post', 'fleet-audit', 'loop-scale-out',
  'receipt', 'host-pick', 'reap', 'mail-route', 'trigger-lock', 'secret-lease', 'phase-guard', 'brain-supply',
];

export type NodeKindStatus = 'ready' | 'hook';
export interface NodeKindDef {
  readonly kind: string;
  readonly status: NodeKindStatus;
  readonly describe: string;
  /** KPI names the bound body judges — each must be declared under `kpis:`. */
  readonly needsKpis?: readonly string[];
  /** Policy names the bound body reads besides KPI targets. */
  readonly needsPolicies?: readonly string[];
  /** v2-shell step this kind runs (src/loop-agent/runtime.ts TICK_STEPS) — absent for non-shell kinds. */
  readonly step?: 'observe' | 'act' | 'learn' | 'judge' | 'finish';
  /** SUPERVISORS-EXECUTE-NOT-PROPOSE: the acts a bespoke body runs itself (agent.yaml `authority.executes` / `undo` may name them). */
  readonly acts?: readonly string[];
}

/** The policies each supervisor body reads through `pv()` (src/loop-agent/bodies/<id>.ts) — an agent.yaml must declare them. */
export const SUPERVISOR_BODY_POLICIES: Readonly<Record<string, readonly string[]>> = {
  'run-supervisor': ['pregate_zombie_min', 'stale_record_min', 'run_stall_min', 'run_zombie_min', 'run_window_h'],
  'run-doctor': ['window_h', 'settle_min', 'retry_max_age_h', 'loop_exception_min', 'rail_window_min', 'loop_normalize_attempts', 'loop_case_sla_min'],
  autopsy: ['window_h', 'classify_batch', 'cell_repeat', 'cell_window_days', 'cells_per_day', 'hands_per_land_max'],
  macrophage: ['recent_reap_min', 'stale_worktree_days', 'stale_stash_days', 'oneshot_grace_h'],
  'watchers-check': ['recent_min'],
  'silence-watch': ['sla_min', 'sla_min_op', 'lookback_h', 'page_rows', 'pages_max', 'notice_close_max'],
  'train-manager': ['churn_window_min'],
  'release-rocket': ['grace_min', 'waiver_window_min'],
  dsp: ['claim_start_min', 'idle_floor_hands', 'idle_floor_min'],
  'fed-analyst': ['window_min', 'publish_slack_min', 'prose_llm_per_tick', 'op_inbound_per_h_max', 'machine_ratio_max_pct', 'edge_min_requests', 'edge_answer_min_pct',
    'dormant_edges_max', 'hand_to_tc_per_h_max', 'coord_eigen_max_pct', 'hand_stale_min', 'lands_per_h_min', 'greens_per_h_min', 'recheck_min'],
};

/** CODE-BODY-TO-KIND: the shared kinds a sub (agent.yaml `subs[].kind`) runs on → the params block named after the kind. A sub's
 *  flavour is that block (YAML); the kind's code is one per install, reused by every agent that declares it. */
export const SUB_KINDS: Readonly<Record<string, string>> = { 'kpi-rollup': 'kpi_rollup', 'resource-check': 'resource_check', 'state-converge': 'state_converge', fire: 'fire' };

export const NODE_KINDS: Readonly<Record<string, NodeKindDef>> = {
  gate: { kind: 'gate', status: 'ready', describe: 'graph-runner v2 terminal / join node (no work)' },
  'worker-watch.observe': { kind: 'worker-watch.observe', status: 'ready', describe: 'shared workers target census observer and rights-gated contract doors' },
  'loop-scale-out.ready': { kind: 'loop-scale-out.ready', status: 'ready', describe: 'Route aged queue work to scale-out or wait; retain recovery of outstanding leases' },
  // ── sub kinds (CODE-BODY-TO-KIND) — run inside the body node that spawns the sub (the guardian pulse) ──
  'kpi-rollup': { kind: 'kpi-rollup', status: 'ready', describe: 'sub kind — a read of other agents\' own KPI ticks ⊕ case ledgers → one KPI line naming who owns each breach (src/kit/kpi/rollup.ts · params kpi_rollup:)' },
  'state-converge': { kind: 'state-converge', status: 'ready', describe: 'sub kind — desired state ⊕ deny-list rights profile from the plugin YAML: sense → expect → fix (backup · ledger · re-sense) on self and federation hosts (src/loop-agent/v3/state-converge.ts · params state_converge:)' },
  // GUARDIAN-TO-ELAN (대표 12-03): signals accumulate → threshold → judge (pick from the declared table) → action ladder
  fire: { kind: 'fire', status: 'ready', describe: 'sub kind — declared inputs integrate into per-(region,key) potentials (half-life · threshold · refractory) → a fire classifies its cause, runs rung 1 at once, checks recovery and climbs the ladder · the brain grade only picks from the table (src/kit/fire · params fire:)' },
  'resource-check': { kind: 'resource-check', status: 'ready', describe: 'sub kind — rows ⊕ normal_if ⊕ normalize act / cards / run steps (action ports) ⊕ KPI line, all from params resource_check: (src/loop-agent/v3/resource-check.ts)' },
  // CODE-BODY-TO-KIND: an agent whose body is the land graph (land-steward is one instance) — lane order = the package's
  // policies.yaml · metrics = src/land-graph/metrics.ts · the voice is the next node (kpi-voice). lands_per_hour = slot advice.
  'land-graph.tick': {
    kind: 'land-graph.tick', status: 'ready',
    describe: 'land graph body tick — policy-pack lane order · the agent as terminal owner · finisher · cell link · land metrics (src/loop-agent/v3/land-graph-kind.ts)',
    needsKpis: ['lands_per_hour'],
  },
  // CODE-BODY-TO-KIND: metrics → agent.yaml KPI breaches (kpis[].from · key · breach) → one line per key per window ·
  // the plan (when declared) picks line · L0 card (voice.l0_card) · quiet (src/loop-agent/v3/kpi-voice.ts).
  'kpi-voice': {
    kind: 'kpi-voice', status: 'ready',
    describe: 'body metrics → KPI breaches (kpis[].from vs target · kpis[].breach text) → one channel line per breach key per breach_line_every_min (voice.line) · plan: line · L0 card (voice.l0_card) · quiet',
    needsPolicies: ['breach_line_every_min'],
  },
  // ── v2 supervisors on the generic shell (YAML-SUPERVISORS-DEF): the tick is a graph of these steps (src/loop-agent/runtime.ts
  //    TICK_STEPS). `<id>.observe` binds that agent's body (src/loop-agent/bodies/<id>.ts) and names the policies it reads.
  ...Object.fromEntries(Object.entries(SUPERVISOR_BODY_POLICIES).map(([id, pol]) => [`${id}.observe`, {
    kind: `${id}.observe`, status: 'ready' as const, step: 'observe' as const,
    describe: `observe the ${id} subject (src/loop-agent/bodies/<id>.ts · dsp → hand-steward.ts) · KPI vs target → ok | breach | unknown | off | error`,
    needsPolicies: ['subject_lost_ticks', ...pol],
  }])),
  'loop-agent.act': { kind: 'loop-agent.act', status: 'ready', step: 'act', describe: 'plan → run reversible actions inside the card rights (max per tick · cooldown)', needsPolicies: ['max_per_tick', 'cooldown_min'] },
  'loop-agent.learn': { kind: 'loop-agent.learn', status: 'ready', step: 'learn', describe: 'repeated outcome pattern → candidate lesson (L0 silence promotes) · lesson decay/cap' },
  'loop-agent.judge': { kind: 'loop-agent.judge', status: 'ready', step: 'judge', describe: 'KPI breach new / ongoing / recovered → one channel line · L0 card after escalate_after_min', needsPolicies: ['escalate_after_min'] },
  'loop-agent.finish': { kind: 'loop-agent.finish', status: 'ready', step: 'finish', describe: 'state · tick case · heartbeat (loop:<id>)', needsPolicies: ['heartbeat_every_min'] },
  // GUARDIAN-V3-SMART: the guardian's thin body (src/guardian-agent/pulse.ts runResidentPulse · LLM 0) — every number it and
  // its seven subs read comes from the agent.yaml policies (src/guardian-agent/def.ts gp()); the subs are `subs:` (spawned
  // per event / cadence inside this node, never resident).
  'guardian.pulse': {
    kind: 'guardian.pulse', status: 'ready',
    describe: 'guardian thin body pulse (src/guardian-agent/pulse.ts runResidentPulse) — world aggregate · sub spawns (subs:) · detector ladders (kit/case-ledger) · final route',
    needsKpis: ['host_load_per_cpu', 'orphans_over_2h', 'unnormalized_cases'],
    // the body's own reads (gp()) — the sub windows (reattach · fuel · key cards) are $policies refs in subs[].resource_check
    needsPolicies: ['scale_ratio', 'scale_headroom', 'idle_hand_scale_down_h', 'proposal_every_min', 'digest_every_min', 'dead_after_cadences', 'reattach_after_min',
      'event_respawn_min', 'key_stale_days'],
  },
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
    describe: 'coordinator-grade loop (src/loop-agent/v3/rights-turn-kind.ts) — agent.yaml rights_turn: situation measure vs the card KPI target → one LLM turn picks commands from the rights table (graphs/policies/<file>#rights · kit/agent-rights: arg kinds · no shell · deny row = one L0 card) · the same table rides the voice · a live replaced tab (rights_turn.tab) = observe only',
    needsPolicies: ['subject_lost_ticks', 'turn_every_min', 'turn_commands_max', 'context_chars_max'],
    acts: ['rights-turn'],
  },
  // MEMORY-STEWARD-LOOP (0.4.2 P0): out-of-turn sleep-time memory consolidation & canary recall verification across coordinator
  // seats (src/loop-agent/v3/memory-steward-kind.ts ⊕ kit/memory-steward ⊕ graphs/policies/<pack>.yaml).
  // COORD-PROBE-30M (대표 12-05 08:43 · FEDERATION-HOMEOSTASIS §2): the diagnosis elan — every coordinator's seven vital signs ⊕ host infra hygiene
  // → grades · desired-state prescription rows for GUARDIAN · verify next cycle · owner cards · one COS digest (coord-homeostasis-kind.ts).
  'coord-homeostasis.observe': {
    kind: 'coord-homeostasis.observe', status: 'ready', step: 'observe',
    describe: 'federation homeostasis (kit/coord-homeostasis) — the light incremental loop dump ⊕ liaison map ⊕ situation ⊕ commitments ⊕ GUARDIAN pulse world rows → seven vital signs per coordinator ⊕ infra classes per host → healthy/degraded/sick/dead · prescriptions = desired-state rows for GUARDIAN (never mail) · next cycle verify → closed / escalated (OP) · owner card once per episode (cooldown · storm fold) · one COS digest · hourly fed snapshot line',
    needsKpis: ['coord_unhealthy'],
    needsPolicies: ['subject_lost_ticks'],
    acts: ['prescribe'],
  },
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
    acts: ['review', 'settle', 'waiver-card'],
  },
  'judge-butler.tick': {
    kind: 'judge-butler.tick', status: 'ready',
    describe: 'judge-butler body tick + voice (src/judge-butler/agent.ts wakeButler) — goal numbers still read from goal.yaml (cards.ts)',
    needsKpis: ['greens_per_hour', 'judge_queue_median_wait', 'frozen_hands', 'hand_answer_sla'],
    // sign-green (judgeCell ⊕ criterion kit · never security-4 / JUD verdict / a HOLD naming the cell) · its undo = JUD's veto
    // (set back → lesson · no re-sign on the same evidence) · run-evidence / run-sim write only test-universe receipts
    acts: ['sign-green', 'veto', 'run-evidence', 'run-sim', 'expire-holds'],
  },
  // CONTEXT-BUS-FEDERATION ③ — the guardian's own body (src/guardian-agent/body.ts guardianTick · run by graphs/triggers/guardian.yaml).
  'guardian.tick': {
    kind: 'guardian.tick', status: 'ready',
    describe: 'guardian body tick (src/guardian-agent/body.ts) — reap · route · hand-scale proposals · 30-min status (its numbers still live in the body; agent.yaml carries its KPIs and the bus-post opt-in)',
    needsKpis: ['host_load_per_cpu', 'orphan_test_universe_age'],
  },
  // CONTEXT-BUS-FEDERATION ③ (kit/bus-post · src/kit/bus-post/index.ts): the agent's notice mail (agent.yaml `bus.notices`,
  // kinds info|status only) becomes one `status` item in its L0's bus space when the L0 reads the bus; otherwise — and when
  // the bus write fails — the mail port unchanged. A fail-open slot around the mail port, so `optional: true` like a hook.
  'bus-post': { kind: 'bus-post', status: 'hook', describe: 'notices → L0 bus space as status (reader-gated · mail fallback once · requests stay mail)', needsPolicies: ['bus_reader_window_h'] },
  // LOOP-AGENT-V3-SMART (executor 3.1 runs them · src/loop-agent/v3/smart.ts): still `optional: true` only — a hook is a
  // fail-open slot around the body, never a node the body's outcome depends on.
  reflect: { kind: 'reflect', status: 'hook', describe: 'v3 reflect — resolve past actions (receiver acted? KPI moved?) · «N unacted in a row» patterns', needsPolicies: [...HOOK_POLICIES.reflect] },
  plan: { kind: 'plan', status: 'hook', describe: 'v3 plan — YAML default unless a lesson says it does not work · score actions by KPI gap × act rate − cost · LLM node only when ambiguous', needsPolicies: [...HOOK_POLICIES.plan] },
  'learn-knowhow': { kind: 'learn-knowhow', status: 'hook', describe: 'v3 learn — one lesson per pattern (dedupe · cap) → knowhow card after N windows (cap · marker dedupe)', needsPolicies: [...HOOK_POLICIES['learn-knowhow']] },
  retro: { kind: 'retro', status: 'hook', describe: 'v3 retro — every retro_every_h (and `eln loop agent <id> retro`): journal ⊕ KPI window → what worked · what failed and why · one change to try (memory · the voice quotes it)', needsPolicies: [...HOOK_POLICIES.retro] },
  // LOOP-AGENT-SCALE-OUT: shared horizontal scale-out executor (kit/loop-scale-out) — one agent plans/dispatches, leased worker
  // capsules run heavy items via WorkerRegistryStore (one writer per shard key · host slot cap · guardian budget gate · scale to 0).
  // GATE-DESK 2b (LOOP-AGENT-V4-FANOUT · 내부 문서 `GATE-INTAKE` §6): the desk agent's main tick — demand → scale request rows
  // only (kit/gate-desk capacity.ts planScale · hysteresis numbers = graphs/policies/job-kinds.yaml capacity:) · the guardian pulse answers.
  'gate-desk.scale': {
    kind: 'gate-desk.scale', status: 'ready',
    describe: 'gate desk scale tick (kit/gate-desk capacity.ts) — per lane need = ceil(Σ queued × est / target) − room − running · over 3 min → scale-up request (≤ step) · empty 20 min ⊕ lease ≥ 30 min → scale-down · lane cooldown · never leases or runs',
    needsKpis: ['lanes_over_target'],
    needsPolicies: ['tick_budget_sec', 'scale_slots_max'],
    acts: ['scale-request'],
  },
  'loop-scale-out.dispatch': {
    kind: 'loop-scale-out.dispatch', status: 'ready',
    describe: 'shared horizontal scale-out dispatcher (kit/loop-scale-out · agent.yaml scale:) — queue-age sizing · WorkerRegistryStore atomic lease & generation fence · els tab projection · host slot & guardian budget caps · dead-capsule reassignment · scale-down to 0',
  },
  // SHADOW-AGREEMENT-OBSERVE (0.4.3 · TC 그림자 일치율 실가동): shared generic shadow-agreement observer — reads canonical actual
  // coordinator decisions (seat-mail · land-ledger · repair-lane), runs coordinator-tier shadow prediction, evaluates agreement
  // via evaluateShadowAgreement, appends shadow-agreement.jsonl and writes atomic shadow-agreement.json for kpis[].from.
  // LOOP-AGENT-V5-TASK-MODE (Elan): the body of a `mode: task` template — one Elan life (wake · world guide · sanitize ⊕ secret lease ·
  // recall · supervise ticks over the fleet capsule ladder · done-when · collect · cleanse · hibernate ⊕ learn · warm reuse).
  'elan.life': {
    kind: 'elan.life', status: 'ready',
    describe: 'Elan life (src/loop-agent/v5/elan-life.ts) — world guide → sanitize ⊕ secret lease → recall (memory device ⊕ domain pack) → budgeted supervise ticks over the fleet capsule ladder → done-when → collect → cleanse receipt → hibernate (lessons → template memory ⊕ pack growth) · self-destruct on budget / repeated failure',
  },
  'shadow-agreement.observe': {
    kind: 'shadow-agreement.observe', status: 'ready',
    describe: 'shared shadow-agreement observer (src/loop-agent/v3/shadow-agreement-observe.ts · agent.yaml shadow_agreement:) — canonical actual decision sources (seat-mail · land-ledger · repair-lane) → coordinator-tier shadow prediction → evaluateShadowAgreement → shadow-agreement.jsonl + shadow-agreement.json KPI file',
  },
};

export const nodeKind = (kind: string): NodeKindDef | null => (Object.hasOwn(NODE_KINDS, kind) ? NODE_KINDS[kind]! : null);
