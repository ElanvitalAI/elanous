// CHANNEL-SLACK — the Slack channel's numbers. They live only in graphs/policies/slack-channel.yaml; this module reads
// them once and refuses a malformed file loudly instead of inventing a second definition.
import policy from '../../graphs/policies/slack-channel.yaml';

export interface SlackPolicy {
  readonly editIntervalMs: number;
  readonly inlineMaxChars: number;
  readonly dedupeIds: number;
  readonly rateLimit: { readonly defaultWaitS: number; readonly maxWaitS: number; readonly retries: number };
  readonly reconnectBackoffMs: readonly number[];
  readonly decisionCardTickMs: number;
  readonly pairingWaitMs: number;
}

const positive = (value: unknown, key: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`graphs/policies/slack-channel.yaml: ${key} must be a positive number`);
  return value;
};

/** Pure: validate the parsed policy document. */
export function parseSlackPolicy(raw: unknown): SlackPolicy {
  const doc = (raw ?? {}) as Record<string, unknown>;
  const rl = (doc.rate_limit ?? {}) as Record<string, unknown>;
  const backoff = Array.isArray(doc.reconnect_backoff_ms) ? doc.reconnect_backoff_ms : [];
  if (backoff.length === 0) throw new Error('graphs/policies/slack-channel.yaml: reconnect_backoff_ms must list at least one wait');
  return {
    editIntervalMs: positive(doc.edit_interval_ms, 'edit_interval_ms'),
    inlineMaxChars: positive(doc.inline_max_chars, 'inline_max_chars'),
    dedupeIds: positive(doc.dedupe_ids, 'dedupe_ids'),
    rateLimit: {
      defaultWaitS: positive(rl.default_wait_s, 'rate_limit.default_wait_s'),
      maxWaitS: positive(rl.max_wait_s, 'rate_limit.max_wait_s'),
      retries: positive(rl.retries, 'rate_limit.retries'),
    },
    reconnectBackoffMs: backoff.map((v, i) => positive(v, `reconnect_backoff_ms[${i}]`)),
    decisionCardTickMs: positive(doc.decision_card_tick_ms, 'decision_card_tick_ms'),
    pairingWaitMs: positive(doc.pairing_wait_ms, 'pairing_wait_ms'),
  };
}

export const SLACK_POLICY: SlackPolicy = parseSlackPolicy(policy);
