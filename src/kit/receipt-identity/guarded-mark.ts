// GUARDED-REPAIR: HQ ends the fleet's repair of a guarded pull request with an empty commit that carries this trailer. What was measured, reviewed or
// ruled on a head before such a commit says nothing about the heads after it, even when the pull request's own change reads the same.
// A failed review still stands: a mark never frees anything.
export const GUARDED_REPAIR_MARK = { trailer: 'Fleet-Guarded-Repair', value: 'hq' } as const;
type Git = (args: string[]) => { status: number | null; stdout: string };

/** Is there a marked commit in `to` that `from` does not have? null = could not be read. */
export function guardedRepairBetween(git: Git, from: string, to: string): boolean | null {
  try {
    const r = git(['log', `--format=%(trailers:key=${GUARDED_REPAIR_MARK.trailer},valueonly)`, `${from}..${to}`]);
    return r.status === 0 ? r.stdout.split('\n').some(line => line.trim() === GUARDED_REPAIR_MARK.value) : null;
  } catch { return null; }
}
