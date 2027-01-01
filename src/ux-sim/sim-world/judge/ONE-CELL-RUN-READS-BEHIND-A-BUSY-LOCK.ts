// 12-28 21:20: the facts reader held the lock of the saved rows, and 20 of 48 one-cell runs of the judge ended with «lock sign-cache busy». Their events were
// gone, so the scene runs that had come back signed nothing. Real: the judge's reader, its saved rows, the desk lock. Synthetic: one landed pull request.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'ONE-CELL-RUN-READS-BEHIND-A-BUSY-LOCK', HEAD = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A one-cell run answers from the saved rows while the facts reader holds the lock', async run(ctx) {
  const root = join(ctx.universeRoot, 'busy'); mkdirSync(root, { recursive: true });
  const sources: CollectorDeps = { merged: new Map([[1, HEAD], [2, HEAD]]), landedHead: () => HEAD, prMeta: () => null,
    receipt: () => null, security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }) };
  const open = () => signingCache(root, () => null, () => {}, { file: join(root, 'cache.json'), epoch: () => 'rules', inactiveRefreshTicks: 100, ruling: () => '' });
  const seed = open(); seed.beginPass();
  seed.begin(1)({ pr: 1, merged: true, landedHead: HEAD, ledgerHead: HEAD, files: ['src/a.ts'], receipt: null,
    securityFindings: [], reviewCoreClear: true, securityClear: true, binding: null } as PrFacts, true);
  seed.flush(true);
  const store = fileDeskStore(join(root, 'desk'));
  const ask = (pr: number, eventCell?: string) => {
    const pending: number[] = [];
    const rows = fleetFacts({ cache: open(), sources, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null,
      version: 'v', ...(eventCell ? { eventCell } : {}), pending: n => { pending.push(n); } })([pr], true);
    return { served: rows.has(pr), pending: pending.length > 0 };
  };
  const said = (fn: () => unknown): string => { try { return JSON.stringify(fn()); } catch (e) { return e instanceof Error ? e.message : String(e); } };
  const free = said(() => ask(1, 'CELL'));
  // The lock is held for as long as the run waits.
  const busy = store.withLock('sign-cache', () => said(() => ask(1, 'CELL')));
  // A pull request without a saved row stays unknown: nothing is signed on it.
  const unknown = store.withLock('sign-cache', () => said(() => ask(2, 'CELL')));
  // Any other error still ends the run.
  const broken = said(() => fleetFacts({ cache: { ...open(), tier: () => { throw new Error('the rows cannot be read'); } }, sources, store, kinds: { kinds: new Map() } as never,
    build: null, policyHash: null, main: null, version: 'v', eventCell: 'CELL', pending: () => {} })([1], true));
  const got = { free, busy, unknown, broken };
  const want = { free: '{"served":true,"pending":false}', busy: '{"served":true,"pending":false}', unknown: '{"served":false,"pending":true}', broken: 'the rows cannot be read' };
  ctx.recorder.event('judge.one-cell-busy', got);
  return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a one-cell run did not answer from the saved rows', diff: JSON.stringify({ got, want }) };
} }];
