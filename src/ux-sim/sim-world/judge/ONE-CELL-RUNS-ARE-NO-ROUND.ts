// 12-28: every round asked 1,200–1,500 unchanged pull requests again. Their refresh is due once per N rounds, but each one-cell run counted as a round.
// Real: the signing cache on disk and the walk over it. Synthetic: the landings and their receipts.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'ONE-CELL-RUNS-ARE-NO-ROUND', EVERY = 4;

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'One-cell runs do not bring the refresh of unchanged pull requests forward', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'one-cell-runs-')), head = 'a'.repeat(40), prs = Array.from({ length: 20 }, (_, i) => 100 + i), failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const receipt = { head, dir: 'PREGATE-GREEN/example', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 };
  let clear = true;
  const sources: CollectorDeps = { merged: new Map(prs.map(pr => [pr, head])), landedHead: () => head, prMeta: () => null, receipt: () => receipt, security: () => [],
    contractReview: () => ({ reviewCoreClear: clear, securityClear: true }) };
  const open = () => signingCache(root, () => null, () => {}, { file: join(root, 'cache.json'), epoch: () => 'rules', inactiveRefreshTicks: EVERY, ruling: () => '' });
  const first = open();
  first.beginPass();
  for (const pr of prs) first.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/x.ts'], securityFindings: [], receipt, binding: null, reviewCoreClear: true, securityClear: true } as PrFacts, true);
  first.flush(true);

  const store = fileDeskStore(join(root, 'desk'));
  /** One run of the judge in its own process: over every pull request, or for one cell. */
  const run = (eventCell?: string) => {
    let checked = 0;
    const cache = open(), read = fleetFacts({ cache, sources, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null, version: 'test',
      pending: () => {}, observeSweep: row => { checked = row.checked; }, ...(eventCell ? { eventCell } : {}) });
    const rows = read(eventCell ? prs.slice(0, 1) : prs, true, eventCell ? 'submit' : 'cache-only');
    return { checked, served: rows.size, cache };
  };

  for (let i = 0; i < 3 * EVERY; i++) want(`one-cell run ${i} is served`, 1, run(`C-${i}`).served);
  want('the round after many one-cell runs asks nothing again', [0, prs.length], (({ checked, served }) => [checked, served])(run()));
  const later = Array.from({ length: EVERY }, () => run().checked);
  want('the refresh still comes with the rounds', true, later.reduce((a, b) => a + b, 0) >= prs.length);
  clear = false;
  want('the last read before a signature still sees a changed review', true, run().cache.lookup(prs[0]!, sources, true) === undefined);
  ctx.recorder.event('one-cell-runs', { later });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
