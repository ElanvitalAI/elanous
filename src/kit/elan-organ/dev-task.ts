import { createHash } from 'node:crypto';
import type { LedgerRow } from '../../land-graph/land-graph.js';
import { addItem, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { liveWorkingVersion } from '../../release-loop/working-version.js';
import { crossVersionStatusMap } from '../../release-loop/feature-store.js';
import { aggregateMissingOrgans, readMissingOrgans, type MissingOrganRow } from '../elan-resident/contract.js';

export interface DevTaskSubmission {
  readonly cell: string;
  readonly prs: readonly number[];
}

export interface MissingOrganBoard {
  has(id: string): boolean;
  add(cell: ChecklistAddInput): void;
}

export type MissingOrganRegistration =
  | { readonly status: 'idle' }
  | { readonly status: 'registered' | 'retry'; readonly cell: string; readonly reason?: string };

// The missing-organ ledger provides evidence, and the release board is the durable registration receipt.
// Register one development gap per tick. A failed board write leaves the same gap eligible for retry.
export function registerNextMissingOrgan(
  rows: readonly MissingOrganRow[], board: MissingOrganBoard,
): MissingOrganRegistration {
  const gaps = aggregateMissingOrgans(rows.filter(row =>
    (row.agent === 'organ:dev-mission' || /^elan-dev-mission-\d+$/.test(row.agent)) &&
    row.organ.trim() && typeof row.why === 'string' && row.why.trim() && Number.isFinite(Date.parse(row.at)),
  ));
  for (const gap of gaps) {
    // Instance numbers are execution identities; every instance of the template shares its capability gap.
    const agent = gap.agent.startsWith('elan-dev-mission-') ? 'dev-mission' : gap.agent;
    const key = createHash('sha256').update(JSON.stringify([agent, gap.organ])).digest('hex').slice(0, 20).toUpperCase();
    const id = `ELAN-DEV-GAP-${key}`;
    try {
      if (board.has(id)) continue;
      board.add({
        id, dispatchKind: 'code',
        title: `Restore ${gap.organ} for ${agent}`,
        body: `Reproduce the recorded capability gap in the development mission and restore the missing capability.`,
        doneCriterion: `A targeted regression test replays the recorded gap and verifies that ${gap.organ} can act.`,
        source: `${gap.agent} · ${gap.lastAt} · ${gap.why}`,
        origin: { by: 'generator', generator: 'elan-organ-dev-task', purpose: 'work' },
      });
      return { status: 'registered', cell: id };
    } catch (error) {
      // The board door rejects duplicate ids transactionally, including collisions across versions.
      return { status: 'retry', cell: id, reason: error instanceof Error ? error.message : String(error) };
    }
  }
  return { status: 'idle' };
}

export function registerLiveDevTaskGap(stateRoot: string, version?: string): MissingOrganRegistration {
  const rows = readMissingOrgans(stateRoot);
  if (!rows.length) return { status: 'idle' };
  const board = crossVersionStatusMap();
  return registerNextMissingOrgan(rows, {
    has: id => board.has(id),
    add: cell => { addItem(version ?? liveWorkingVersion().version, cell); },
  });
}

/** A cohort names its submissions before outcomes are read. Only live landing receipts count. */
export function measureDevTaskLandings(cohort: readonly DevTaskSubmission[], ledger: readonly LedgerRow[]) {
  const landedPrs = new Set(ledger.filter(row => row?.event === 'landed' && row.mode === 'live' && !row.synthetic).map(row => row.pr));
  const submitted = new Set(cohort.map(row => row.cell)).size;
  const allPrs = cohort.flatMap(row => row.prs);
  const valid = cohort.length === 10 && submitted === 10 && cohort.every(row => row.cell.trim()) &&
    allPrs.every(pr => Number.isSafeInteger(pr) && pr > 0) && new Set(allPrs).size === allPrs.length;
  const landed = valid ? cohort.filter(row => row.prs.some(pr => landedPrs.has(pr))).length : 0;
  return { submitted, landed, passed: valid && landed >= 7 };
}
