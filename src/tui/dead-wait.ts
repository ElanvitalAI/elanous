/**
 * CAPSULE-DONE-WAKES-HAND guard — a seat turn that ended «waiting for X» with no wake source left.
 *
 * Structural, not wording: the capsules this session started (capsule-progress frames) are the wake sources. When the
 * chat child that hosts them exits, the ones still running lose their live frame — they are «orphaned». If neither a
 * replayed completion (orphan-completion-watch) nor any other turn arrives within `dead_wait.after_min`
 * (graphs/policies/capsule-wake.yaml), the seat header shows the policy's literal marker. graphs/policies/hand-stall.yaml
 * `screen_hints` reads that literal, so run-doctor's stall ladder sees the hand (retarget → card → OP) instead of an
 * «idle, no work» hand nobody acts on.
 *
 * Not covered here (on purpose): a TUI re-exec forgets this in-memory set — the persisted-queue watch is that path's
 * wake source.
 */
export interface DeadWaitTracker {
  /** A capsule of the current chat child started or reported progress. */
  progress(capsuleId: string): void;
  /** Its completion reached this TUI (live frame or replay). */
  done(capsuleId: string): void;
  /** A chat child exited with these of its capsules still running: they are orphaned now (only these — a newer child's
   *  capsules stay live). Returns how many were live here. */
  childExited(capsuleIds: readonly string[]): number;
  /** Any turn opened: the seat is no longer parked on a dead wait (the turn's drain carries whatever was persisted). */
  turnStarted(): void;
  /** Capsules of the live child still running (the H9 restart waits for these). */
  running(): number;
  /** The header marker, or null. */
  marker(state: { readonly seat: boolean; readonly busy: boolean }): string | null;
}

export function createDeadWaitTracker(policy: { readonly deadWaitMs: number; readonly deadWaitMarker: string }, now: () => number = Date.now): DeadWaitTracker {
  const live = new Set<string>();
  const orphaned = new Map<string, number>();
  return {
    progress(capsuleId) { if (!orphaned.has(capsuleId)) live.add(capsuleId); },
    done(capsuleId) { live.delete(capsuleId); orphaned.delete(capsuleId); },
    childExited(capsuleIds) {
      const at = now();
      let count = 0;
      for (const capsuleId of capsuleIds) {
        if (!live.delete(capsuleId)) continue;
        orphaned.set(capsuleId, at);
        count++;
      }
      return count;
    },
    turnStarted() { orphaned.clear(); },
    running() { return live.size; },
    marker({ seat, busy }) {
      if (!seat || busy || orphaned.size === 0) return null;
      const oldest = Math.min(...orphaned.values());
      return now() - oldest >= policy.deadWaitMs ? policy.deadWaitMarker : null;
    },
  };
}

/** JUD #42260 must ① — the dead-wait marker shows whether or not the seat mail header exists (run-doctor reads it). */
export function seatHeadlineWithDeadWait(base: string | null, marker: string | null): string | null {
  if (!marker) return base;
  return base ? `${marker} · ${base}` : marker;
}

/**
 * The Next TUI's two header rows (title · seat line) — the ONE place entry.ts builds them, so the dead-wait marker cannot
 * be gated on a non-empty seat header by any render path (JUD #42260 must ① · re-review). An empty seat line with no
 * marker keeps the rule row.
 */
export function nextTuiHeaderRows(input: {
  readonly title: string;
  readonly seatHeadline: string | null;
  readonly deadWaitMarker: string | null;
  readonly columns: number;
  readonly fit: (text: string, columns: number) => string;
}): string[] {
  const seat = seatHeadlineWithDeadWait(input.seatHeadline, input.deadWaitMarker);
  return [input.fit(input.title, input.columns), seat ? input.fit(seat, input.columns) : '─'.repeat(Math.max(0, input.columns))];
}
