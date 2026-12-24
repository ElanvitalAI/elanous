// CONDUCTOR-READS-PR-OVER-REST — the conductor's own door reads the same pull request over REST and over GraphQL: the answers are equal, REST is asked
// first, and GraphQL only when REST has no whole answer.
import assert from 'node:assert/strict';
import { liveDeps, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { askPrView } from '../../../kit/fleet-conductor/pr-rest.js';
import type { SimWorldScenario } from '../types.js';

interface Pr { state: 'OPEN' | 'CLOSED' | 'MERGED'; draft: boolean; body: string | null; labels: string[]; head: string; branch: string; fork?: string | null; files: number }
const US = 'joosung80/elanous-agent', T = '2026-12-23T16:57:58Z', U = '2026-12-23T17:07:48Z';
const PRS: Record<number, Pr> = {
  1: { state: 'OPEN', draft: true, body: 'Written by a fleet subagent', labels: ['delegates:fleet', 'elanous:keep'], head: 'a'.repeat(40), branch: 'OP/one', files: 5 },
  2: { state: 'MERGED', draft: false, body: '', labels: [], head: 'b'.repeat(40), branch: 'fleet/two', files: 84 },
  3: { state: 'CLOSED', draft: false, body: null, labels: [], head: 'c'.repeat(40), branch: 'capsule/three', files: 0 },
  4: { state: 'OPEN', draft: false, body: 'from a fork', labels: [], head: 'd'.repeat(40), branch: 'main', fork: 'someone/elanous-agent', files: 1 },
  5: { state: 'CLOSED', draft: false, body: 'its fork is gone', labels: [], head: 'e'.repeat(40), branch: 'gone', fork: null, files: 1 },
};
/** The two shapes GitHub answers with (12-24), cut to the names that carry something here. */
const label = (name: string) => ({ id: 1, name, color: '0e8a16', default: false, description: '' });
const rest = (n: number, p: Pr) => JSON.stringify({ number: n, state: p.state === 'OPEN' ? 'open' : 'closed', merged: p.state === 'MERGED', merged_at: null, draft: p.draft, title: `part ${n}`, body: p.body, labels: p.labels.map(label),
  created_at: T, updated_at: U, changed_files: p.files, mergeable: null, head: { sha: p.head, ref: p.branch, repo: p.fork === null ? null : { full_name: p.fork ?? US } }, base: { ref: 'main', sha: 'f'.repeat(40), repo: { full_name: US } } });
const graphql = (n: number, p: Pr) => JSON.stringify({ state: p.state, isDraft: p.draft, headRefOid: p.head, headRefName: p.branch, baseRefName: 'main', title: `part ${n}`, body: p.body ?? '', labels: p.labels.map(name => ({ id: 'L', name, description: '', color: '0e8a16' })),
  createdAt: T, updatedAt: U, isCrossRepository: p.fork !== undefined, changedFiles: p.files });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONDUCTOR-READS-PR-OVER-REST',
  title: 'The conductor reads a pull request over REST and gets the answer GraphQL gives',
  async run(ctx) {
    const asked: string[] = []; let restUp = true, graphqlUp = true;
    const sceneGh = ((args: string[]) => {
      const over = args[0] === 'api', n = Number(over ? /\/pulls\/(\d+)$/.exec(args[1]!)?.[1] : args[2]), up = over ? restUp : graphqlUp;
      asked.push(`${over ? 'rest' : 'graphql'} ${n}`);
      return { ok: up, exitCode: up ? 0 : 75, stdout: Buffer.from(up ? (over ? rest : graphql)(n, PRS[n]!) : ''), stderr: Buffer.from(up ? '' : `${over ? 'REST' : 'GraphQL'} budget`) };
    }) as unknown as NonNullable<NonNullable<Parameters<typeof liveDeps>[1]>['sceneGh']>;
    const { ports } = liveDeps({ input: { vars: { stateRoot: ctx.universeRoot, seatState: ctx.universeRoot } } } as Parameters<typeof liveDeps>[0], { policy: loadFleetConductorPolicy(), sceneGh });
    const all = [1, 2, 3, 4], read = (ns: number[]) => ns.map(n => ports.prView(n));
    // C1 the same pull requests both ways: open with labels, landed, closed, from a fork. REST alone answers the first round.
    const overRest = read(all); assert.deepEqual(asked, all.map(n => `rest ${n}`));
    restUp = false; const overGraphql = read(all); restUp = true;
    assert.deepEqual(overRest, overGraphql);
    assert.deepEqual(overRest.map(v => [v?.state, v?.labels?.length, v?.isCrossRepository, v?.changedFiles]), [['OPEN', 2, false, 5], ['MERGED', 0, false, 84], ['CLOSED', 0, false, 0], ['OPEN', 0, true, 1]]);
    // E1 the fork is gone: REST does not say whose branch it was, so GraphQL is asked and nothing is guessed.
    asked.length = 0; assert.equal(ports.prView(5)?.isCrossRepository, true); assert.deepEqual(asked, ['rest 5', 'graphql 5']);
    // E2 neither answers: no answer, with the reason; the next good read clears it.
    restUp = graphqlUp = false; assert.deepEqual([ports.prView(1), ports.prViewFault?.()], [null, 'GraphQL budget']);
    restUp = graphqlUp = true; assert.deepEqual([ports.prView(1)?.state, ports.prViewFault?.()], ['OPEN', null]);
    // E3 REST took the caller's whole time: the second question is not asked, and with time left it gets only what is left.
    let t = 0; const given: (number | undefined)[] = [], slow = (ms: number) => askPrView((_args, left) => { given.push(left); t += ms; return { ok: false, stdout: '', stderr: 'late' }; }, 1, 1000, () => t);
    assert.deepEqual([slow(1000), slow(400).text, given], [{ text: null, fault: 'late' }, null, [1000, 1000, 600]]);
    ctx.recorder.event('read', { asked: asked.length });
    return { ok: true };
  },
}];
