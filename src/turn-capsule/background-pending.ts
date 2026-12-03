/**
 * CAPSULE-DONE-WAKES-HAND — «does this TUI still host background work whose completion must come back to it?»
 *
 * The Next TUI (src/tui/entry.ts) knows its running capsules (capsule-progress frames · background jobs); the H9 idle
 * self-restart (src/pty-shell/tui-run-state.ts · wired from src/capture/tui-self-report.ts) lives in another module tree.
 * One probe slot joins them: a re-exec while a capsule runs orphans the chat child that will report it (gcp3 12-03
 * 08:43–09:00Z — five hands idle after their capsules finished into a stderr nobody read).
 * No probe registered = false (nothing known to wait for — the restart judgement is unchanged).
 */
let probe: (() => boolean) | null = null;

/** Register the TUI's probe; returns the unregister (only clears its own registration). */
export function setBackgroundPendingProbe(next: () => boolean): () => void {
  probe = next;
  return () => { if (probe === next) probe = null; };
}

export function backgroundPending(): boolean {
  try { return probe?.() === true; } catch { return false; }
}
