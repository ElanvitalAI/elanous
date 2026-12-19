/** Shared by the Next TUI slash handler and its simulation. */
export function handleGoalClearSlash(
  args: readonly string[], lines: string[], drive: { passive: boolean; banner?: string | null },
  autopilot: { set: (input: { goalDone: true; kind: 'autopilot'; outcome: 'dropped'; reason: string }, source: 'slash') => { text: string } } | null | undefined,
  refresh: () => void,
): void {
  if (args.length !== 1 || args[0] !== 'clear') { lines.push('usage: /goal clear'); return; }
  if (drive.passive) { lines.push(`🎯 goal unavailable in a passive tab — ${drive.banner ?? ''}`); return; }
  if (!autopilot) { lines.push('🎯 goal controller not ready'); return; }
  lines.push(autopilot.set({ goalDone: true, kind: 'autopilot', outcome: 'dropped', reason: 'cleared by user' }, 'slash').text);
  refresh();
}
