// kit/obligation-ledger — the policy NAMES it reads (a leaf module: the node-kind table imports it without the kit's readers).
// The numbers live only in the instance agent.yaml `policies:` block; lint refuses an instance that lacks one of these.
export const OBLIGATION_POLICY_NAMES: readonly string[] = ['rung_far_days', 'rung_mid_days', 'rung_near_days', 'question_every_days', 'day_offset_min',
  'd7_ready_min_pct', 'deadline_missed_max'];
