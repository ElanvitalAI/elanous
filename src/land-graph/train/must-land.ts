// LAND-RELEASE-MUST-FIRST: release-scoped ordered must-land PR list stored in the ops-values ledger.
import { existsSync } from 'node:fs';
import { activeBoardVersion, readBoardPointer } from '../../ops-dashboard/current-version.js';
import { boardRecordPath, readBoardRecord } from '../../release-loop/current-board.js';
import { rowLive } from '../../kit/ops-values/index.js';
import { resolveOpsValues } from '../../kit/ops-values/reader.js';

export const MUST_LAND_KEY = 'land-train.yaml#intake.release_must_land';

export interface MustLandList {
  readonly release: string;
  readonly prs: readonly number[];
}

/** Parse `<release>:<pr1>,<pr2>,...` into a release-bound ordered PR list; empty string = none; invalid = throws. */
export function parseMustLandValue(raw: string): MustLandList | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const sep = trimmed.indexOf(':');
  if (sep <= 0 || sep === trimmed.length - 1) {
    throw new Error('must-land value must be <release>:<pr1>,<pr2>,...');
  }
  const release = trimmed.slice(0, sep).trim();
  const rest = trimmed.slice(sep + 1).trim();
  if (!release || /\s/u.test(release) || !rest) {
    throw new Error('must-land value must include a release version and PR numbers');
  }
  const seen = new Set<number>();
  const prs: number[] = [];
  for (const token of rest.split(',')) {
    const s = token.trim();
    const pr = Number(s);
    if (!s || !Number.isSafeInteger(pr) || pr <= 0) {
      throw new Error(`must-land invalid PR number: ${s || '(empty)'}`);
    }
    if (!seen.has(pr)) {
      seen.add(pr);
      prs.push(pr);
    }
  }
  return { release, prs };
}

/** The ledger value of a list: what `parseMustLandValue` reads back, repeats dropped · a wrong release or PR number throws. */
export function formatMustLandValue(release: string, prs: readonly number[]): string {
  const list = parseMustLandValue(`${release.trim()}:${prs.join(',')}`);
  if (!list) throw new Error('must-land value is empty');
  return `${list.release}:${list.prs.join(',')}`;
}

/** The release the board works on, or null when no record says so. `activeBoardVersion` alone answers the package's dev version then,
 *  which reads as «another release»: the list would end without a word. */
export function readableRelease(): string | null {
  if (existsSync(boardRecordPath()) && !readBoardRecord()) return null;
  return readBoardPointer() === null ? null : activeBoardVersion();
}

/** The must-land list of `currentRelease` (undefined = whichever release it names) · throws when the ledger, the value or, with a list set,
 *  the current release (null) cannot be read: a list whose release cannot be compared never orders the train. */
export function readMustLandList(
  stateRoot: string,
  currentRelease?: string | null,
  opts: { now?: number } = {},
): MustLandList | null {
  const resolved = resolveOpsValues(stateRoot);
  if (resolved.unreadable) {
    throw new Error('ops-values ledger unreadable');
  }
  const nowMs = opts.now ?? Date.now();
  const row = resolved.rows.find((r) => r.key === MUST_LAND_KEY && rowLive(r, nowMs));
  if (!row) return null;
  if (typeof row.value !== 'string') {
    throw new Error('must-land ops-value must be a string');
  }
  const parsed = parseMustLandValue(row.value);
  if (!parsed) return null;
  if (currentRelease === null) throw new Error(`current release unreadable; the list for ${parsed.release} is not used`);
  if (currentRelease && parsed.release !== currentRelease) return null;
  return parsed;
}
