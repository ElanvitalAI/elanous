// PWA-TYPE-IMPORT-LEAK (0.4.18 P1 · OP 12-17 05:4x): browser-safe type leaf — NO imports of node runtime modules. The PWA imports these
// types from here instead of from the runner module (whose import graph reaches ~4,360 src files into the PWA type program).
// The runner module re-exports them, so its other importers are unchanged.
import type { MissionStep } from './mission-step-types.js';

/** DESKTOP-MISSION-WORKBENCH: presentation data for one existing els pane. */
export interface MissionWorkbenchSession {
  readonly pane: string;
  readonly startedAt: number;
  readonly goal: string;
  readonly steps: readonly Readonly<MissionStep>[];
  readonly currentStep?: number;
  readonly commands: number;
  readonly artifacts?: readonly string[];
  readonly endedAt?: number;
  readonly recording: 'idle' | 'recording' | 'saved';
  readonly recordingStartedAt?: number;
  readonly recordingEndedAt?: number;
  readonly approvals: readonly { readonly id: string; readonly title: string }[];
}
