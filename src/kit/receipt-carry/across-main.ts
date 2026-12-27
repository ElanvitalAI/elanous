// ONE-JUDGE-ACROSS-MAIN — does what a holder measured on a head still stand after main moved? S: eight places measured the overlap with main by
// themselves and each read the measurement its own way (12-26: train/live three times, the review carry, the receipt identity, the pregate carry,
// the repair lane). C: a rule changed in one of them was not changed in the others, and the design's «only the tests that are reached» had eight
// places to be written in. Q: who says «stands»? A: this door. `land-overlap` measures which files are shared and gives no answer of its own.
// Observation: the answer names the holder, both commits and one cause. Decision: `across_main` of receipt-carry.yaml, one line for each holder.
// Recovery: what could not be read stands for nothing, except where the policy line says that the holder is measured on today's main anyway.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { mainOverlap } from '../land-overlap/index.js';
import { policiesDir } from '../ops-values/reader.js';
import type { ProofVerdict } from './proof.js';

type Git = Parameters<typeof mainOverlap>[0];
type Measured = NonNullable<ReturnType<typeof mainOverlap>>;
/** `any-touch`: a shared file, a file that imports both, a ratchet scope of both, or imports nobody could read end it.
 *  `shared-file`: only a shared file, or as many files importing both as land-overlap.yaml#type_roots_min, end it; an unread main ends nothing,
 *  because this holder is checked on today's main before it lands. */
type Until = 'any-touch' | 'shared-file';
export type Holder = 'review-clear' | 'pregate-green' | 'merged-parent' | 'repair-proof' | 'train-green' | 'freshness';

export interface AcrossMain {
  readonly holder: Holder;
  /** `stands` = use it as it is · `all-again` = measure again · `unread` = git could not say (the holder's line decides which of the two it means). */
  readonly answer: Exclude<ProofVerdict, 'part-again'>;
  /** True when the caller may go on with what it holds. The one thing a caller reads to decide. */
  readonly stands: boolean;
  readonly why: string;
  readonly head: string; readonly main: string; readonly since?: string;
  /** What was measured, for records and for the tests to run again. Never a second verdict. */
  readonly measured: Measured['verdict'] | 'unmeasured';
  readonly shared: readonly string[]; readonly importers: readonly string[] | null; readonly ownFiles: readonly string[]; readonly mainFiles: readonly string[];
}

let rules: Record<string, Until> | undefined;
function untilOf(holder: Holder): Until {
  rules ??= parse(readFileSync(join(policiesDir(), 'receipt-carry.yaml'), 'utf8')).across_main as Record<string, Until>;
  const until = rules?.[holder];
  if (until !== 'any-touch' && until !== 'shared-file') throw Error(`receipt-carry.yaml#across_main has no rule for ${holder}`);
  return until;
}

/** The one answer. `relevant` and `includeAllOwn` are land-overlap's own inputs (paths that count beside the head's own files). */
export function standsAcrossMain(git: Git, holder: Holder, head: string, main: string, since?: string, relevant?: readonly string[], includeAllOwn = false): AcrossMain {
  const until = untilOf(holder), impact = mainOverlap(git, head, main, since, relevant, includeAllOwn);
  const at = { holder, head, main, ...(since ? { since } : {}) };
  if (!impact) {
    const stands = until === 'shared-file';
    return { ...at, answer: 'unread', stands, measured: 'unmeasured', shared: [], importers: null, ownFiles: [], mainFiles: [],
      why: stands ? 'main could not be read; the check on today\'s main answers' : 'main could not be read' };
  }
  const ends = until === 'any-touch' ? impact.verdict !== 'disjoint' : impact.verdict === 'overlapping';
  const cause = impact.paths.length ? `main changed ${impact.paths.length} file(s) of this head: ${impact.paths.slice(0, 3).join(', ')}`
    : impact.types === null ? 'the imports could not be read'
      : impact.types.length ? `${impact.types.length} file(s) import from both: ${impact.types.slice(0, 3).join(', ')}`
        : impact.ratchets.length ? `both are in the scope of ${impact.ratchets.slice(0, 3).join(', ')}` : 'main and this head share nothing';
  return { ...at, answer: ends ? 'all-again' : 'stands', stands: !ends, why: cause, measured: impact.verdict,
    shared: impact.paths, importers: impact.types, ownFiles: impact.ownFiles, mainFiles: impact.mainFiles };
}
