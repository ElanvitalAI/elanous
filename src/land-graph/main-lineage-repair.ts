/**
 * LANDING-MAIN-LINEAGE: the landing desk's canonical-main decision is made at the
 * mail door, not left as an intake-only observation.  The repair callback is the
 * supervised landing-repair door; this module deliberately does not guess a
 * successful repair from an unreadable answer.
 */
export interface MainLineageRepairResult {
  readonly status: 'GREEN' | 'RED';
  readonly blocked: boolean;
  readonly repaired: boolean;
  readonly reason: string;
}

export interface MainLineageMailFacts {
  readonly canonicalMain: string;
  readonly previousLineage: string;
  readonly unrelatedHistories: true;
}

export interface LandingRepairDoor {
  /** Run the real supervised repair and return a measured result. */
  repair(facts: MainLineageMailFacts): { readonly ok: boolean; readonly detail: string };
}

function git(cwd: string, args: readonly string[]): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1024 * 1024 });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
}

/** The live repair door deepens a shallow checkout before a landing can proceed. */
export function repairMainLineage(cwd: string, _facts: MainLineageMailFacts): { readonly ok: boolean; readonly detail: string } {
  const current = git(cwd, ['merge-base', 'origin/main', 'HEAD']);
  if (current.status === 0 && current.stdout.trim()) return { ok: true, detail: `merge-base ${current.stdout.trim()}` };
  const fetched = git(cwd, ['fetch', '--unshallow', 'origin']);
  if (fetched.status !== 0 && !/already complete|does not require updating/iu.test(fetched.stderr))
    return { ok: false, detail: `history deepen failed: ${fetched.stderr.trim().split('\n').at(-1) ?? 'git fetch failed'}` };
  const after = git(cwd, ['merge-base', 'origin/main', 'HEAD']);
  return after.status === 0 && !!after.stdout.trim()
    ? { ok: true, detail: `history deepened; merge-base ${after.stdout.trim()}` }
    : { ok: false, detail: 'canonical origin/main and HEAD remain unrelated after history deepen' };
}

/** The incident format is intentionally strict: an incomplete line is not a green landing decision. */
export function mainLineageMailFacts(body: string): MainLineageMailFacts | null {
  const main = /GitHub origin\/main\(([^)]+)\)/u.exec(body)?.[1]?.trim();
  const previous = /existing lineage\(([^)]+)\)/u.exec(body)?.[1]?.trim();
  if (!main || !previous || !/unrelated histories/iu.test(body) || !/MAIN_MERGE_CONFLICT/u.test(body)) return null;
  return { canonicalMain: main, previousLineage: previous, unrelatedHistories: true };
}

export function decideMainLineageLanding(body: string, repairEnabled: boolean, door: LandingRepairDoor): MainLineageRepairResult {
  const facts = mainLineageMailFacts(body);
  if (!facts) return { status: 'RED', blocked: true, repaired: false, reason: 'canonical main lineage evidence is unreadable' };
  if (!repairEnabled) return { status: 'RED', blocked: true, repaired: false, reason: 'unrelated histories block landing (repair disabled)' };
  const repaired = door.repair(facts);
  if (!repaired.ok) return { status: 'RED', blocked: true, repaired: false, reason: `landing repair failed: ${repaired.detail}` };
  return { status: 'GREEN', blocked: false, repaired: true, reason: `canonical main lineage restored: ${repaired.detail}` };
}
