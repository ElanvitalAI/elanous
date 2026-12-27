import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { debug } from '../debug/log.js';
import { applyToRealPc, type ReversibleCard } from './reversible-computer.js';

import { copyResultDiffs, type VmResultDiff } from './vm-result-diff.js';
export type { VmResultDiff } from './vm-result-diff.js';

/** Trusted local bindings: the guest can name a target, never supply its PC path. */
export interface LocalResultTarget {
  readonly id: string;
  readonly kind: VmResultDiff['kind'];
  readonly path: string;
}

// Compare bytes, not lossy UTF-8 decoding: invalid sequences cannot equal valid encoded text.
const matchesText = (path: string, text: string) => readFileSync(path).equals(Buffer.from(text, 'utf8'));

/** Import one reviewed diff from a restored VM run. Existing regular text files only; conflicts need a new review. */
export async function importVmResult(
  card: ReversibleCard,
  selection: { readonly confirmed: boolean; readonly diffId: string },
  targets: readonly LocalResultTarget[],
): Promise<{ applied: boolean; why: string; diffId?: string }> {
  const report = (result: { applied: boolean; why: string; diffId?: string }) => {
    debug.log('RTCU.VM-RESULT', 'import', { applied: result.applied, why: result.why });
    return result;
  };
  const diffs = copyResultDiffs(card.receipt?.diffs);
  const diff = diffs?.find(d => d.id === selection.diffId);
  if (!diff) return report({ applied: false, why: 'Select one valid result diff to import' });
  const matches = targets.filter(t => t.id === diff.target && t.kind === diff.kind);
  if (matches.length !== 1) return report({ applied: false, why: 'The result target needs a unique local binding' });
  const target = matches[0]!;
  try {
    const result = await applyToRealPc(card, selection, async () => {
      // Resolve the trusted parent once; refuse a symlink or hard-linked destination.
      const path = join(realpathSync(dirname(target.path)), basename(target.path));
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.nlink !== 1 || !matchesText(path, diff.before)) {
        throw new Error('Target changed');
      }
      const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.import`);
      try {
        writeFileSync(temp, diff.after, { flag: 'wx', mode: stat.mode & 0o777 });
        chmodSync(temp, stat.mode & 0o7777);
        const current = lstatSync(path);
        if (!current.isFile() || current.ino !== stat.ino || current.dev !== stat.dev
          || current.nlink !== 1 || !matchesText(path, diff.before)) throw new Error('Target changed');
        renameSync(temp, path);
      } finally {
        try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    });
    return report({ ...result, ...(result.applied ? { diffId: diff.id } : {}) });
  } catch {
    return report({ applied: false, why: 'Import blocked: review the local target and regenerate the diff before retrying' });
  }
}
