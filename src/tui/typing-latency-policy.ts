// ELN-TUI-TYPING-LATENCY — thresholds for the TUI's reload and snapshot pacing (graphs/policies/tui-typing-latency.yaml).
// Fail-open: a missing or malformed file never stops the TUI; the defaults below equal the shipped YAML.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const TUI_TYPING_LATENCY_POLICY_FILE = join(import.meta.dir, '../../graphs/policies/tui-typing-latency.yaml');

export interface TuiTypingLatencyPolicy {
  readonly messageBlockReload: { readonly minGapMs: number; readonly costMultiplier: number };
  readonly displaySnapshot: { readonly settleDeferMs: number };
}

export const DEFAULT_TUI_TYPING_LATENCY_POLICY: TuiTypingLatencyPolicy = {
  messageBlockReload: { minGapMs: 500, costMultiplier: 2 },
  displaySnapshot: { settleDeferMs: 3000 },
};

function nonNegative(value: unknown, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== null && Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function parseTuiTypingLatencyPolicy(raw: unknown): TuiTypingLatencyPolicy {
  const root = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const reload = (root.message_block_reload ?? {}) as Record<string, unknown>;
  const snapshot = (root.display_snapshot ?? {}) as Record<string, unknown>;
  const d = DEFAULT_TUI_TYPING_LATENCY_POLICY;
  return {
    messageBlockReload: {
      minGapMs: nonNegative(reload.min_gap_ms, d.messageBlockReload.minGapMs),
      costMultiplier: nonNegative(reload.cost_multiplier, d.messageBlockReload.costMultiplier),
    },
    displaySnapshot: { settleDeferMs: nonNegative(snapshot.settle_defer_ms, d.displaySnapshot.settleDeferMs) },
  };
}

export function loadTuiTypingLatencyPolicy(file: string = TUI_TYPING_LATENCY_POLICY_FILE): TuiTypingLatencyPolicy {
  try { return parseTuiTypingLatencyPolicy(parseYaml(readFileSync(file, 'utf8'))); }
  catch { return DEFAULT_TUI_TYPING_LATENCY_POLICY; }
}

/** The wait before the next reload: measured from the previous reload's END, at least `minGapMs`, at least
 *  `costMultiplier ×` that reload's cost. */
export function reloadWaitMs(policy: TuiTypingLatencyPolicy, nowMs: number, lastEndMs: number, lastCostMs: number): number {
  const gap = Math.max(policy.messageBlockReload.minGapMs, lastCostMs * policy.messageBlockReload.costMultiplier);
  return Math.max(0, gap - (nowMs - lastEndMs));
}
