// What quality@1 says. It imports nothing: the page reads these types, and one import here would bring the server's program into the page's type check.
export const QUALITY_STEPS = ['findings', 'tested', 'breaks', 'unsteady'] as const;
export type QualityStep = (typeof QUALITY_STEPS)[number];
export type QualityExit = 'good' | 'repair' | 'unmeasured';
/** What one step says. `bad` = it found something to repair · `unmeasured` = it could not look, and why. */
export interface StepRead { readonly status: 'good' | 'bad' | 'unmeasured'; readonly why: string; /** how many findings, where that is a count */ readonly n?: number }
export interface QualityResult { readonly verdict: QualityExit; readonly steps: Readonly<Record<QualityStep, StepRead>>; readonly unmeasured: readonly QualityStep[]; readonly why: string }
