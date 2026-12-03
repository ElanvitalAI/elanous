// kit/memory-steward — the policy NAMES it reads (a leaf module: the node-kind table imports it without the kit's readers).
// The numbers live only in the instance agent.yaml `policies:` block; lint refuses an instance that lacks one of these.
export const MEMORY_STEWARD_POLICY_NAMES: readonly string[] = [
  'canary_recall_hit_rate_min',
  'stale_cards_max',
  'core_block_max_lines',
  'core_block_max_bytes',
  'lock_stale_sec',
  'max_card_bytes',
  'max_seats_per_tick',
  'dedup_similarity_floor',
  'series_keep_latest',
];
