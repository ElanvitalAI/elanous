import raw from '../../graphs/policies/terminal-team.yaml';

export const TEAM_POLICY = raw as { readonly offered: boolean; readonly terminals_on: readonly NodeJS.Platform[]; readonly max_opened: number; readonly max_helpers: number; readonly min_free_memory_gb: number; readonly max_handoffs: number; readonly member_minutes: number;
  readonly look_every_ms: number; readonly retry_line_ms: number; readonly person_used_s: number; readonly keep_screen_days: number; readonly max_order_chars: number };
