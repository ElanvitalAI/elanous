import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { factsQueueRevision, handOffFacts, readWantedFacts } from '../../../kit/pr-facts/facts-reader.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { memoReceipt, orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-KEEPS-ITS-READING-LIST', title: 'The judge keeps its reading list',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'reading-list'); mkdirSync(root, { recursive: true });
    const home = join(root, 'butler'), full = Array.from({ length: 500 }, (_, i) => i + 1); // not-policy: fleet-sized fixture
    const event = [501, 502, 503], wanted = (prs: readonly number[]) => ({ version: 'v', prs, at: '' });
    const revision = factsQueueRevision(home);
    handOffFacts(home, wanted(full), () => {});
    handOffFacts(home, wanted(event), () => {}, { partial: true, since: revision });
    let first: readonly number[] = [];
    await readWantedFacts(home, w => {
      first = w.prs;
      handOffFacts(home, wanted([event[0]!, full[0]!]), () => {}, { partial: true, since: revision });
      handOffFacts(home, wanted([event[1]!, full[0]!]), () => {}, { partial: true, since: revision });
      return { asked: w.prs.length, published: 1, completed: [event[0]!] };
    });
    handOffFacts(home, wanted(event), () => {}, { partial: true, since: revision });
    let remaining: readonly number[] = [];
    await readWantedFacts(home, w => { remaining = w.prs; return { asked: w.prs.length, published: 0 }; });
    if (JSON.stringify(first) !== JSON.stringify([...event, ...full]) || remaining.includes(event[0]!) ||
        new Set(remaining).size !== remaining.length || full.some(pr => !remaining.includes(pr)) || remaining[0] !== event[1])
      return { ok: false, diff: 'the reading list lost, repeated or reordered jobs' };

    const pr = event[0]!, head = 'a'.repeat(40), file = join(root, 'cache.json');
    let mark = 'old'; const asks: number[] = [], asked = (): number => asks.length;
    const deps: CollectorDeps = { merged: new Map([[pr, head]]), landedHead: () => head, prMeta: () => null,
      receiptMark: () => mark, receipt: n => { asks.push(n); return null; }, security: () => [] };
    const open = () => signingCache(root, () => null, () => {}, { file, epoch: () => 'rules', inactiveRefreshTicks: 100, ruling: () => '' }); // not-policy: keep fixture rows fresh
    const seed = open(); seed.beginPass();
    seed.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/x.ts'], securityFindings: [], receipt: null, binding: null } as PrFacts, true);
    seed.tier(pr, deps); seed.flush(true);
    asks.length = 0;
    const restarted = open(); restarted.tier(pr, deps);
    if (asked() !== 0) return { ok: false, diff: 'unchanged receipt was asked after restart' };
    mark = 'new'; restarted.tier(pr, deps);
    if (asked() !== 1) return { ok: false, diff: 'changed receipt was not asked' };

    const turn = open(), source = { ...deps, receipt: memoReceipt(deps) };
    mark = 'third'; asks.length = 0;
    fleetFacts({ cache: turn, sources: source, store: fileDeskStore(join(root, 'desk')), kinds: { kinds: new Map() } as never,
      build: null, policyHash: null, main: null, version: 'v', pending: () => {} })([pr], true, 'cache-only');
    const cells = [{ id: 'SIM', status: 'yellow', evidence: `#${pr}` }];
    orderedFactsRead({ cells, pending: new Set([pr]), due: new Set(), stateRoot: root, sources: source,
      batch: () => ({ metaFile: join(root, 'meta.json'), open: () => ({ sources: source }) } as never), handOff: () => {} })(new Set());
    if (asked() !== 1) return { ok: false, diff: 'collect and ordering asked the receipt more than once' };
    ctx.recorder.event('judge.reading-list', { queued: remaining.length, receiptReads: asks.length });
    return { ok: true };
  },
}];
