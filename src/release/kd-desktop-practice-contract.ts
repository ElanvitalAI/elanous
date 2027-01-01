// Evidence contract for demo-DESKTOP-PRACTICE-GATE. References identify attached recordings or logs.
export interface Evidence {
  at: number; // UTC milliseconds
  attachment: string;
}

export type PracticeStep = 'install' | 'sign-in' | 'deliver';
export type PracticeEvent = Evidence & (
  | { step: PracticeStep; outcome: 'complete' | 'stalled' }
  | { step: 'install'; outcome: 'read-failure' }
  | { step: 'deliver'; outcome: 'write-failure' }
);

export interface PracticeRun {
  pcId: string;
  blankWindows11: boolean;
  nonStaff: boolean;
  helpReceived: boolean;
  startedAt: number;
  installer: string;
  events: readonly PracticeEvent[];
}

export interface PracticeGateEvidence {
  publishedInstaller: string;
  classStartsAt: number;
  requiredDefectIds: readonly string[];
  greenDefects: readonly (Evidence & { defectId: string })[];
  shipment?: Evidence & { installer: string; guide: string };
  runs: readonly PracticeRun[];
}

export type PracticeRunStatus = 'delivered' | 'installation-failed' | 'delivery-failed' | 'incomplete';

export interface PracticeGateVerdict {
  ok: boolean;
  runs: readonly { pcId: string; status: PracticeRunStatus }[];
  problems: readonly string[];
}
