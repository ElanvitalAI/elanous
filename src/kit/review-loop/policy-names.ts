// kit/review-loop — the policy NAMES it reads (a leaf module: the node-kind table imports it without the kit's readers).
// The numbers live only in the instance agent.yaml `policies:` block; lint refuses an instance that lacks one of these.
export const REVIEW_LOOP_POLICY_NAMES: readonly string[] = ['overload_streak_max', 'overload_cool_min', 'swap_no_start_min', 'no_result_min', 'retry_max', 'retry_expire_min', 'same_head_run_max', 'stall_max_per_head', 'production_window_min', 'review_waiting_max', 'train_request_max_age_min', 'priority_p0_first', 'priority_train_asks_first'];
