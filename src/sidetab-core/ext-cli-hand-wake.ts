// EXT-CLI-HAND-NO-WAKE (0.4.5):
// External CLI hand tabs (codex · claude · agy) stop at their prompt when a
// turn ends. eln seats already continue through seat-autowake; these tabs do
// not. This module is the pure decision: when the tab is idle at its prompt
// and mail or work is pending, type the next line within five minutes.
// A synthetic event world drives the clock. No live PTY is opened here.

export const EXT_CLI_HAND_AGENTS = ['codex', 'claude', 'agy'] as const;
export type ExtCliHandAgent = (typeof EXT_CLI_HAND_AGENTS)[number];

export interface ExtCliHandTab {
  id: string;
  agent: ExtCliHandAgent;
  /** Turn finished and the input prompt is on screen. */
  promptIdle: boolean;
  /** Unread mail or a READY work line is waiting. */
  pending: boolean;
  /** ms since the prompt became idle. 0 = just returned. */
  idleMs: number;
}

export type ExtCliHandWakeDecision =
  | { action: 'type-next-line'; tabId: string; agent: ExtCliHandAgent; line: string; withinMs: number }
  | { action: 'hold'; tabId: string; reason: 'not-idle' | 'nothing-pending' | 'past-bound' };

export function isExtCliHandAgent(agent: string): agent is ExtCliHandAgent {
  return (EXT_CLI_HAND_AGENTS as readonly string[]).includes(agent);
}

/** The line typed into the idle CLI so pull continues. */
export function extCliHandWakeLine(agent: ExtCliHandAgent): string {
  return `[자동 재개] ${agent} 손 — 우편·일감이 있으면 이어서 처리`;
}

/**
 * One idle external-CLI tab. Types the next line only when the prompt is up,
 * work is pending, and the idle time is still inside the five-minute bound.
 */
export function decideExtCliHandWake(tab: ExtCliHandTab, boundMs = 5 * 60 * 1000): ExtCliHandWakeDecision { // Source: #42106 — five-minute idle bound in the cell done-when.
  if (!tab.promptIdle) return { action: 'hold', tabId: tab.id, reason: 'not-idle' };
  if (!tab.pending) return { action: 'hold', tabId: tab.id, reason: 'nothing-pending' };
  if (tab.idleMs < 0 || tab.idleMs > boundMs) return { action: 'hold', tabId: tab.id, reason: 'past-bound' };
  return {
    action: 'type-next-line',
    tabId: tab.id,
    agent: tab.agent,
    line: extCliHandWakeLine(tab.agent),
    withinMs: boundMs - tab.idleMs,
  };
}

export interface ExtCliHandWakeWorldResult {
  typed: ExtCliHandWakeDecision[];
  held: ExtCliHandWakeDecision[];
  /** Tabs still idle at the prompt with pending work after the sweep. Done-when wants 0. */
  idleWithPending: number;
}

/** Synthetic event world: every tab is decided once. No wall clock, no PTY. */
export function runExtCliHandWakeWorld(tabs: readonly ExtCliHandTab[], boundMs = 5 * 60 * 1000): ExtCliHandWakeWorldResult { // Source: #42106 — five-minute idle bound in the cell done-when.
  const typed: ExtCliHandWakeDecision[] = [];
  const held: ExtCliHandWakeDecision[] = [];
  let idleWithPending = 0;
  for (const tab of tabs) {
    const decision = decideExtCliHandWake(tab, boundMs);
    if (decision.action === 'type-next-line') typed.push(decision);
    else {
      held.push(decision);
      if (tab.promptIdle && tab.pending) idleWithPending += 1;
    }
  }
  return { typed, held, idleWithPending };
}
