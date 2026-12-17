// PWA-TYPE-IMPORT-LEAK (0.4.18 P1 · OP 12-17 05:4x): browser-safe type leaf — NO imports of node runtime modules. The PWA imports these
// types from here instead of from the runner module (whose import graph reaches ~4,360 src files into the PWA type program).
// The runner module re-exports them, so its other importers are unchanged.
export const STEP_STATUSES = ['doing', 'done', 'blocked'] as const;
export type StepStatus = 'todo' | (typeof STEP_STATUSES)[number];
export interface MissionStep { readonly title: string; status: StepStatus; note?: string }
