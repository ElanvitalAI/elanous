import type { Job } from './index.js';

const csharp = (path: string): boolean => /\.(cs|csproj)$/iu.test(path.trim());

/** LANDED-CHECKS-READ-THEIR-LANDING: the files a landed commit changed, from HQ's own copy. Throws with the reason when it cannot be read. */
export function filesOfLanding(git: (args: string[]) => { status: number | null; stdout: string; stderr?: string }, landing: string): readonly string[] {
  // A deleted C# file counts too, so a rename is read as one file gone and one new.
  const r = git(['diff', '--name-only', '--no-renames', '-z', `${landing}^`, landing]);
  if (r.status !== 0) throw new Error((r.stderr ?? '').trim().split('\n')[0]?.slice(0, 200) || `git diff ended with ${r.status}`);
  return r.stdout.split('\0').filter(Boolean);
}

/** The desk's status line: how many light checks wait too long for their file list, and why. Empty when none does. */
export const fileListLateLine = (late: { readonly count: number; readonly oldestMin: number; readonly why: string } | undefined): string =>
  late ? ` · ${late.count} light checks late (oldest ${late.oldestMin}m): ${late.why}` : '';

/** What the landing commit says about C# work. `why` = it could not be read, and the check goes on without that knowledge. */
export function landedCsharp(job: Pick<Job, 'params'>, read: ((landing: string) => readonly string[]) | undefined): { csharp: boolean; why?: string } {
  const landing = job.params.landing?.trim().toLowerCase() ?? '';
  if (!/^[a-f0-9]{40}$/u.test(landing)) return { csharp: false, why: 'the job names no landing commit' };
  if (!read) return { csharp: false, why: 'no reader of landed commits' };
  try { return { csharp: read(landing).some(csharp) }; } catch (error) {
    return { csharp: false, why: (error instanceof Error ? error.message : String(error)).slice(0, 200) }; // the caller writes it as an event
  }
}
