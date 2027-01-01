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
  const REFUSED_CHANGED = 'Import blocked: the target changed; review the local target and regenerate the diff (make the diff again) before retrying';
  const REFUSED_NOT_WRITABLE = 'Import blocked: the destination folder is not writable; check folder permissions before retrying';
  const REFUSED_LINK = 'Import blocked: the target is a link; replace it with a regular file before retrying';
  const REFUSED_UNREADABLE = 'Import blocked: the local target could not be read; check file permissions before retrying';
  const REFUSED_MISSING = 'Import blocked: the local target was not found; restore the regular file before retrying';
  const REFUSED_OTHER = 'Import blocked: the local target could not be written';
  let failureWhy: string | undefined;
  const fail = (why: string): never => {
    failureWhy = why;
    throw new Error('Import refused');
  };
  const isPermissionOrReadonly = (error: unknown): boolean => {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === 'EACCES' || code === 'EPERM' || code === 'EROFS';
  };
  const checkTarget = (path: string, prior?: { readonly ino: number; readonly dev: number }) => {
    let stat;
    try {
      stat = lstatSync(path, { throwIfNoEntry: false });
    } catch (error) {
      return fail(isPermissionOrReadonly(error) ? REFUSED_NOT_WRITABLE : REFUSED_OTHER);
    }
    if (!stat) return fail(REFUSED_MISSING);
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) return fail(REFUSED_LINK);
    if (!stat.isFile() || (prior && (stat.ino !== prior.ino || stat.dev !== prior.dev))) return fail(REFUSED_CHANGED);
    let matchesBefore: boolean;
    try {
      matchesBefore = matchesText(path, diff.before);
    } catch (error) {
      return fail(isPermissionOrReadonly(error) ? REFUSED_UNREADABLE : REFUSED_OTHER);
    }
    if (!matchesBefore) return fail(REFUSED_CHANGED);
    return stat;
  };
  try {
    const result = await applyToRealPc(card, selection, async () => {
      // Resolve the trusted parent once; refuse a symlink or hard-linked destination.
      let parentDir: string;
      try {
        parentDir = realpathSync(dirname(target.path));
      } catch (error) {
        return fail(isPermissionOrReadonly(error) ? REFUSED_NOT_WRITABLE : REFUSED_OTHER);
      }
      const path = join(parentDir, basename(target.path));
      const stat = checkTarget(path);
      const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.import`);
      try {
        try {
          writeFileSync(temp, diff.after, { flag: 'wx', mode: stat.mode & 0o777 });
          chmodSync(temp, stat.mode & 0o7777);
        } catch (error) {
          return fail(isPermissionOrReadonly(error) ? REFUSED_NOT_WRITABLE : REFUSED_OTHER);
        }
        checkTarget(path, stat);
        try {
          renameSync(temp, path);
        } catch (error) {
          return fail(isPermissionOrReadonly(error) ? REFUSED_NOT_WRITABLE : REFUSED_OTHER);
        }
      } finally {
        try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    });
    return report({ ...result, ...(failureWhy ? { why: failureWhy } : {}), ...(result.applied ? { diffId: diff.id } : {}) });
  } catch {
    return report({ applied: false, why: failureWhy ?? REFUSED_OTHER });
  }
}
