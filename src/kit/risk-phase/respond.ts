// RISK-REPORT-RESPONDERS (0.4.4 P1 · OP #282775 · after #42111 위험 국면 프로토콜): each of the seven sub-coordinator loop
// agents (DSP · GUARDIAN · TRAIN-MANAGER · JUDGE-BUTLER · REL · TC · BRD) answers COS's «위험 국면 상황 보고 요청» mail
// automatically, inside the 10-minute deadline (graphs/policies/risk-phase.yaml report.deadline_min) — never 무응답.
//
// S: the risk-phase tick (riskTick · ./index.ts) fans out ONE report-request mail per respondent; today nothing on the
//    RECEIVING side notices it — `voice: { mail: l0-only }` in the seven agent.yaml is parsed but never wired to behaviour
//    (agent-yaml.ts:772 is its only reader). C: every phase closes with 7 무응답 unless a human runs `eln risk report`
//    by hand inside 10 minutes. Q: one shared kind each agent.yaml mounts that answers its OWN address only, with a
//    structured 3-line fallback when the seat has nothing specific? A: this module — pure decision (`planRiskReportAnswer`)
//    ⊕ live glue (`liveRiskReportRespond`) that calls `recordReport` (the same door `eln risk report` uses), reusing
//    `liveRiskPolicy` / `readRiskRows` / `foldPhases` exactly as they exist. No new mail primitive, no per-agent TS.
//
// Pure: no fs, no clock, no process. The live glue is the only effectful part (mirrors recordReport in ./live.ts).
import { foldPhases, type RiskPolicy, type RiskRow } from './index.js';

/** DSP-RENAME / RISK-PHASE-ADDRESS-GAP (HAND-31 12-03): the risk-phase policy's `report.respondents` names mail
 *  addresses that do NOT always equal the owning agent.yaml's `identity.address` — REL has no seat of its own
 *  (src/kit/mail-door/addresses.yaml: "REL 자리는 없다" · automation → RELEASE-ROCKET) and TC-SUPER-AGENT's own
 *  address is TC-SUPER-AGENT, not the human coordinator seat TC the policy actually names. `recordReport`'s only
 *  check is `policy.report.respondents.includes(from)` (a literal string), so the address passed to the pure
 *  function below must match the POLICY's literal respondent string, not necessarily the mounting agent's own
 *  `identity.address`. This table is the one place that seam is bridged — see the deviation note in the PR body. */
export const RISK_REPORT_OWN_ADDRESS: Readonly<Record<string, string>> = {
  dsp: 'DSP',
  guardian: 'GUARDIAN',
  'train-manager': 'TRAIN-MANAGER',
  'judge-butler': 'JUDGE-BUTLER',
  'release-rocket': 'REL', // RISK-PHASE-ADDRESS-GAP: policy names REL · this agent's own identity.address is RELEASE-ROCKET
  'tc-super-agent': 'TC', // RISK-PHASE-ADDRESS-GAP: policy names TC · this agent's own identity.address is TC-SUPER-AGENT
  brd: 'BRD',
};

const FALLBACK_KPI = '정상 운영';
const FALLBACK_LINE = '없음';

export interface RespondInput {
  readonly policy: RiskPolicy;
  readonly rows: readonly RiskRow[];
  /** This seat's own mail address — explicit, never inferred, so the plan is unit-testable per seat (RISK-REPORT-RESPONDERS §5). */
  readonly ownAddress: string;
  /** A cheap-to-read KPI line for this seat (its own primary KPI name+value) · null = none readily available → fallback. */
  readonly kpiLine?: string | null;
  /** An open ✋ naming this seat, rendered as one line for «막힌 것» · null = none → «없음». */
  readonly openHandNote?: string | null;
}

export interface RespondPlan {
  readonly act: boolean;
  readonly phase: string | null;
  readonly kpi: string;
  readonly blocked: string;
  readonly decision: string;
  readonly why: string;
}

const NOOP = (why: string, phase: string | null = null): RespondPlan => ({ act: false, phase, kpi: '', blocked: '', decision: '', why });

/**
 * Decide whether this seat owes an unanswered risk-phase report in the active phase, and if so, with what 3-line
 * body (RISK-REPORT-RESPONDERS). Never answers on behalf of another seat — `ownAddress` is the only identity this
 * function trusts. Pure: no fs, no clock (the caller's `rows` are already a snapshot).
 */
export function planRiskReportAnswer(input: RespondInput): RespondPlan {
  const { policy, rows, ownAddress } = input;
  if (!policy.report.respondents.includes(ownAddress)) return NOOP(`${ownAddress} is not a report respondent`);
  const { active } = foldPhases(rows);
  if (!active) return NOOP('위험 국면 없음');
  if (!active.requested) return NOOP('보고 요청 전', active.id);
  if (active.reports[ownAddress]) return NOOP('이미 답함', active.id);
  const kpi = input.kpiLine?.trim() || FALLBACK_KPI;
  const blocked = input.openHandNote?.trim() || FALLBACK_LINE;
  const decision = FALLBACK_LINE;
  return { act: true, phase: active.id, kpi, blocked, decision, why: `보고 요청 답 (${active.id})` };
}
