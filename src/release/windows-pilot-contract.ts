export const windowsPilotSteps = [
  'install', 'wsl-setup', 'codex-subscription-login', 'higgsfield-connect',
  'tool-selection', 'rfp-analysis', 'booth-image-edit', 'excel-formula',
] as const;

export type PilotStep = typeof windowsPilotSteps[number];
export type PilotCase = 'onboarding' | 'installer-read' | 'practice-write' | 'restart';

export interface PilotEvent {
  step: PilotStep;
  outcome: 'complete' | 'read-failed' | 'write-failed' | 'interrupted' | 'resumed';
  atMs: number;
  evidence: string;
}

export interface PilotRun {
  pcId: string;
  zeroBase: boolean;
  nonDeveloper: boolean;
  startedAtMs: number;
  case: PilotCase;
  events: readonly PilotEvent[];
}

export interface PilotReceipt {
  decisionDate: '2026-12-26';
  verdict: 'PASS' | 'FAIL';
  proceedWith: 'Elanous' | 'Codex Desktop';
  issues: string[];
  runs: Array<PilotRun & { elapsedMs: number; complete: boolean; issue?: string }>;
}
