// Fail-closed app handoff coordinator. The caller owns the app transport and must enforce
// per-action Skydive safety before delivering any computer input.
import policy from '../../../graphs/policies/computer-use.yaml';
import { recordMovedJob, type MoveReason } from '../../browser-world/moved-jobs.js';

export interface AppContinuationInput {
  app: string;
  jobId: string;
  root: string;
  reason: string;
  approved: boolean;
  platform: string;
  asideAvailable: boolean;
  asideEnabled: boolean;
  stepResult: string;
  signal: AbortSignal;
  runAside: (args: string[], signal: AbortSignal) => Promise<string>;
}
export type AppContinuationResult = { ok: boolean; output: string };

export async function continueAppJob(input: AppContinuationInput): Promise<AppContinuationResult> {
  const refuse = (output: string): AppContinuationResult => ({ ok: false, output });
  if (!policy.aside_app_continuation.reasons.includes(input.reason)) return refuse('This stop cannot continue in Aside.');
  if (input.stepResult !== 'not-started') return refuse('The previous step may have run and cannot be repeated.');
  if (input.signal.aborted) return refuse('Screen control stopped.');
  if (!input.app?.trim() || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.jobId)) return refuse('A named app and job are required.');
  if (!input.approved) return refuse('Permission to continue in Aside is required on this computer.');
  if (input.platform !== 'darwin') return refuse('Aside app control requires a Mac.');
  if (!input.asideAvailable) return refuse('Aside is not installed.');
  if (!input.asideEnabled) return refuse('Aside computer use is not enabled.');
  try {
    const answer = await input.runAside(['mcp', '--computer-use', '--app', input.app], input.signal);
    if (input.signal.aborted) return refuse('Screen control stopped.');
    if (typeof answer !== 'string' || !answer.trim()) return refuse('Aside did not return an answer.');
    recordMovedJob(input.root, { jobId: input.jobId, reason: input.reason as MoveReason, at: new Date().toISOString() });
    return { ok: true, output: `Continued in Aside (${input.reason}).\n${answer.trim()}` };
  } catch {
    return refuse(input.signal.aborted ? 'Screen control stopped.' : 'Aside app control failed.');
  }
}
