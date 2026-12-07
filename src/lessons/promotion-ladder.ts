export const CHECK_RUNGS = ['structure', 'ratchet-or-lint', 'test'] as const;
export type CheckRung = typeof CHECK_RUNGS[number];

export interface CheckAssessment {
  readonly rung: CheckRung;
  readonly reason: string;
}
