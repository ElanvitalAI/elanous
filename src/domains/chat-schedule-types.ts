// PWA-TYPE-IMPORT-LEAK (0.4.18 P1 · OP 12-17 05:4x): browser-safe type leaf — NO imports of node runtime modules. The PWA imports these
// types from here instead of from the runner module (whose import graph reaches ~4,360 src files into the PWA type program).
// The runner module re-exports them, so its other importers are unchanged.
export type ScheduleAction = { kind: 'organ'; organ: string; mission: string; project?: string } | { kind: 'prompt'; text: string };
export interface ScheduleProposal { id: string; title: string; action: ScheduleAction; rule: string; timezone: string; humanRule: string; nextRuns: string[]; actionSummary: string;
  /** The conversation it was asked in: the Automation answers there. */
  conversation?: string }
