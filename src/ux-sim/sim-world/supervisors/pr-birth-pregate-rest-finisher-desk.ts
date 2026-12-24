import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { finisherDesk } from '../../../land-graph/finisher-desk.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { jobKey, runFinisher } from '../../../land-graph/finisher.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-BIRTH-PREGATE-REST-FINISHER-DESK', title: 'Finisher decisions supply ten pregates in one live tick',
  async run(ctx) {
    const head = 'a'.repeat(40);
    const prs: PrInfo[] = Array.from({ length: 10 }, (_, i) => ({ number: 80001 + i, head, base: 'main', draft: false, state: 'OPEN', title: 'synthetic', author: 'HAND', files: ['src/x.ts'] }));
    const now = new Date('2026-12-23T00:00:00Z');
    const root = ctx.universeRoot;
    mkdirSync(root, { recursive: true });
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const store = fileDeskStore(join(root, 'desk'), () => now.getTime());
    const rehome = rehomeDesk(store, kinds, 16, () => ({ stranded: false, why: 'no receipt' }), () => now.getTime());
    let legacyLaunches = 0;
    const deps: LandDeps = {
      now: () => now, stateRoot: root, mode: 'live', slots: 10, org: { path: org },
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome, finisherDesk: finisherDesk(store, kinds, () => now.getTime(), root),
      finisher: { launchPregate: () => { legacyLaunches++; return { ok: false }; }, alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    const tick = await tickLand(deps);
    if (tick.decisions.filter(d => d.cls === 'no-receipt').length !== 10) return simWorldFailure('expected 10 no-receipt decisions');
    const jobs = store.list().filter(j => j.kind === 'pregate-light');
    if (jobs.length !== 10 || jobs.some(j => j.kind !== 'pregate-light' || j.status !== 'queued')) return simWorldFailure(`expected 10 receipt-supply jobs, got ${jobs.length}`);
    if (new Set(jobs.map(j => `${j.params.pr}@${j.params.head}`)).size !== 10 || jobs.some(j => j.params.head !== head)) return simWorldFailure('expected ten distinct current-head jobs');
    if (legacyLaunches !== 0) return simWorldFailure(`expected no duplicate legacy launches, got ${legacyLaunches}`);
    await tickLand(deps);
    if (store.list().filter(j => j.kind === 'pregate-light').length !== 10) return simWorldFailure('repeat tick duplicated receipt supply');
    if (legacyLaunches !== 0) return simWorldFailure(`repeat tick launched ${legacyLaunches} legacy pregates`);
    const pr = prs[0]!;
    const book = { jobs: { [jobKey(pr.number, head)]: { pr: pr.number, head, kind: 'pregate' as const, state: 'pass' as const, at: now.toISOString(), why: 'same-head receipt on file' } } };
    let launches = 0;
    const out = runFinisher(book, [{ pr, kind: 'pregate', need: 'receipt' }], {
      now: () => now, alive: () => false, hasReceipt: () => null,
      launchPregate: () => { launches++; return { ok: true, pid: 42 }; }, refresh: () => ({ result: 'error' }),
    }, true);
    if (launches !== 1 || out[0]?.state !== 'queued') return simWorldFailure(`expected missing-receipt recovery, got ${JSON.stringify(out)}`);
    ctx.recorder.event('partial-evidence', { receiptSupply: jobs.length, recovered: launches });
    return { ok: true };
  },
}];
