// Partial evidence: an old ready head gets one request; draft, conflict, held and failed/unreadable review do not.
// Retry, timing, complete eligibility and alert coverage remain outside this scene.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { parsePrAgingPolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { readBook } from '../../../land-graph/finisher.js';
import { markPrListComplete } from '../../../land-graph/pr-list-completeness.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-HEAD-ALWAYS-HAS-A-CHECK',
  title: 'An old clean ready head gets a check request',
  async run(ctx) {
    const now = new Date('2026-12-26T00:00:00Z');
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 81234, head, base: 'main', draft: false, state: 'OPEN', title: 'old ready', author: 'HAND', files: ['src/x.ts'], mergeableNow: true, updatedAt: '2026-10-01T00:00:00Z' };
    const org = join(ctx.universeRoot, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now.getTime());
    const rehome = rehomeDesk(store, kinds, 10, () => ({ stranded: false, why: 'none' }), () => now.getTime());
    const deps: LandDeps = { now: () => now, stateRoot: ctx.universeRoot, mode: 'live', slots: 0, org: { path: org },
      listPrs: async () => [pr], prNow: async () => pr, receipt: () => null, olderReceiptHead: () => null,
      focused: () => 'unreadable', security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      prAging: parsePrAgingPolicy(readFileSync(prAgingPolicyPath(), 'utf8')), headTimes: () => new Map([[head, Date.parse('2026-10-01T00:00:00Z')]]), rehome };
    await tickLand(deps);
    await tickLand(deps);
    const jobs = store.list().map(j => [j.kind, j.params.pr, j.params.head, j.status]);
    ctx.recorder.event('ready-old-head', { jobs });
    if (JSON.stringify(jobs) !== JSON.stringify([['pregate-light', '81234', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'queued']])) {
      return simWorldFailure(`expected one current-head request, got ${JSON.stringify(jobs)}`);
    }
    const edgeRoot = join(ctx.universeRoot, 'admission');
    const edgeStore = fileDeskStore(join(edgeRoot, 'desk'), () => now.getTime());
    const edgePrs: PrInfo[] = [
      { ...pr, number: 101 },
      { ...pr, number: 102, mergeableNow: false, headMove: 'CONFLICTING' },
      { ...pr, number: 103 },
      { ...pr, number: 104, draft: true },
      { ...pr, number: 105 },
      { ...pr, number: 106 },
    ];
    const stale = await tickLand({ ...deps, stateRoot: edgeRoot, stopOnIncompleteList: true, listPrs: async () => markPrListComplete([...edgePrs], false),
      rehome: rehomeDesk(edgeStore, kinds, 10, () => ({ stranded: false, why: 'none' }), () => now.getTime()) });
    if (stale.skipped !== 'gh-error' || !stale.error?.includes('stale or incomplete') || edgeStore.list().length !== 0)
      return simWorldFailure(`expected stale list to stop the look, got ${stale.skipped ?? 'no skip'} with ${edgeStore.list().length} jobs`);
    const look = (listPrs: LandDeps['listPrs']) => tickLand({ ...deps, stateRoot: edgeRoot, prAging: undefined, listPrs,
      prNow: async n => edgePrs.find(p => p.number === n) ?? null,
      rehome: rehomeDesk(edgeStore, kinds, 10, () => ({ stranded: false, why: 'none' }), () => now.getTime()),
      heldBeforeReceipt: () => ({ admit: false, cls: 'review-required', why: 'no receipt yet' }),
      reviewHold: p => { if (p.number === 105) throw Error('review unreadable'); return p.number === 103
        ? { admit: false, cls: 'review-fail', why: 'failed on current head' }
        : p.number === 106 ? { admit: false, cls: 'held', why: 'hold' } : { admit: true, via: 'clear', why: 'clear' }; },
    });
    // A partial answer of GitHub does not stop the road: the ready PR it holds is asked for, and the tick says that the list was not whole.
    const partial = await look(async () => markPrListComplete([...edgePrs], false));
    if (partial.skipped || partial.error || !partial.listIncomplete?.includes('stale or incomplete') || partial.decisions.length === 0)
      return simWorldFailure(`expected the tick to go on with a partial list, got ${partial.skipped ?? 'no skip'} · ${partial.error ?? 'no error'} · ${partial.listIncomplete ?? 'not said'} · ${partial.decisions.length} decisions`);
    const whole = await look(async () => edgePrs);
    if (whole.listIncomplete) return simWorldFailure(`a whole list was called partial: ${whole.listIncomplete}`);
    const requested = edgeStore.list().map(j => j.params.pr);
    ctx.recorder.event('ready-head-admission', { requested });
    if (JSON.stringify(requested) !== JSON.stringify(['101'])) return simWorldFailure(`expected only ready PR 101, got ${JSON.stringify(requested)}`);
    // The parent merged, its child was retargeted to main once, and the rebuild waits because the desk is busy. The road says this only once,
    // so a partial list without the child must not lose the reservation. A whole list without the child ends it.
    const stackRoot = join(ctx.universeRoot, 'stack');
    const child: PrInfo = { ...pr, number: 202, head: 'c'.repeat(40), base: 'feat/parent', headRef: 'feat/child' };
    let listed: PrInfo[] = [pr, child];
    let whole202 = true;
    let busy: number[] = [900];
    let retargets = 0;
    const offered: string[] = [];
    const stackTick = async () => {
      const r = await tickLand({ ...deps, stateRoot: stackRoot, prAging: undefined, rehome: undefined,
        listPrs: async () => markPrListComplete([...listed], whole202), prNow: async n => [pr, child].find(p => p.number === n) ?? null,
        basePrState: p => p.base === 'feat/parent' ? { number: 201, state: 'MERGED', head: 'b'.repeat(40) } : null,
        retargetToMain: p => { retargets++; if (p.number === 202) child.base = 'main'; return { ok: true }; },
        smartMerge: { mergedHeads: () => [], mergedBaseHead: () => null },
        finisher: { launchPregate: () => ({ ok: true, pid: 1 }), alive: () => false, refresh: () => ({ result: 'error' }) },
        finisherDesk: { open: () => busy, collect: () => {}, submit: cands => { offered.push(...cands.map(c => `${c.pr.number}:${c.kind}`)); return 'finisher-sim'; } } });
      if (r.skipped || r.error) throw new Error(`stack tick ended: ${r.skipped} · ${r.error}`);
      return (readBook(stackRoot).pending ?? []).filter(c => c.pr.number === 202 && c.kind === 'rebuild').length;
    };
    const reserved = await stackTick();
    listed = [pr]; whole202 = false; busy = [];
    const afterPartial = await stackTick();
    const offeredBlind = offered.filter(x => x.startsWith('202:'));
    listed = [pr, child]; whole202 = true;
    await stackTick();
    const offeredWhole = offered.filter(x => x === '202:rebuild').length;
    listed = [pr];
    const afterGone = await stackTick();
    ctx.recorder.event('reserved-rebuild', { retargets, reserved, afterPartial, offeredBlind, offeredWhole, afterGone });
    if (retargets !== 1 || reserved !== 1 || afterPartial !== 1 || offeredBlind.length || offeredWhole !== 1 || afterGone !== 0)
      return simWorldFailure(`reserved rebuild of a retargeted child: ${JSON.stringify({ retargets, reserved, afterPartial, offeredBlind, offeredWhole, afterGone })}`);
    return { ok: true };
  },
}];
