export const MAINT_WINDOW_DURATION = '2h';

export interface MaintWindowActivation {
  readonly duration: typeof MAINT_WINDOW_DURATION;
  readonly appliedAt: string;
}

export interface MaintWindowRotation {
  readonly host: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly finishedAt: string;
}

export type MaintWindowReceipt =
  | { readonly status: 'applied'; readonly activation: MaintWindowActivation }
  | { readonly status: 'apply-failed'; readonly error: string }
  | { readonly status: 'unverified'; readonly error: string }
  | { readonly status: 'verified'; readonly activation: MaintWindowActivation;
      readonly rotation: MaintWindowRotation; readonly rotationCount: 1; readonly legacyLaunchdCount: 0 };

export interface MaintWindowEvidence {
  readRotation(): MaintWindowRotation;
  listLegacyJobs(): readonly string[];
  retireLegacyJob(label: string): void;
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);
export const legacyMaintLabel = (label: string): boolean =>
  /^(?:(?:com|ai)\.elanous\.)?host-maint\.[\w.-]+$/u.test(label);

export function applyMaintWindow(duration: string, now: Date, write: (activation: MaintWindowActivation) => MaintWindowActivation): MaintWindowReceipt {
  try {
    if (duration !== MAINT_WINDOW_DURATION) throw new Error('Maintenance duration must be 2h.');
    return { status: 'applied', activation: write({ duration, appliedAt: now.toISOString() }) };
  } catch (error) {
    return { status: 'apply-failed', error: message(error) };
  }
}

export function verifyMaintWindow(activation: MaintWindowActivation, evidence: MaintWindowEvidence): MaintWindowReceipt {
  try {
    const rotation = evidence.readRotation();
    const start = Date.parse(rotation.windowStart);
    const end = Date.parse(rotation.windowEnd);
    if (!rotation.host || !(start >= Date.parse(activation.appliedAt)
      && end - start === 2 * 3_600_000 && Date.parse(rotation.finishedAt) >= end)) {
      throw new Error('A completed two-hour rotation after activation could not be confirmed.');
    }
    for (const label of evidence.listLegacyJobs().filter(legacyMaintLabel)) evidence.retireLegacyJob(label);
    const remaining = evidence.listLegacyJobs().filter(legacyMaintLabel);
    if (remaining.length) throw new Error(`${remaining.length} legacy launchd jobs remain loaded.`);
    return { status: 'verified', activation, rotation, rotationCount: 1, legacyLaunchdCount: 0 };
  } catch (error) {
    return { status: 'unverified', error: message(error) };
  }
}
