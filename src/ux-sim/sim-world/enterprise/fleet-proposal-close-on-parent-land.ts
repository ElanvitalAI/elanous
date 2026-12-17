import { writeBook, readBook } from '../../../land-graph/finisher.js';
import { landedPrFromGh, proposalBaseFromGh } from '../../../cli/land-graph-cli.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PROPOSAL-CLOSE-ON-PARENT-LAND',
  title: 'Close fleet proposals with the parent landing SHA before stack retargeting',
  async run(ctx) {
    const pr = (number: number, base: string, parent?: number, draft = false): PrInfo => ({
      number, base, createdAt: '2026-12-13T12:00:00Z', state: 'OPEN', draft, author: 'HAND-1', head: number.toString().padStart(40, 'a'),
      headRef: parent ? `fleet/proposal-${parent}-${number.toString().padStart(12, 'b')}` : 'feat/parent',
      title: parent ? `fleet proposal for #${parent}` : 'Parent', files: [`src/f${number}.ts`],
    });
    const prs = [pr(46052, 'main'), pr(46124, 'feat/parent', 46052), pr(46125, 'feat/parent', 46052, true),
      pr(46126, 'feat/abandoned', 46053), pr(46127, 'main', 46052, true), pr(46128, 'feat/earlier', 46054),
      { ...pr(46129, 'main', undefined, true), headRef: 'feat/earlier' }, pr(46130, 'feat/abandoned', 46053),
      pr(46131, 'feat/parent', 46052), pr(46132, 'main', 46054),
      { ...pr(46133, 'feat/earlier', 46054), createdAt: '2026-12-15T00:00:00Z' },
      pr(46134, 'feat/parent', 46052, true),
      // The title names the merged PR, but fleet created this offer for the other open owner.
      { ...pr(46135, 'feat/earlier', 46129), title: 'fleet proposal for #46054' }];
    const readBase = (p: PrInfo, mergedAt?: string) => proposalBaseFromGh(p, 'org/repo', args => {
      const current = prs.find(x => x.number === p.number)!;
      const nodes = current.number === 46127 ? [] : current.number === 46134 ? [{ __typename: 'BaseRefChangedEvent' }] :
        [{ __typename: 'AutomaticBaseChangeSucceededEvent', oldBase: current.number === 46132 ? 'feat/earlier' : 'feat/parent',
          newBase: 'main', createdAt: '2026-12-14T12:00:02Z' }];
      if (!args.at(-1)?.includes('AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT,BASE_REF_CHANGED_EVENT')) throw new Error('Missing timeline');
      return { data: { repository: { pullRequest: { state: current.state, baseRefName: current.base, headRefOid: current.head,
        title: current.title, headRefName: current.headRef, timelineItems: { nodes } } } } };
    }, mergedAt);
    const submitted: number[] = [];
    writeBook(ctx.universeRoot, { jobs: {}, pending: [{ pr: prs[3]!, kind: 'rebuild' }] });
    let retry = true;
    const comments: Record<number, string> = {};
    const retargeted: number[] = [];
    const deps: LandDeps = {
      stateRoot: ctx.universeRoot, mode: 'live', slots: 2, now: () => new Date('2026-12-15T00:00:00Z'),
      listPrs: async () => prs.filter(p => p.state === 'OPEN').map(p => ({ ...p })),
      prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (n, head) => ({ head, host: 'sim', dir: ctx.universeRoot, rawDir: ctx.universeRoot,
        focused: [`src/f${n}.test.ts`], focusedExit: 0, focusedBaseline: { mine: 0, onMain: 0, newFailures: [] } }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      reviewHold: p => p.number === 46052 ? null : { admit: false, cls: 'review-required', why: 'No proposal review' },
      finisher: { alive: () => false, launchPregate: () => ({ ok: false }), refresh: () => ({ result: 'error' }) },
      finisherDesk: { open: () => [], collect() {}, submit(batch) { submitted.push(...batch.map(c => c.pr.number)); return 'job'; } },
      earlyIntegrate: () => [{ trailingPr: 46130, trailingHead: prs[7]!.head, leadPr: 46052, leadHead: prs[0]!.head,
        pairKey: '46052-46130', weight: 1, level: 'strong', kind: 'file', files: ['src/shared.ts'], concepts: [], basis: 'file', reason: 'overlap' }],
      post() {}, record() {},
      land: async p => {
        prs.find(x => x.number === p.number)!.state = 'MERGED';
        prs[1]!.base = prs[2]!.base = prs[8]!.base = prs[11]!.base = 'main';
        return { rc: 0, text: 'MERGED' };
      },
      landedPr: async n => landedPrFromGh(n, args => ({
        createdAt: '2026-12-12T00:00:00Z', mergedAt: '2026-12-14T12:00:00Z',
        number: n, state: n === 46053 ? 'CLOSED' : n === 46054 ? 'MERGED' : prs[0]!.state,
        headRefName: n === 46054 ? 'feat/earlier' : n === 46053 ? 'feat/abandoned' : 'feat/parent',
        headRefOid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', baseRefName: 'main',
        mergeCommit: args.at(-1)?.split(',').includes('mergeCommit') ? {
          oid: n === 46054 ? 'cccccccccccccccccccccccccccccccccccccccc' : '1234567890abcdef1234567890abcdef12345678',
        } : null, author: { login: 'owner' },
      }), { owner: 'HAND-1' }),
      basePrState: p => p.base === 'feat/earlier' ? { state: 'MERGED', number: 46054 } : { state: 'CLOSED', number: 46053 },
      retargetToMain(p) { retargeted.push(p.number); return { ok: true }; },
      proposalBase: readBase,
      closePr(p, comment, mergedAt) {
        if (readBase(p, mergedAt) !== p.base)
          return { ok: false, why: 'changed' };
        if (p.number === 46131 && retry) { retry = false; return { ok: false, why: 'transient' }; }
        comments[p.number] = comment;
        prs.find(x => x.number === p.number)!.state = 'CLOSED';
        return { ok: true };
      },
    };
    const tick = await tickLand(deps);
    const firstClosed = Object.keys(comments).join(',');
    const second = await tickLand(deps);
    const pending = readBook(ctx.universeRoot).pending ?? [];
    const states = prs.map(p => p.state).join(',');
    const reviews = [...tick.decisions, ...second.decisions].filter(d => d.cls === 'review-required').map(d => d.pr);
    const checks = {
      C1: Object.keys(comments).join(',') === '46124,46125,46128,46131,46132' && !retargeted.length &&
        Object.values(comments).every(c => c.includes('not taken') && c.includes('re-file it as a cell')) &&
        comments[46128]!.includes('#46054 landed at cccccccccccccccccccccccccccccccccccccccc'),
      E1: !submitted.length && !pending.length && !tick.earlyIntegrated?.length && !second.earlyIntegrated?.length &&
        states === 'MERGED,CLOSED,CLOSED,OPEN,OPEN,CLOSED,OPEN,OPEN,CLOSED,CLOSED,OPEN,OPEN,OPEN' && prs[4]!.base === 'main',
      U1: firstClosed === '46124,46125,46128,46132' && !second.error && tick.landed.join(',') === '46052' && !reviews.length &&
        [46124, 46125].every(n => comments[n]?.includes('#46052 landed at 1234567890abcdef1234567890abcdef12345678')),
    };
    const evidence = { checks, states, comments, firstClosed, submitted, pending, retargeted, reviews, landed: tick.landed, error: tick.error };
    ctx.recorder.event('fleet-proposal-closure', evidence);
    return Object.values(checks).every(Boolean) && !tick.error ? { ok: true } :
      { ok: false, diff: JSON.stringify(evidence), reason: 'Fleet proposal closure failed' };
  },
}];
