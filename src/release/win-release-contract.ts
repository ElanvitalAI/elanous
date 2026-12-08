export interface WindowsInstallerEvidence {
  readonly sha256: string;
  readonly signature: 'valid' | 'invalid';
  readonly timestamped: boolean;
}

export interface SmartScreenObservation {
  readonly installerSha256: string;
  readonly freshPc: boolean;
  readonly smartScreenEnabled: boolean;
  readonly internetDownload: boolean;
  readonly installCompleted: boolean;
  readonly warnings: number;
}

export function evaluateWindowsRelease(
  installer: WindowsInstallerEvidence,
  observation: SmartScreenObservation,
): { ok: true } | { ok: false; reason: string } {
  if (installer.signature !== 'valid' || !installer.timestamped || !/^[a-f0-9]{64}$/i.test(installer.sha256)) {
    return { ok: false, reason: 'Missing valid timestamped installer signature evidence.' };
  }
  if (installer.sha256.toUpperCase() !== observation.installerSha256.toUpperCase()) {
    return { ok: false, reason: 'SmartScreen observation belongs to a different installer.' };
  }
  if (!observation.freshPc || !observation.smartScreenEnabled || !observation.internetDownload) {
    return { ok: false, reason: 'A fresh PC with SmartScreen enabled must run the internet download.' };
  }
  if (observation.warnings !== 0 || !observation.installCompleted) {
    return { ok: false, reason: 'The install must complete with zero SmartScreen warnings.' };
  }
  return { ok: true };
}
