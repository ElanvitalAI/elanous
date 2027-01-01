// Independently recorded readings of whether a promise merely sounds sensitive.
import { createHash } from 'node:crypto';
import type { GitRun } from '../../git-fs/smart-run.js';
import type { GoalContract } from '../goal-contract/index.js';
import { recordPathsEligible } from '../requirement-judge/record-eligibility.js';

export interface SensitivityReading {
  readonly brain: string;
  readonly conversation: string;
  readonly verdict: 'not-sensitive' | 'sensitive' | 'cannot-say';
  readonly commit: string;
  readonly file: string;
  /** An exact added or removed line of the landing, without the diff prefix. */
  readonly line: string;
}
export interface SensitivityRecord {
  readonly v: 1;
  readonly kind: 'sensitivity-reading';
  readonly cell: string;
  readonly contractHash: string;
  /** Hash of the board title and completion line as well as the contract. */
  readonly promiseHash: string;
  /** Every landing, in the same order as the current authoritative landing list. */
  readonly landings: readonly string[];
  readonly readers: readonly SensitivityReading[];
}

// Include sign-in and keys explicitly; ordinary record eligibility has additional security exclusions.
const guardedPath = /money|pay(?:ment)?|billing|financ|delet|remov|destroy|sign.?in|log.?in|auth|keys?|credential|secret|permiss|customer|결제|금융|고객|비밀|권한|삭제/iu;
const sha = /^[0-9a-f]{40}$/u;
export const sensitivityPromiseHash = (cell: { id: string; title?: string; doneCriterion?: string }, contract: GoalContract): string =>
  createHash('sha256').update(JSON.stringify([cell.id, cell.title ?? '', cell.doneCriterion ?? '', contract])).digest('hex');

/** Fail closed on missing history, changed promises, changed landings, or an ambiguous reading.
 * Callers must supply the complete authoritative list of landings and current contract hash.
 * This check alone is not an authorization to bypass any other judge requirement. */
export function sensitivityEvidence(git: GitRun, cell: string, contract: GoalContract, hash: string,
  landings: readonly string[], record: SensitivityRecord | null | undefined): boolean {
  try {
    if (!record || record.v !== 1 || record.kind !== 'sensitivity-reading' || record.cell !== cell || record.contractHash !== hash ||
      !contract.core.length || contract.core.some(r => r.security4 !== 'none') || !landings.length ||
      !Array.isArray(record.landings) || JSON.stringify(record.landings) !== JSON.stringify(landings) ||
      !Array.isArray(record.readers) || record.readers.length < 2 || landings.some(c => !sha.test(c))) return false;
    const diffs = new Map<string, string>();
    for (const commit of landings) {
      // Restrict to ordinary single-parent landings: merge diffs need a separately established base.
      const parents = git(['rev-list', '--parents', '-n', '1', commit]);
      const parts = parents.stdout.trim().split(/\s+/u);
      if (parents.status !== 0 || parts.length !== 2 || parts[0] !== commit || !sha.test(parts[1]!)) return false;
      const names = git(['diff', '--name-only', '-z', '--no-renames', parts[1]!, commit, '--']);
      if (names.status !== 0 || !names.stdout.endsWith('\0')) return false;
      const files = names.stdout.split('\0').filter(Boolean);
      if (!files.length || !recordPathsEligible(files) || files.some(f => guardedPath.test(f))) return false;
      for (const file of files) {
        const diff = git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', parts[1]!, commit, '--', `:(literal)${file}`]);
        if (diff.status !== 0) return false;
        diffs.set(`${commit}\0${file}`, diff.stdout);
      }
    }
    const conversations = new Set<string>();
    for (const r of record.readers) {
      if (!r || typeof r.brain !== 'string' || !r.brain.trim() || typeof r.conversation !== 'string' || !r.conversation.trim() ||
        r.verdict !== 'not-sensitive' || typeof r.line !== 'string' || r.line.trim().length < 12 || /[\r\n]/u.test(r.line)) return false;
      const diff = diffs.get(`${r.commit}\0${r.file}`);
      if (!diff || !diff.split('\n').some(line => (line.startsWith('+') && !line.startsWith('+++') || line.startsWith('-') && !line.startsWith('---')) && line.slice(1) === r.line)) return false;
      conversations.add(r.conversation.trim());
    }
    return conversations.size >= 2;
  } catch { return false; }
}
