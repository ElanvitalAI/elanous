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
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' },
  });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
}

function lastGitError(result: { readonly stderr: string; readonly stdout: string }): string {
  return (result.stderr || result.stdout).trim().split('\n').at(-1) ?? 'git command failed';
}

/**
 * Repair a shallow or genuinely unrelated checkout onto the measured canonical main.
 * A checkout that shares history with main is never rewritten, however far behind it is: the live caller points
 * at HQ's own repository, and being behind is no lineage fault.
 */
export function repairMainLineage(cwd: string, facts: MainLineageMailFacts): { readonly ok: boolean; readonly detail: string } {
  const current = git(cwd, ['merge-base', 'origin/main', 'HEAD']);
  if (current.status === 0 && current.stdout.trim()) return { ok: true, detail: `merge-base ${current.stdout.trim()}` };

  const fetched = git(cwd, ['fetch', '--unshallow', 'origin']);
  if (fetched.status !== 0 && !/already complete|complete repository|does not require updating/iu.test(fetched.stderr))
    return { ok: false, detail: `history deepen failed: ${lastGitError(fetched)}` };
  const afterDeepen = git(cwd, ['merge-base', 'origin/main', 'HEAD']);
  if (afterDeepen.status === 0 && afterDeepen.stdout.trim())
    return { ok: true, detail: `history deepened; merge-base ${afterDeepen.stdout.trim()}` };
  // git says 1 for «no common commit»; anything else is an answer that was not read, and nothing is rewritten on it.
  if (afterDeepen.status !== 1) return { ok: false, detail: `merge-base failed: ${lastGitError(afterDeepen)}` };

  const canonical = git(cwd, ['rev-parse', 'origin/main']);
  if (canonical.status !== 0 || !canonical.stdout.trim())
    return { ok: false, detail: `canonical origin/main unavailable: ${lastGitError(canonical)}` };
  const head = git(cwd, ['rev-parse', 'HEAD']);
  const factLabel = facts.canonicalMain.trim();
  const previousLabel = facts.previousLineage.trim();
  if (!factLabel || !previousLabel)
    return { ok: false, detail: 'canonical and previous lineage facts are required' };
  const factToken = (label: string): string => label.split(/\\s+·/u)[0]?.trim() ?? '';
  const canonicalToken = factToken(factLabel);
  const previousToken = factToken(previousLabel);
  if (/^[0-9a-f]{7,40}$/iu.test(canonicalToken) && !canonical.stdout.trim().startsWith(canonicalToken))
    return { ok: false, detail: `canonical main fact ${factLabel} does not match origin/main ${canonical.stdout.trim()}` };
  if (/^[0-9a-f]{7,40}$/iu.test(previousToken) && !head.stdout.trim().startsWith(previousToken))
    return { ok: false, detail: `previous lineage fact ${previousLabel} does not match HEAD ${head.stdout.trim()}` };

  const tree = git(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (tree.status !== 0 || tree.stdout.trim() !== 'true')
    return { ok: false, detail: 'not repaired: this is a repository without a working folder' };
  const changes = git(cwd, ['status', '--porcelain']);
  if (changes.status !== 0) return { ok: false, detail: `not repaired: its changes could not be read: ${lastGitError(changes)}` };
  if (changes.stdout.trim()) return { ok: false, detail: 'not repaired: the folder has changes that are not committed' };
  const rebased = git(cwd, ['rebase', '--onto', 'origin/main', '--root']);
  if (rebased.status !== 0) {
    git(cwd, ['rebase', '--abort']);
    return { ok: false, detail: `canonical lineage rebase failed for ${factLabel}: ${lastGitError(rebased)}` };
  }
  const repaired = git(cwd, ['merge-base', '--is-ancestor', 'origin/main', 'HEAD']);
  return repaired.status === 0
    ? { ok: true, detail: `canonical main ${factLabel} restored as an ancestor` }
    : { ok: false, detail: `canonical main ${factLabel} is not an ancestor after rebase` };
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
